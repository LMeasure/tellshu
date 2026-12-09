/**
 * 翻译语料客户端单测（mock fetch，不依赖 46MB 分片）
 * ------------------------------------------------------------------
 * 覆盖：默认同源基址、不复用词库变量、精确命中带回署名、未命中返回 null、
 *       不请求 /api/translate、清单失败可重试。
 * 运行：npx tsx scripts/test_translation_client.ts
 */
import {
  ensureTranslationIndex,
  getTranslationAttribution,
  lookupLocal,
  normalizeTranslationBase,
  resetTranslationClient,
  translationBaseUrl,
} from '../src/data/translationClient'

let failed = 0
const realError = console.error
function assert(cond: boolean, msg: string) {
  if (cond) console.log('  ✓', msg)
  else {
    realError('  ✗', msg)
    failed++
  }
}
function eq(actual: unknown, expected: unknown, msg: string) {
  assert(actual === expected, `${msg}（实际 ${String(actual)}，期望 ${String(expected)}）`)
}

const BASE = '/data/translation/v1/'
const files: Record<string, unknown> = {
  [`${BASE}manifest.json`]: {
    version: 2,
    source: 'Tatoeba (manythings.org/anki) + United Nations Parallel Corpus v1.0',
    license: 'CC BY 2.0 FR (Tatoeba) + UN Corpus terms of use',
    citation: 'Ziemski, Junczys-Dowmunt & Pouliquen (2016), The United Nations Parallel Corpus, LREC 2016.',
    pairs: 2,
    un_pairs: 1,
    shards: ['h', 't', 'other'],
  },
  [`${BASE}h.json`]: [
    ['hello world', '你好世界', 'CC BY 2.0 FR Tatoeba (https://tatoeba.org)'],
    ['hello world', '不应覆盖第一条', 'ignored'],
  ],
  [`${BASE}t.json`]: [
    ['this is real data', '这是真实数据', 'UN Corpus v1.0 (United Nations)'],
  ],
}

let calls: string[] = []
const realFetch = globalThis.fetch

function installMock(missingManifest = false) {
  calls = []
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    if (url.includes('/api/translate')) {
      throw new Error('本地查找不应调用在线翻译')
    }
    if (missingManifest && url.endsWith('manifest.json')) {
      return { ok: false, status: 404, json: async () => null } as unknown as Response
    }
    const body = files[url]
    if (body === undefined) {
      return { ok: false, status: 404, json: async () => null } as unknown as Response
    }
    return { ok: true, status: 200, json: async () => body } as unknown as Response
  }) as unknown as typeof fetch
}

function restoreFetch() {
  globalThis.fetch = realFetch
}

async function main() {
  console.log('[translationClient] 基址')
  eq(normalizeTranslationBase(undefined), BASE, '空基址回退同源 /data/translation/v1/')
  eq(normalizeTranslationBase(''), BASE, '空白基址回退同源')
  eq(
    normalizeTranslationBase('https://cdn.example/translation/v1'),
    'https://cdn.example/translation/v1/',
    '显式基址补尾斜杠',
  )
  const base = translationBaseUrl()
  assert(base.endsWith('/'), '运行时基址以 / 结尾')
  assert(!base.includes('linguabase'), '运行时基址不指向词库前缀')
  assert(!base.includes('data.shushu.app'), '运行时基址不写死 data.shushu.app')
  assert(!base.includes('r2.dev'), '运行时基址不写死 r2.dev')
  assert(
    base === BASE || /\/translation\/v1\/$/.test(base),
    `基址是同源或 translation/v1 前缀（实际 ${base}）`,
  )
  const runtimeGlobal = globalThis as { __SHUSHU_TRANSLATION_BASE__?: string }
  runtimeGlobal.__SHUSHU_TRANSLATION_BASE__ = 'https://data.tallshu.com/translation/v1'
  eq(
    translationBaseUrl(),
    'https://data.tallshu.com/translation/v1/',
    '运行期覆盖优先，并补上末尾斜杠',
  )
  delete runtimeGlobal.__SHUSHU_TRANSLATION_BASE__
  eq(translationBaseUrl(), base, '清掉运行期覆盖后回到构建期或同源基址')

  console.log('[translationClient] 精确查找')
  resetTranslationClient()
  installMock()
  const hit = await lookupLocal('Hello, WORLD!')
  eq(hit?.text, '你好世界', '精确命中返回分片里的译文，不改写')
  eq(hit?.attribution, 'CC BY 2.0 FR Tatoeba (https://tatoeba.org)', '命中带回第三列署名')
  assert(calls.some((url) => url.endsWith('/h.json')), '按首字母按需请求分片')
  assert(!calls.some((url) => url.includes('/api/translate')), '查找路径不调用 /api/translate')
  assert(!calls.some((url) => url.includes('linguabase')), '查找路径不读词库')

  const again = await lookupLocal('Hello, WORLD!')
  eq(again?.text, '你好世界', '已加载分片可再次命中')
  const hLoads = calls.filter((url) => url.endsWith('/h.json')).length
  eq(hLoads, 1, '同一分片只请求一次')

  const partial = await lookupLocal('This is real data. Something unknown.')
  eq(partial?.hits, 1, '逐句只统计真实命中')
  assert(partial?.text.includes('这是真实数据'), '命中句使用语料原文')
  assert(partial?.text.includes('[未收录] Something unknown.'), '未命中句标注，不编造')
  assert(partial?.attribution.includes('UN Corpus'), '逐句署名保留联合国来源')

  eq(await lookupLocal('hello worlds'), null, '近似句返回 null')
  eq(await lookupLocal(''), null, '空文本返回 null')

  const info = await getTranslationAttribution()
  assert(info?.license.includes('CC BY 2.0 FR') === true, '清单许可证含 CC BY 2.0 FR')
  assert(info?.citation?.includes('LREC 2016') === true, '清单引用含 LREC 2016')
  eq(info?.un_pairs, 1, '清单保留 un_pairs')

  console.log('[translationClient] 清单失败')
  resetTranslationClient()
  installMock(true)
  let threw = false
  try {
    await lookupLocal('Hello, WORLD!')
  } catch {
    threw = true
  }
  assert(threw, '清单不可用时抛错，不返回编造译文')
  eq(await getTranslationAttribution(), null, '清单不可用时署名为空')

  resetTranslationClient()
  installMock(false)
  const recovered = await ensureTranslationIndex()
  assert(recovered.includes('h'), '清单失败后可以重新加载')

  restoreFetch()
  resetTranslationClient()

  if (failed) {
    realError(`${failed} 项失败`)
    process.exit(1)
  }
  console.log('翻译语料客户端单测全部通过 ✓')
}

main().catch((err) => {
  restoreFetch()
  realError(err)
  process.exit(1)
})
