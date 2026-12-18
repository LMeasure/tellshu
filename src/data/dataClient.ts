/**
 * 数据访问客户端（P0：词库数据外置）
 * ------------------------------------------------------------------
 * 背景：词库数据 410MB（含 353MB 英文释义分片）原先放在 `public/` 下，
 * vite 会在 build 时把它整包复制进 `dist`，构建产物爆炸且无法做灰度/换源。
 * 现在数据移到仓库根的 `data/linguabase/v1/`，**不参与打包**：
 *
 *   - 开发 / 本地预览：vite 中间件以同源路径 `/data/linguabase/v1/` 直出本地文件
 *   - 生产部署：由 `VITE_DATA_BASE_URL` 指向对象存储。目标是 Cloudflare 代理的
 *     自定义域名 https://data.tallshu.com/linguabase/v1/ ；改这个变量并重新构建即可。
 *     自定义域名生效前，`*.r2.dev` 公开地址仍可用（未命中时 RTT 更高）。
 *     翻译语料走单独的 `VITE_TRANSLATION_BASE_URL`，不要指到 linguabase/。
 *     跨域时桶的 CORS 要允许页面 Origin（https://tallshu.com 与 http://localhost:5173）。
 *
 * 本模块是**唯一**的数据出口，统一负责：
 *   1. 基址解析（运行期覆盖 → 构建期 env → 同源回退）
 *   2. 相对路径拼接 + 目录穿越防护
 *   3. 超时（AbortController）/ 有限重试 / 并发请求去重
 *   4. 有界 LRU 缓存：释义分片上百 MB，绝不能无限驻留内存
 *   5. 检索索引、前缀切片与单词微词分片的 Cache API：只存解析成功的 JSON，
 *      回访不再重下；HTML 回落与失败占位一律不写入
 *
 * 约定：`fetchData` **永不抛异常**，失败返回调用方给的 fallback，
 * 与 repository 层"取不到就返回空集合、绝不编造假数据"的既有语义一致。
 */

/**
 * 数据版本号：数据目录带版本号（v1/v2…），前端发新版时新旧数据可并存，避免缓存串味。
 * 由 `VITE_DATA_VERSION` 覆盖，默认 `v1`。
 *
 * **路径即版本**：发新版数据 = 上传一份到 `linguabase/v2/`，再把本变量改成 `v2` 重新部署。
 * 老客户端继续读 `v1`，互不影响，可灰度、可秒回滚 —— 这是当初把版本号写进路径的用意，
 * 所以这里必须能靠环境变量切，而不是改代码。
 */
export const DATA_VERSION = (import.meta.env?.VITE_DATA_VERSION as string | undefined) || 'v1'

/**
 * 应用基址。写成 `import.meta.env?.BASE_URL` 而不是 `import.meta.env.BASE_URL`，
 * 是为了让本模块能在 Node（tsx 单测）里被 import —— 那里没有 vite 注入的 env。
 */
const APP_BASE = (import.meta.env?.BASE_URL as string | undefined) || '/'

/** 同源回退基址（开发中间件 / 自托管时数据就挂在这个路径下）。 */
const SAME_ORIGIN_BASE = `${APP_BASE}data/linguabase/${DATA_VERSION}/`

/** 运行期覆盖：允许不重新构建就切换数据源（写在 index.html 的 inline script 里）。 */
type RuntimeOverride = { __SHUSHU_DATA_BASE__?: string }

function normalizeBase(raw: string): string {
  const base = raw.trim()
  if (!base) return SAME_ORIGIN_BASE
  return base.endsWith('/') ? base : `${base}/`
}

function pageHostname(): string {
  const loc = (globalThis as { location?: { hostname?: string } }).location
  return typeof loc?.hostname === 'string' ? loc.hostname : ''
}

/** 本机页面走同源 /data，交给 dev / preview 代理。5174 不在词库 CORS 允许列表里。 */
function pageIsLocalhost(): boolean {
  const host = pageHostname()
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
}

function resolveBase(): string {
  // 生产站点不是 localhost，仍用构建期的 VITE_DATA_BASE_URL。
  if (pageIsLocalhost()) return SAME_ORIGIN_BASE
  const runtime = (globalThis as unknown as RuntimeOverride).__SHUSHU_DATA_BASE__
  if (runtime) return normalizeBase(runtime)
  const env = import.meta.env?.VITE_DATA_BASE_URL
  if (env) return normalizeBase(env)
  return SAME_ORIGIN_BASE
}

let cachedBase: string | null = null

/** 当前数据基址（惰性解析并缓存，末尾一定带 `/`）。 */
export function dataBaseUrl(): string {
  if (cachedBase === null) cachedBase = resolveBase()
  return cachedBase
}

/** 测试用：重置基址缓存（运行期覆盖可能在测试中途被改写）。 */
export function resetDataBaseUrl(): void {
  cachedBase = null
}

/**
 * 词库基址如果和页面不同源，HTML 壳要预连接的 origin；同源或空基址返回 null。
 * 与 index.html 里的预连接脚本同一规则。翻译基址不从这里走。
 */
export function dataPreconnectHref(dataBase: string, pageHref: string): string | null {
  const raw = dataBase.trim()
  if (!raw || raw.includes('%VITE_')) return null
  let page: URL
  let data: URL
  try {
    page = new URL(pageHref)
    data = new URL(raw, page)
  } catch {
    return null
  }
  if (data.protocol !== 'http:' && data.protocol !== 'https:') return null
  if (data.origin === page.origin) return null
  return data.origin
}

/**
 * 相对路径 → 完整 URL。
 * 传入的 rel 形如 `index.json` / `books/CET4.json` / `defs/bank_L1.json`。
 * 只允许仓库内生成的相对路径：去掉前导 `/`，出现 `..` 视为非法。
 */
export function dataUrl(rel: string): string {
  const clean = rel.replace(/^\/+/, '')
  if (clean.includes('..')) {
    throw new Error(`[dataClient] 非法数据路径（含 ..）：${rel}`)
  }
  return `${dataBaseUrl()}${clean}`
}

/** 是否有界缓存之外的自定义抓取选项。 */
export interface DataFetchOptions {
  /** 超时毫秒数，默认 30s（释义分片最大约 10MB，弱网下需要放宽）。 */
  timeoutMs?: number
  /** 额外重试次数（不含首次），默认 1；仅对网络错误与 5xx 生效。 */
  retries?: number
  /** 是否写入 LRU 缓存，默认 true。 */
  cache?: boolean
  /** 外部取消信号（如组件卸载）。 */
  signal?: AbortSignal
}

/** 只把检索索引、前缀切片和单词微词分片放进 Cache API。整本词书与释义分片太大，不在这里再存一份。 */
const PERSIST_CACHE = 'shushu-json-v1'

export function shouldPersistLookup(rel: string): boolean {
  if (
    rel === 'search-index.json' ||
    rel === 'index.json' ||
    rel === 'catalog.json' ||
    rel === 'manifest.json' ||
    rel === 'themes/index.json' ||
    rel === 'bank/index.json' ||
    rel === 'words/index.json' ||
    rel === 'search-slices/index.json'
  ) {
    return true
  }
  // 与 wordShardKey 的三位键一致：words/boo.json、words/a__.json
  if (/^words\/[a-z_]{3}\.json$/.test(rel)) return true
  // 与 searchSliceKey 的两位键一致：search-slices/bo.json、search-slices/a_.json
  return /^search-slices\/[a-z_]{2}\.json$/.test(rel)
}

export type FetchJsonFailure = 'http' | 'html' | 'network' | 'aborted' | 'bad-json'

export interface FetchJsonOk<T> {
  ok: true
  data: T
  /** true = 来自内存 LRU 或 Cache API，这次没有打网络 */
  fromCache: boolean
}
export interface FetchJsonErr {
  ok: false
  reason: FetchJsonFailure
  status?: number
}
export type FetchJsonResult<T> = FetchJsonOk<T> | FetchJsonErr

/** 飞行中请求表：仅用于并发去重，落地后立刻移除，不复用失败结果。 */
const inflight = new Map<string, Promise<FetchJsonResult<unknown>>>()

/**
 * 本会话词库主机已经网络失败（CORS、断网、超时）。
 * 选区里每个词都会再拉索引；不记住的话，一个词要等一轮超时。
 * 404 不走这里，索引文件稍后出现仍然能读到。
 */
let dataNetworkDown = false

/**
 * 有界 LRU 缓存。**只缓存成功结果**——网络抖动导致的空结果如果被缓存，
 * 用户刷新前就再也拿不到数据了。
 */
class LruPromiseCache {
  private readonly map = new Map<string, unknown>()

  constructor(private readonly maxEntries: number) {}

  get<T>(key: string): Promise<T> | undefined {
    if (!this.map.has(key)) return undefined
    const value = this.map.get(key) as Promise<T>
    // 重新插入以刷新到最新（Map 保持插入顺序）
    this.map.delete(key)
    this.map.set(key, value)
    return value
  }

  set<T>(key: string, value: Promise<T>): void {
    if (this.map.has(key)) this.map.delete(key)
    this.map.set(key, value)
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next()
      if (oldest.done) break
      this.map.delete(oldest.value)
    }
  }

  clear(): void {
    this.map.clear()
  }

  get size(): number {
    return this.map.size
  }
}

/**
 * 缓存上限 48 条。
 * 覆盖：索引类 4 + 词本 5 + 主题 46 + bank 30 + 常用释义若干；
 * 超出后淘汰最久未用，避免用户连刷 L3 时释义分片把内存吃满。
 */
const cache = new LruPromiseCache(48)

/** 测试 / 内存告警时用：清空数据缓存。 */
export function clearDataCache(): void {
  cache.clear()
  inflight.clear()
  dataNetworkDown = false
}

/** 当前缓存条目数（调试用）。 */
export function dataCacheSize(): number {
  return cache.size
}

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_RETRIES = 1

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 超时 + 外部取消合并成一个 signal。 */
function createTimeoutSignal(
  timeoutMs: number,
  external?: AbortSignal,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  const onExternalAbort = () => controller.abort()
  if (external) {
    if (external.aborted) controller.abort()
    else external.addEventListener('abort', onExternalAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer)
      external?.removeEventListener('abort', onExternalAbort)
    },
  }
}

/** 是否值得重试：网络错误、超时、5xx。4xx（尤其 404）不重试——那是数据缺失。 */
function isRetryable(error: unknown, status?: number): boolean {
  if (status !== undefined) return status >= 500
  return error instanceof TypeError || (error instanceof DOMException && error.name === 'AbortError')
}

function cachesAvailable(): boolean {
  return typeof caches !== 'undefined' && typeof caches.open === 'function'
}

async function readPersistent(url: string): Promise<{ hit: true; data: unknown } | { hit: false }> {
  if (!cachesAvailable()) return { hit: false }
  try {
    const cacheStore = await caches.open(PERSIST_CACHE)
    const res = await cacheStore.match(url)
    if (!res) return { hit: false }
    const contentType = res.headers?.get?.('content-type') ?? ''
    if (contentType.toLowerCase().includes('text/html')) {
      await cacheStore.delete(url).catch(() => undefined)
      return { hit: false }
    }
    const data = await res.json()
    if (data === null || data === undefined) return { hit: false }
    return { hit: true, data }
  } catch {
    return { hit: false }
  }
}

async function writePersistent(url: string, response: Response): Promise<void> {
  if (!cachesAvailable()) return
  try {
    const cacheStore = await caches.open(PERSIST_CACHE)
    await cacheStore.put(url, response)
  } catch {
    // 配额或隐私模式写不进去时，内存 LRU 仍然有效。
  }
}

/**
 * 抓取一个 JSON 数据分片，并说明失败原因。
 * 成功结果进内存 LRU；检索索引与单词分片再进 Cache API。
 * HTML、4xx、网络失败、`null` 都不进任何一层缓存。
 */
export async function fetchJson<T>(
  rel: string,
  opts: DataFetchOptions = {},
): Promise<FetchJsonResult<T>> {
  const useCache = opts.cache !== false
  if (useCache) {
    const hit = cache.get<T>(rel)
    if (hit) return { ok: true, data: await hit, fromCache: true }
    const pending = inflight.get(rel)
    if (pending) return pending as Promise<FetchJsonResult<T>>
  }
  if (dataNetworkDown) return { ok: false, reason: 'network' }

  const task = loadJson<T>(rel, opts).then(
    (result) => {
      if (useCache) inflight.delete(rel)
      if (useCache && result.ok && result.data !== null && result.data !== undefined) {
        cache.set(rel, Promise.resolve(result.data))
      }
      return result
    },
    (error: unknown) => {
      if (useCache) inflight.delete(rel)
      throw error
    },
  )
  if (useCache) inflight.set(rel, task)
  return task
}

async function loadJson<T>(rel: string, opts: DataFetchOptions): Promise<FetchJsonResult<T>> {
  const url = dataUrl(rel)
  if (opts.cache !== false && shouldPersistLookup(rel)) {
    const persisted = await readPersistent(url)
    if (persisted.hit) return { ok: true, data: persisted.data as T, fromCache: true }
  }
  return runFetchJson<T>(url, rel, opts)
}

/** 真正的抓取循环：超时 / 重试 / 错误分类。成功的检索 JSON 才会写入 Cache API。 */
async function runFetchJson<T>(
  url: string,
  rel: string,
  opts: DataFetchOptions,
): Promise<FetchJsonResult<T>> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const retries = opts.retries ?? DEFAULT_RETRIES
  const external = opts.signal
  let lastStatus: number | undefined
  let sawNetwork = false
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) await sleep(400 * attempt)
    const { signal, dispose } = createTimeoutSignal(timeoutMs, external)
    try {
      const res = await fetch(url, { signal })
      if (!res.ok) {
        lastStatus = res.status
        // 404/403 等：数据确实不存在，重试没有意义
        if (!isRetryable(undefined, res.status)) return { ok: false, reason: 'http', status: res.status }
        continue
      }
      // 站点 SPA 回落会用 200 + index.html 应答 /data/linguabase/... 。
      // 那不是词库。当成缺失，不把 HTML 当 JSON 解析，也不写入缓存。
      const contentType = res.headers?.get?.('content-type') ?? ''
      if (contentType.toLowerCase().includes('text/html')) {
        console.warn(
          `[dataClient] 数据地址返回了 HTML 而不是 JSON ${url}（未设置 VITE_DATA_BASE_URL 时，Pages 会把 /data/linguabase/ 回落成首页）`,
        )
        return { ok: false, reason: 'html', status: res.status }
      }
      const persist =
        opts.cache !== false && shouldPersistLookup(rel) && typeof res.clone === 'function'
      const bodyClone = persist ? res.clone() : null
      let data: T
      try {
        data = (await res.json()) as T
      } catch (error) {
        console.error(`[dataClient] JSON 解析失败 ${url}`, error)
        return { ok: false, reason: 'bad-json', status: res.status }
      }
      if (data === null || data === undefined) {
        return { ok: false, reason: 'bad-json', status: res.status }
      }
      if (bodyClone) await writePersistent(url, bodyClone)
      return { ok: true, data, fromCache: false }
    } catch (error) {
      if (external?.aborted) return { ok: false, reason: 'aborted' }
      if (!isRetryable(error)) {
        console.error(`[dataClient] 读取失败 ${url}`, error)
        dataNetworkDown = true
        return { ok: false, reason: 'network' }
      }
      sawNetwork = true
      lastStatus = undefined
      if (attempt === retries) {
        console.error(`[dataClient] 拉取失败（已重试 ${retries} 次）${url}`, error)
      }
    } finally {
      dispose()
    }
  }
  if (sawNetwork) {
    dataNetworkDown = true
    console.warn(`[dataClient] 数据网络不可用 ${url}，本会话不再逐词重试`)
    return { ok: false, reason: 'network' }
  }
  console.warn(`[dataClient] 数据不可用 ${url}${lastStatus ? ` (HTTP ${lastStatus})` : ''}`)
  return { ok: false, reason: 'http', status: lastStatus }
}

/**
 * 抓取一个 JSON 数据分片。
 * @param rel     相对数据根目录的路径，如 `bank/L1.json`
 * @param fallback 失败时的返回值（空数组 / null / {}），**绝不编造真实词数据**
 * @param opts    超时、重试、缓存开关
 */
export async function fetchData<T>(
  rel: string,
  fallback: T,
  opts: DataFetchOptions = {},
): Promise<T> {
  const result = await fetchJson<T>(rel, opts)
  if (!result.ok) return fallback
  return result.data
}

/**
 * 预取（不等待结果，供鼠标悬停 / 空闲时预热）。
 * 命中缓存则不发请求。
 */
export function prefetchData(rel: string): void {
  void fetchData<unknown>(rel, null).catch(() => undefined)
}
