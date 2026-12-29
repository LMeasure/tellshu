/**
 * dataClient 单测（P0 数据外置）
 * ------------------------------------------------------------------
 * 验证点：
 *   1. 基址解析优先级：运行期覆盖 > 构建期 env > 同源回退，且末尾补 `/`
 *   2. 相对路径拼接 + 目录穿越拒绝
 *   3. 成功才入缓存（失败不能被永久缓存，否则网络抖动后刷新前再也拿不到数据）
 *   4. 404/403 不重试；5xx 才重试
 *   5. LRU 有界，不会无限增长
 * 运行：npx tsx scripts/test_data_client.ts
 */
import {
  clearDataCache,
  dataBaseUrl,
  dataCacheSize,
  dataUrl,
  fetchData,
  resetDataBaseUrl,
  DATA_VERSION,
} from '../src/data/dataClient'
import { loadLinguaBank, loadLinguaThemes } from '../src/data/repository'

type MockRes = { ok: boolean; status: number; body: unknown; contentType?: string }
let calls: string[] = []
let responder: (url: string) => MockRes = () => ({ ok: true, status: 200, body: {} })

const realError = console.error
const realWarn = console.warn
let failed = 0

/** 用原始 console.error 打印失败——静音期间也不能吞掉断言结果。 */
function assert(cond: boolean, msg: string) {
  if (cond) console.log('  ✓', msg)
  else {
    realError('  ✗', msg)
    failed++
  }
}

/** 每个子场景开始时调用：清缓存 + 清请求计数。 */
function resetScenario() {
  clearDataCache()
  calls = []
}

let consoleMuted = false

function muteConsole() {
  if (consoleMuted) return
  consoleMuted = true
  console.error = () => undefined
  console.warn = () => undefined
}
function unmuteConsole() {
  if (!consoleMuted) return
  consoleMuted = false
  console.error = realError
  console.warn = realWarn
}

const realFetch = globalThis.fetch
function installMock() {
  calls = []
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    const r = responder(url)
    return {
      ok: r.ok,
      status: r.status,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-type' ? (r.contentType ?? 'application/json') : null,
      },
      json: async () => r.body,
    } as unknown as Response
  }) as unknown as typeof fetch
}
function restoreFetch() {
  globalThis.fetch = realFetch
}

async function main() {
  console.log('[dataClient] 基址解析')
  resetDataBaseUrl()
  const sameOrigin = dataBaseUrl()
  assert(sameOrigin === `/data/linguabase/${DATA_VERSION}/`, `默认同源回退（实际 ${sameOrigin}）`)

  // 运行期覆盖：末尾缺 / 时自动补上
  ;(globalThis as unknown as { __SHUSHU_DATA_BASE__?: string }).__SHUSHU_DATA_BASE__ =
    'https://data.shushu.app/linguabase/v1'
  resetDataBaseUrl()
  const overridden = dataBaseUrl()
  assert(
    overridden === 'https://data.shushu.app/linguabase/v1/',
    `运行期覆盖并补尾斜杠（实际 ${overridden}）`,
  )
  assert(
    dataUrl('bank/L1.json') === 'https://data.shushu.app/linguabase/v1/bank/L1.json',
    '相对路径拼到外部存储（实际 ' + dataUrl('bank/L1.json') + '）',
  )
  delete (globalThis as unknown as { __SHUSHU_DATA_BASE__?: string }).__SHUSHU_DATA_BASE__
  resetDataBaseUrl()

  ;(globalThis as unknown as { location?: { hostname: string } }).location = { hostname: 'localhost' }
  ;(globalThis as unknown as { __SHUSHU_DATA_BASE__?: string }).__SHUSHU_DATA_BASE__ =
    'https://data.tallshu.com/linguabase/v1/'
  resetDataBaseUrl()
  const localPage = dataBaseUrl()
  assert(
    localPage === `/data/linguabase/${DATA_VERSION}/`,
    `localhost 页面不直连 data.tallshu.com（实际 ${localPage}）`,
  )
  delete (globalThis as unknown as { location?: { hostname: string } }).location
  delete (globalThis as unknown as { __SHUSHU_DATA_BASE__?: string }).__SHUSHU_DATA_BASE__
  resetDataBaseUrl()

  console.log('[dataClient] 路径拼接与安全防护')
  assert(
    DATA_VERSION === 'v1',
    `默认数据版本为 v1（实际 ${DATA_VERSION}）—— 版本写进路径，可灰度可回滚`,
  )
  assert(
    dataUrl('index.json') === `/data/linguabase/${DATA_VERSION}/index.json`,
    `普通相对路径带版本号（实际 ${dataUrl('index.json')}）`,
  )
  assert(
    dataUrl('/defs/bank_L1.json') === `/data/linguabase/${DATA_VERSION}/defs/bank_L1.json`,
    '前导 / 会被去掉，不产生双斜杠',
  )
  let threw = false
  try {
    dataUrl('../../package.json')
  } catch {
    threw = true
  }
  assert(threw, '含 .. 的路径直接抛错（防目录穿越）')

  console.log('[dataClient] 缓存与重试')
  installMock()
  muteConsole()

  // 成功 → 只请求一次，第二次命中缓存
  resetScenario()
  responder = () => ({ ok: true, status: 200, body: [1, 2, 3] })
  const a1 = await fetchData<number[]>('bank/L1.json', [])
  const a2 = await fetchData<number[]>('bank/L1.json', [])
  assert(a1.length === 3 && a2.length === 3, '成功返回真实数据')
  assert(calls.length === 1, `成功结果被复用，只发 1 次请求（实际 ${calls.length}）`)

  // 404 → 返回 fallback，且不入缓存（下次会重试）
  resetScenario()
  responder = () => ({ ok: false, status: 404, body: null })
  const b1 = await fetchData<string[]>('defs/nope.json', [])
  assert(b1.length === 0, '404 返回 fallback（空数组，不编造）')
  assert(calls.length === 1, `404 不重试，只发 1 次（实际 ${calls.length}）`)
  const b2 = await fetchData<string[]>('defs/nope.json', [])
  assert(b2.length === 0 && calls.length === 2, '失败结果不入缓存，下次会重新尝试')

  // 500 → 重试 1 次（共 2 次）后返回 fallback
  resetScenario()
  responder = () => ({ ok: false, status: 500, body: null })
  const c1 = await fetchData<string[]>('bank/L2.json', [])
  assert(c1.length === 0, '5xx 重试耗尽后返回 fallback')
  assert(calls.length === 2, `5xx 共发 2 次（首试 + 1 次重试，实际 ${calls.length}）`)

  resetScenario()
  responder = () => {
    throw new TypeError('Failed to fetch')
  }
  const net1 = await fetchData<string[]>('words/index.json', [])
  const afterFail = calls.length
  const net2 = await fetchData<string[]>('words/boo.json', [])
  assert(net1.length === 0 && net2.length === 0, '网络失败返回 fallback')
  assert(afterFail === 2, `网络失败会重试一次（实际 ${afterFail}）`)
  assert(calls.length > afterFail, `这次失败不代表下一个词也没有，仍会再请求（实际 ${calls.length}）`)
  clearDataCache()

  console.log('[dataClient] LRU 有界')
  resetScenario()
  responder = (url) => ({ ok: true, status: 200, body: { url } })
  for (let i = 0; i < 60; i += 1) {
    await fetchData<unknown>(`themes/t${i}.json`, null)
  }
  assert(
    dataCacheSize() <= 48,
    `缓存条目被限制在上限内（实际 ${dataCacheSize()} ≤ 48）`,
  )
  assert(dataCacheSize() === 48, `连续 60 次请求后缓存为 48（实际 ${dataCacheSize()}）`)

  console.log('[dataClient] HTML 回落不当作词库')
  resetScenario()
  responder = () => ({
    ok: true,
    status: 200,
    body: '<!doctype html><title>述树</title>',
    contentType: 'text/html; charset=utf-8',
  })
  const html1 = await fetchData<null>('index.json', null)
  assert(html1 === null, '200 + text/html（SPA 回落）返回 fallback，不编造词条')
  assert(calls.length === 1, `HTML 响应不重试（实际 ${calls.length}）`)
  const html2 = await fetchData<null>('index.json', null)
  assert(html2 === null && calls.length === 2, 'HTML 结果不入缓存，下次会重新尝试')

  console.log('[repository] 主题 / 难度档失败不钉死空列表')
  resetScenario()
  responder = (url) => {
    if (url.endsWith('themes/index.json')) return { ok: false, status: 404, body: null }
    if (url.endsWith('bank/index.json')) return { ok: false, status: 404, body: null }
    return { ok: true, status: 200, body: {} }
  }
  const themesMiss = await loadLinguaThemes()
  const bankMiss = await loadLinguaBank()
  assert(themesMiss.length === 0 && bankMiss.length === 0, '索引 404 时主题和难度档都是空列表')
  const missedCalls = calls.length
  responder = (url) => {
    if (url.endsWith('themes/index.json')) {
      return {
        ok: true,
        status: 200,
        body: { themes: [{ id: 'animals', name: 'animals', name_zh: '动物', count: 428, file: 'themes/animals.json', levels: [] }] },
      }
    }
    if (url.endsWith('bank/index.json')) {
      return {
        ok: true,
        status: 200,
        body: { bank: [{ id: 'L1', level: 1, label: '基础常用', count: 1775, file: 'bank/L1.json' }] },
      }
    }
    return { ok: true, status: 200, body: {} }
  }
  const themesHit = await loadLinguaThemes()
  const bankHit = await loadLinguaBank()
  assert(
    themesHit.length === 1 && themesHit[0]?.name_zh === '动物',
    `失败后再次读取能拿到真实主题（实际 ${themesHit.map((t) => t.name_zh).join(',') || '空'}）`,
  )
  assert(
    bankHit.length === 1 && bankHit[0]?.label === '基础常用',
    `失败后再次读取能拿到真实难度档（实际 ${bankHit.map((b) => b.label).join(',') || '空'}）`,
  )
  assert(calls.length > missedCalls, '失败结果没有被 repository 钉死，后续请求真的发出去了')
  const themesAgain = await loadLinguaThemes()
  assert(themesAgain === themesHit, '成功读到的主题清单会被复用')

  console.log('[dataClient] Cache API 只留下成功的检索 JSON')
  class MemCache {
    map = new Map<string, Response>()
    async match(request: string) {
      return this.map.get(String(request))
    }
    async put(request: string, response: Response) {
      this.map.set(String(request), response)
    }
    async delete(request: string) {
      return this.map.delete(String(request))
    }
  }
  const mem = new MemCache()
  const prevCaches = (globalThis as { caches?: unknown }).caches
  ;(globalThis as { caches?: unknown }).caches = { open: async () => mem }
  resetScenario()
  let persistCalls = 0
  globalThis.fetch = (async () => {
    persistCalls += 1
    return new Response(JSON.stringify({ words: [1] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  const persisted = await fetchData<{ words: number[] } | null>('search-index.json', null)
  assert(persisted?.words?.length === 1 && persistCalls === 1, '搜索索引首次从网络读取')
  clearDataCache()
  const persistedAgain = await fetchData<{ words: number[] } | null>('search-index.json', null)
  assert(
    persistedAgain?.words?.length === 1 && persistCalls === 1,
    `回访命中 Cache API，不再下载（实际请求 ${persistCalls}）`,
  )
  resetScenario()
  persistCalls = 0
  globalThis.fetch = (async () => {
    persistCalls += 1
    return new Response('<!doctype html><title>述树</title>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
  }) as typeof fetch
  const htmlPersisted = await fetchData<null>('catalog.json', null)
  clearDataCache()
  const htmlPersistedAgain = await fetchData<null>('catalog.json', null)
  assert(htmlPersisted === null && htmlPersistedAgain === null, 'HTML 回落仍然只当缺失')
  assert(persistCalls === 2, `HTML 不写入 Cache API，下次仍请求（实际 ${persistCalls}）`)
  ;(globalThis as { caches?: unknown }).caches = prevCaches

  unmuteConsole()
  restoreFetch()

  console.log('')
  if (failed) {
    console.error(`${failed} 项失败`)
    process.exit(1)
  }
  console.log('dataClient 单测全部通过 ✓')
}

main().catch((e) => {
  unmuteConsole()
  restoreFetch()
  console.error(e)
  process.exit(1)
})
