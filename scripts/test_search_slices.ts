/**
 * 搜索前缀切片：键、构建脚本只复制已有记录、客户端冷查询不拉整份索引。
 * 运行：npx tsx scripts/test_search_slices.ts
 *
 * 词条来自 scripts/fixtures/word-shards/boo.json 的真实 OpenEtymology 字段，
 * 经 scripts/fixtures/search-slices/source.json 投影成搜索索引记录。测试不新写释义。
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { clearDataCache, dataPreconnectHref, resetDataBaseUrl, shouldPersistLookup } from '../src/data/dataClient'
import { resetContentCaches, repository, lookupWordVariants } from '../src/data/repository'
import { latinLetters, searchSliceKey, sliceRelsForLetters } from '../src/data/searchSlice'

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const fixtureDir = join(root, 'scripts', 'fixtures', 'search-slices')
const source = JSON.parse(readFileSync(join(fixtureDir, 'source.json'), 'utf8')) as {
  source: string
  license: string
  words: Array<{ id: string; word: string; zh: string; book: string }>
}
const committedSlice = JSON.parse(readFileSync(join(fixtureDir, 'bo.json'), 'utf8')) as {
  words: typeof source.words
}
const committedManifest = JSON.parse(readFileSync(join(fixtureDir, 'index.json'), 'utf8')) as {
  kind: string
  prefix_len: number
  total: number
  shards: number
  keys: string[]
  source: string
  license: string
}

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

const booksIndex = {
  total: 4,
  generated_at: '',
  source: source.source,
  attribution: '',
  license: source.license,
  books: [
    { id: 'CET4', name: 'CET-4 四级', count: 2, difficulty_level: 2, file: 'books/CET4.json' },
    { id: 'CET6', name: 'CET-6 六级', count: 2, difficulty_level: 3, file: 'books/CET6.json' },
  ],
}

function resetAll() {
  clearDataCache()
  resetContentCaches()
  resetDataBaseUrl()
  calls = []
}

function isBooksIndex(url: string): boolean {
  return url.endsWith('/v1/index.json')
}

async function main() {
  console.log('[键] 与生成脚本一致')
  const samples = ['book', 'a', 'be', 'father-in-law', 'blasé', '书']
  const py = execFileSync(python, ['scripts/build_search_slices.py', '--keys', ...samples], {
    cwd: root, env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    encoding: 'utf8',
  })
  const expected: Record<string, string> = {
    book: 'bo',
    a: 'a_',
    be: 'be',
    'father-in-law': 'fa',
    blasé: 'bl',
    书: '__',
  }
  for (const line of py.trim().split(/\r?\n/)) {
    const [word, key] = line.split('\t')
    assert(searchSliceKey(word) === key, `${word} → ${key}（实际 ${searchSliceKey(word)}）`)
    assert(expected[word] === key, `${word} 的预期键是 ${expected[word]}`)
  }
  assert(latinLetters('Book!') === 'book', '拉丁字母去掉标点并小写')
  assert(latinLetters('书') === '', '纯中文查询没有拉丁字母')
  assert(
    sliceRelsForLetters('book', ['bo', 'ba']).join(',') === 'search-slices/bo.json',
    '两位及以上只取前两位那一片',
  )
  assert(
    sliceRelsForLetters('b', ['ba', 'bo', 'ca', 'b_']).join(',') ===
      'search-slices/ba.json,search-slices/bo.json,search-slices/b_.json',
    '单字母展开成清单里以它开头的键',
  )
  assert(sliceRelsForLetters('qq', ['bo']).length === 0, '清单里没有的前缀不发请求')

  console.log('[构建] 只复制已有索引记录')
  const out = mkdtempSync(join(tmpdir(), 'search-slices-'))
  execFileSync(
    python,
    ['scripts/build_search_slices.py', '--search-index', join(fixtureDir, 'source.json'), '--out', out],
    { cwd: root, env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, encoding: 'utf8' },
  )
  const builtSlice = JSON.parse(readFileSync(join(out, 'bo.json'), 'utf8')) as { words: unknown[] }
  const builtManifest = JSON.parse(readFileSync(join(out, 'index.json'), 'utf8')) as {
    kind: string
    prefix_len: number
    total: number
    shards: number
    keys: string[]
    source: string
    license: string
  }
  assert(
    JSON.stringify(builtSlice.words) === JSON.stringify(source.words),
    '切片 words 与源索引逐字相同',
  )
  assert(
    JSON.stringify(committedSlice.words) === JSON.stringify(source.words),
    '提交的 bo.json 样本也是源记录的副本',
  )
  assert(builtManifest.kind === 'search-prefix-slices' && builtManifest.prefix_len === 2, '清单声明两位前缀')
  assert(builtManifest.total === 4 && builtManifest.shards === 1, '计数与样本条数一致')
  assert(builtManifest.keys.join(',') === 'bo', 'keys 只有 bo')
  assert(builtManifest.source === source.source && builtManifest.license === source.license, '署名沿用源索引')
  assert(committedManifest.keys.join(',') === 'bo' && committedManifest.total === 4, '提交的清单 keys/total 与样本一致')
  assert(source.words[0]?.zh.includes('书'), '样本释义是词条里的原文，不是空串')

  console.log('[上传] search-slices 走 gzip，清单短缓存')
  const gzipReport = execFileSync(
    python,
    [
      '-c',
      `
import importlib.util
spec = importlib.util.spec_from_file_location("upload_data", "scripts/upload_data.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
checks = {
  "slice": mod.should_gzip("search-slices/bo.json", True),
  "manifest": mod.should_gzip("search-slices/index.json", True),
  "pad": mod.should_gzip("search-slices/a_.json", True),
  "off": mod.should_gzip("search-slices/bo.json", False),
  "book": mod.should_gzip("books/CET4.json", True),
  "short": "max-age=300" in mod.cache_control_for("search-slices/index.json"),
  "long": "immutable" in mod.cache_control_for("search-slices/bo.json"),
}
print("\\n".join(f"{k}={str(v).lower()}" for k, v in checks.items()))
`,
    ],
    { cwd: root, env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, encoding: 'utf8' },
  )
  const gzip = Object.fromEntries(
    gzipReport
      .trim()
      .split(/\r?\n/)
      .map((line) => {
        const [k, v] = line.split('=')
        return [k, v === 'true']
      }),
  )
  assert(gzip.slice && gzip.manifest && gzip.pad, '前缀切片和清单默认 Content-Encoding: gzip')
  assert(gzip.off === false, '--no-gzip 时切片不再压缩')
  assert(gzip.book === false, '整本词书不在这条 gzip 名单里')
  assert(gzip.short && gzip.long, '清单短缓存，切片 immutable')

  console.log('[缓存] 切片进 Cache API')
  assert(shouldPersistLookup('search-slices/index.json'), '切片清单要持久化')
  assert(shouldPersistLookup('search-slices/bo.json') && shouldPersistLookup('search-slices/a_.json'), '两位切片要持久化')
  assert(!shouldPersistLookup('search-slices/boo.json'), '三位路径不当成搜索切片')
  assert(shouldPersistLookup('search-index.json'), '全量索引仍然持久化，给包含 / 中文查询')

  console.log('[预连接] 只给不同源的词库主机')
  const page = 'https://tallshu.com/'
  assert(dataPreconnectHref('', page) === null, '空基址不预连接')
  assert(dataPreconnectHref('/data/linguabase/v1/', page) === null, '同源相对路径不预连接')
  assert(
    dataPreconnectHref('https://tallshu.com/data/linguabase/v1/', page) === null,
    '和页面同主机不预连接',
  )
  assert(
    dataPreconnectHref('https://data.tallshu.com/linguabase/v1/', page) === 'https://data.tallshu.com',
    'data.tallshu.com 预连接到 origin',
  )
  assert(
    dataPreconnectHref('https://pub-8ddd0a088ebd4431a9d3f3d3d6ddf92a.r2.dev/linguabase/v1', page) ===
      'https://pub-8ddd0a088ebd4431a9d3f3d3d6ddf92a.r2.dev',
    'r2.dev 公开地址也会预连接，并补上尾斜杠之外的 origin',
  )
  const html = readFileSync(join(root, 'index.html'), 'utf8')
  const script = html.slice(html.indexOf('<script>'), html.indexOf('</script>'))
  assert(script.includes('dns-prefetch') && script.includes('preconnect'), 'HTML 壳会插入 dns-prefetch 和 preconnect')
  assert(script.includes('data.origin === location.origin'), '同主机不插入')
  assert(script.includes('crossOrigin'), 'preconnect 带 anonymous，对应 CORS fetch')
  assert(script.includes('shushu-data-base'), '构建期填入 VITE_DATA_BASE_URL')
  assert(!script.includes('VITE_TRANSLATION_BASE_URL'), '预连接脚本不读翻译基址')
  const prefetch = readFileSync(join(root, 'src/data/prefetchLookup.ts'), 'utf8')
  assert(prefetch.includes('search-slices/index.json'), '预热切片清单')
  assert(!prefetch.includes("'search-index.json'"), '预热列表不再包含整份 search-index.json')

  console.log('[查询] 拉丁词首先读切片，不等词本 index.json')
  resetAll()
  let releaseIndex = () => {}
  let indexGate = new Promise<void>((resolve) => {
    releaseIndex = resolve
  })
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/search-slices/index.json')) return jsonResponse(committedManifest)
    if (url.endsWith('/search-slices/bo.json')) {
      releaseIndex()
      return jsonResponse(committedSlice)
    }
    if (isBooksIndex(url)) {
      await indexGate
      return jsonResponse(booksIndex)
    }
    if (url.endsWith('/search-index.json')) return jsonResponse(source)
    return jsonResponse(null, 404)
  }) as typeof fetch
  const raced = await Promise.race([
    repository.searchAllWords('book', 10),
    new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 800)),
  ])
  releaseIndex()
  assert(raced !== 'timeout', '词首查询没有先死等词本 index.json')
  const hits = raced === 'timeout' ? [] : raced
  const book = hits.find((hit) => hit.word === 'book')
  assert(book?.zh === source.words[0]?.zh, 'book 的中文释义与样本原文一致')
  assert(book?.bookName === 'CET-4 四级', '词本显示名来自 index.json')
  assert(
    calls.some((url) => url.endsWith('/search-slices/bo.json')),
    `请求了 bo 切片（${calls.join(' | ')}）`,
  )
  assert(
    !calls.some((url) => url.endsWith('/search-index.json')),
    '词首结果出来之前没有下载整份 search-index.json',
  )
  const filled = await repository.completeSearchIndex('book', 2, 'tiered')
  assert(filled === null, '词首命中已经够 limit 时不再下全量索引')
  assert(!calls.some((url) => url.endsWith('/search-index.json')), 'limit 已满时仍然没有 search-index.json')

  const containsFirst = await repository.searchAllWords('ook', 10)
  assert(containsFirst.length === 0, 'ook 不是任何样本词的词首，切片结果为空')
  assert(!calls.some((url) => url.includes('/search-slices/oo.json')), '清单里没有 oo，不会去 404 那一片')
  const contains = await repository.completeSearchIndex('ook', 10, 'tiered')
  assert(calls.some((url) => url.endsWith('/search-index.json')), '包含匹配再拉全量索引')
  const contained = contains?.find((hit) => hit.word === 'book')
  assert(contained?.zh === source.words[0]?.zh, '全量索引补上的 book 仍是原文释义')

  console.log('[查询] 词本目录缺失时搜索仍然返回切片里的词')
  resetAll()
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/search-slices/index.json')) return jsonResponse(committedManifest)
    if (url.endsWith('/search-slices/bo.json')) return jsonResponse(committedSlice)
    if (url.endsWith('/search-index.json')) return jsonResponse(source)
    return jsonResponse(null, 404)
  }) as typeof fetch
  const unnamed = await repository.searchAllWords('boot', 5)
  assert(unnamed[0]?.word === 'boot', 'index.json 404 时仍能从切片搜到 boot')
  assert(unnamed[0]?.bookName === 'CET4', '没有词本目录时用词本 id 当名字')
  assert(unnamed[0]?.zh === source.words.find((row) => row.word === 'boot')?.zh, 'boot 释义未被改写')

  console.log('[查询] 中文释义走全量索引')
  resetAll()
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/search-slices/index.json') || url.includes('/search-slices/')) return jsonResponse(null, 404)
    if (isBooksIndex(url)) return jsonResponse(booksIndex)
    if (url.endsWith('/search-index.json')) return jsonResponse(source)
    return jsonResponse(null, 404)
  }) as typeof fetch
  const zhHits = await repository.searchAllWords('书', 10)
  assert(zhHits.some((hit) => hit.word === 'book' && hit.zh === source.words[0]?.zh), '中文「书」命中 book 的原文释义')
  assert(!calls.some((url) => url.includes('/search-slices/')), `中文查询不读前缀切片（${calls.join(' | ')}）`)
  assert(calls.some((url) => url.endsWith('/search-index.json')), '中文查询读取 search-index.json')

  console.log('[回退] 切片清单 404 时退回全量索引，且只探测一次')
  resetAll()
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    if (url.includes('/search-slices/')) return jsonResponse(null, 404)
    if (isBooksIndex(url)) return jsonResponse(booksIndex)
    if (url.endsWith('/search-index.json')) return jsonResponse(source)
    return jsonResponse(null, 404)
  }) as typeof fetch
  const fallback = await repository.searchAllWords('book', 5)
  assert(fallback.some((hit) => hit.id === 'oe-book'), '切片未发布时仍能从全量索引查到 book')
  const manifestCalls = calls.filter((url) => url.endsWith('/search-slices/index.json')).length
  await repository.searchAllWords('boot', 5)
  const manifestCallsAfter = calls.filter((url) => url.endsWith('/search-slices/index.json')).length
  assert(manifestCalls === 1 && manifestCallsAfter === 1, `清单 404 在本会话只请求一次（${manifestCallsAfter}）`)
  const widened = await repository.completeSearchIndex('boot', 5, 'ranked')
  assert(widened === null, '已经走了全量索引时，补全返回 null')

  const ranked = await repository.searchRanked('book', 2)
  assert(ranked[0]?.word === 'book', '全量索引的精确结果排在首位')
  ranked[0]?.bookNames.push('mutated')
  const again = await repository.searchRanked(' BOOK ', 2)
  assert(!again[0]?.bookNames.includes('mutated'), '重复查询不共享可变词本标签')
  resetAll()
  let available = false
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    if (available && url.endsWith('/search-index.json')) return jsonResponse(source)
    return jsonResponse(null, 404)
  }) as typeof fetch
  await lookupWordVariants(['book']).catch(() => null)
  available = true
  const recovered = await lookupWordVariants(['books', 'book'])
  assert(recovered?.word === 'book', '断网后自动重建阅读词典并命中候选词形')
  resetAll()
  globalThis.fetch = (async () => jsonResponse({ words: [] })) as typeof fetch
  assert(!(await repository.searchRanked('book', 2)).length, '重置后不复用旧词库结果')

  globalThis.fetch = realFetch
  console.log('')
  if (failed) {
    console.error(`${failed} 项失败`)
    process.exit(1)
  }
  console.log('搜索前缀切片单测全部通过 ✓')
}

main().catch((error) => {
  globalThis.fetch = realFetch
  console.error(error)
  process.exit(1)
})
