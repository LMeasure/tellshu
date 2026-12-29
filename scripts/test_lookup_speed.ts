/**
 * 查词加速：本地搜索先画、微词分片、分片键与生成脚本一致。
 * 运行：npx tsx scripts/test_lookup_speed.ts
 *
 * 词条样本来自 scripts/fixtures/word-shards/boo.json，
 * 由 scripts/build_word_shards.py 从真实 OpenEtymology 词本切出，测试不新写释义。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { clearDataCache, resetDataBaseUrl, shouldPersistLookup } from '../src/data/dataClient'
import {
  isSearchApiUnavailable,
  resetSearchApiAvailability,
  searchGlobal,
} from '../src/data/dictClient'
import {
  loadSearchIndex,
  loadWordDetail,
  lookupWord,
  lookupWordVariants,
  resetContentCaches,
} from '../src/data/repository'
import { wordShardKey } from '../src/data/wordShard'
import { paintSearchSources } from '../src/lib/searchPaint'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const fixtureDir = join(root, 'scripts', 'fixtures', 'word-shards')
const booShard = JSON.parse(readFileSync(join(fixtureDir, 'boo.json'), 'utf8')) as Array<{
  id: string
  word: string
  book?: string
  definition_zh?: string
  etymology?: string
  examples?: unknown[]
  ipa?: string
  pos?: string
  difficulty_level: 1 | 2 | 3
  topic_id: string
}>
const manifest = JSON.parse(readFileSync(join(fixtureDir, 'index.json'), 'utf8')) as {
  kind: string
  prefix_len: number
  total: number
  shards: number
  source: string
}
const bookEntry = booShard.find((w) => w.word === 'book' && w.book === 'CET4')

const realError = console.error
let failed = 0
function assert(cond: boolean, msg: string) {
  if (cond) console.log('  ✓', msg)
  else {
    realError('  ✗', msg)
    failed++
  }
}

const realFetch = globalThis.fetch
let calls: string[] = []

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function resetAll() {
  clearDataCache()
  resetContentCaches()
  resetDataBaseUrl()
  resetSearchApiAvailability()
  calls = []
}

async function main() {
  assert(bookEntry !== undefined, '样本分片里有真实的 CET4 book 词条')
  if (!bookEntry) {
    console.error('缺少样本，停止')
    process.exit(1)
  }
  assert(typeof bookEntry.definition_zh === 'string' && bookEntry.definition_zh.length > 0, '样本带真实中文释义')
  assert(typeof bookEntry.etymology === 'string' && bookEntry.etymology.length > 40, '样本带真实词源，不是空壳')
  assert(Array.isArray(bookEntry.examples) && bookEntry.examples.length > 0, '样本带真实例句')
  assert(manifest.kind === 'word-shards' && manifest.prefix_len === 3, '清单声明三位前缀分片')
  assert(manifest.total === 22791 && manifest.shards === 1920, `清单计数与全量词本一致（${manifest.total}/${manifest.shards}）`)
  assert(
    manifest.source.includes('OpenEtymology'),
    '清单来源沿用 index.json，不另写一套署名',
  )
  assert(
    booShard.every((w) => wordShardKey(w.word) === 'boo'),
    '样本里每个词的分片键都是 boo',
  )

  console.log('[分片键] 与生成脚本一致')
  const samples = ['book', 'a', 'be', 'father-in-law', 'blasé', 'discombobulated[']
  const py = execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), ['scripts/build_word_shards.py', '--keys', ...samples], {
    cwd: root, env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    encoding: 'utf8',
  })
  for (const line of py.trim().split(/\r?\n/)) {
    const [word, key] = line.split('\t')
    assert(wordShardKey(word) === key, `${word} → ${key}（实际 ${wordShardKey(word)}）`)
  }

  console.log('[缓存范围] 只持久化检索索引和微词分片')
  assert(shouldPersistLookup('search-index.json'), 'search-index.json 要持久化')
  assert(shouldPersistLookup('words/index.json'), '分片清单要持久化')
  assert(shouldPersistLookup('words/boo.json') && shouldPersistLookup('words/a__.json'), '三位分片要持久化')
  assert(!shouldPersistLookup('books/CET4.json'), '整本词书不进这层缓存')
  assert(!shouldPersistLookup('defs/bank_L1.json'), '释义分片不进这层缓存')
  assert(!shouldPersistLookup('words/bo.json'), '位数不对的路径不当成分片')

  console.log('[详情] 分片命中时不下载整本')
  resetAll()
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/words/index.json')) return jsonResponse(manifest)
    if (url.endsWith('/words/boo.json')) return jsonResponse(booShard)
    if (url.includes('/books/')) return jsonResponse([bookEntry])
    return jsonResponse(null, 404)
  }) as typeof fetch
  const hit = await loadWordDetail('book')
  assert(hit?.id === bookEntry.id, `详情返回样本词条 ${bookEntry.id}（实际 ${hit?.id ?? '无'}）`)
  assert(hit?.definition_zh === bookEntry.definition_zh, '释义与样本原文一致')
  assert(!calls.some((u) => u.includes('/books/')), `命中分片后没有请求词本（${calls.join(' | ')}）`)
  const readerHit = await lookupWord('book')
  assert(readerHit?.id === bookEntry.id, '阅读器 lookupWord 复用同一分片词条')
  assert(!calls.some((u) => u.includes('/books/')), '阅读器查词也没有拉整本')

  console.log('[详情] 分片在库但没有这个词 → 未收录，不回退整本')
  const missing = await loadWordDetail('bookworm')
  assert(missing === null, 'bookworm 不在 boo 分片里，结果是 null')
  assert(!calls.some((u) => u.includes('/books/')), '未收录不再下载词本确认')
  const variants = await lookupWordVariants(['books', 'book'])
  assert(variants?.id === bookEntry.id, '屈折形式先试分片，books 未收录后再命中 book')
  assert(!calls.some((u) => u.includes('/books/')), '分片清单就绪时词形还原不建全量 Map')

  console.log('[详情] 分片还没发布时退回单本，而不是五本一起下')
  resetAll()
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/words/index.json') || url.includes('/words/')) return jsonResponse(null, 404)
    if (url.endsWith('/index.json')) {
      return jsonResponse({
        total: 1,
        generated_at: '',
        source: manifest.source,
        attribution: '',
        license: '',
        books: [{ id: 'CET4', name: 'CET-4 四级', count: 1, difficulty_level: 2, file: 'books/CET4.json' }],
      })
    }
    if (url.endsWith('/search-index.json')) {
      return jsonResponse({
        words: [
          {
            id: bookEntry.id,
            word: bookEntry.word,
            ipa: bookEntry.ipa ?? null,
            pos: bookEntry.pos ?? null,
            zh: bookEntry.definition_zh ?? null,
            book: 'CET4',
            dl: bookEntry.difficulty_level,
            tid: bookEntry.topic_id,
          },
        ],
      })
    }
    if (url.endsWith('/books/CET4.json')) return jsonResponse([bookEntry])
    return jsonResponse(null, 404)
  }) as typeof fetch
  const fallback = await loadWordDetail('book')
  assert(fallback?.id === bookEntry.id, '分片 404 时仍能从那一本词书读到原词条')
  assert(calls.some((u) => u.endsWith('/books/CET4.json')), '回退只请求命中的那一本')
  assert(!calls.some((u) => u.includes('GRE8000') || u.includes('CET6')), '回退不会把其余词本一起拉下来')

  console.log('[搜索索引] 一次失败不会把空结果钉死')
  resetAll()
  let indexMode: 'miss' | 'hit' = 'miss'
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/search-index.json') && indexMode === 'hit') {
      return jsonResponse({
        words: [
          {
            id: bookEntry.id,
            word: 'book',
            ipa: null,
            pos: null,
            zh: bookEntry.definition_zh,
            book: 'CET4',
            dl: 2,
            tid: bookEntry.topic_id,
          },
        ],
      })
    }
    return jsonResponse(null, 404)
  }) as typeof fetch
  const empty = await loadSearchIndex()
  assert(empty.length === 0, '索引 404 时搜索结果为空')
  indexMode = 'hit'
  const again = await loadSearchIndex()
  assert(again.length === 1 && again[0]?.word === 'book', '失败没有钉死，下次能读到真实索引')

  console.log('[搜索页] 本地命中先画，不等 API')
  const localWord = { id: 'local', word: 'book' }
  const serverWord = { id: 'server', word: 'booked' }
  const localDict = { word: 'book', definitionZh: '扫描甲' }
  const serverDict = { word: 'book', definitionZh: '扫描乙' }
  const early = paintSearchSources({
    localWords: [localWord],
    localDict: [localDict],
    serverWords: null,
    serverDict: null,
    serverFailed: false,
  })
  assert(early.words?.length === 1 && early.words[0]?.id === 'local', '本地词先出现时就可以画')
  assert(early.offline === false, 'API 还在飞时不先宣称离线')
  const waiting = paintSearchSources({
    localWords: [],
    localDict: [],
    serverWords: null,
    serverDict: null,
    serverFailed: false,
  })
  assert(waiting.words === null, '本地没有命中且 API 未结束时继续等，不先闪未收录')
  const merged = paintSearchSources({
    localWords: [localWord],
    localDict: [localDict],
    serverWords: [serverWord],
    serverDict: [serverDict],
    serverFailed: false,
  })
  assert(merged.words?.[0]?.id === 'local', '后到的服务端词表不盖掉已经画出的本地词')
  assert(
    merged.dict?.map((d) => d.definitionZh).join(',') === '扫描乙,扫描甲',
    'API 成功后把扫描库命中并进来',
  )
  const offline = paintSearchSources({
    localWords: [],
    localDict: [],
    serverWords: null,
    serverDict: null,
    serverFailed: true,
  })
  assert(offline.words?.length === 0 && offline.offline === true, '两边都空且 API 失败时如实标离线')

  const searchSrc = readFileSync(join(root, 'src/pages/Search.tsx'), 'utf8')
  const effectStart = searchSrc.indexOf('prefetchLookupData({ immediate: true })')
  const localAt = searchSrc.indexOf('repository.searchAllWords(q)', effectStart)
  const apiAt = searchSrc.indexOf('searchGlobal(q, 40)', effectStart)
  const catchAt = searchSrc.indexOf('.catch(', apiAt)
  assert(
    effectStart > 0 && localAt > effectStart && apiAt > localAt && catchAt > apiAt,
    '全页搜索先启动本地索引，本地调用不在 API 的 catch 里面',
  )

  console.log('[API] HTML 回落只探测一次')
  resetAll()
  let apiCalls = 0
  globalThis.fetch = (async () => {
    apiCalls += 1
    return new Response('<!doctype html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
  }) as typeof fetch
  let firstFailed = false
  try {
    await searchGlobal('book')
  } catch {
    firstFailed = true
  }
  let secondFailed = false
  try {
    await searchGlobal('boot')
  } catch {
    secondFailed = true
  }
  assert(firstFailed && secondFailed && isSearchApiUnavailable(), 'HTML 响应记成搜索服务不可用')
  assert(apiCalls === 1, `本会话第二次搜索不再请求死接口（实际 ${apiCalls}）`)

  globalThis.fetch = realFetch
  console.log('')
  if (failed) {
    console.error(`${failed} 项失败`)
    process.exit(1)
  }
  console.log('查词加速单测全部通过 ✓')
}

main().catch((error) => {
  globalThis.fetch = realFetch
  console.error(error)
  process.exit(1)
})
