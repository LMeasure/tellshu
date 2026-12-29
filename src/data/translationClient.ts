/**
 * 本地翻译语料客户端（唯一 fetch 翻译分片的地方）。
 *
 * - 数据外置在 `data/translation/v1/`，按英文首字母分片，按需加载并缓存；
 * - 基址与词库分开，不使用、不改写 `VITE_DATA_BASE_URL`。解析顺序：
 *   1. 运行期覆盖 `window.__SHUSHU_TRANSLATION_BASE__`（不必重新构建）
 *   2. 构建期 `VITE_TRANSLATION_BASE_URL`
 *   3. 同源回退 `/data/translation/v1/`（开发中间件 / 自托管）
 *   生产前缀示例：`https://data.tallshu.com/translation/v1/`。
 *   对象键不必再套一层 `/data/`，PWA 规则匹配 `/translation/vN/`；
 * - 只做精确查找，查不到返回 null，界面显示「未收录」，不编造译文；
 * - 每条真实译文附逐句署名（数据第三列）。
 */
import {
  lookupLocalTranslation,
  normalizeTranslationKey,
  splitForLookup,
} from '@/domain/localTranslation'

const APP_BASE = (import.meta.env?.BASE_URL as string | undefined) || '/'
const SAME_ORIGIN_TRANSLATION_BASE = `${APP_BASE}data/translation/v1/`

type StoredRow = [zh: string, attribution: string]
type RuntimeOverride = { __SHUSHU_TRANSLATION_BASE__?: string }

const loaded = new Set<string>()
const entries = new Map<string, StoredRow>()
let loading: Promise<string[]> | null = null

/** 空值回退同源；有值时补上末尾 `/`。 */
export function normalizeTranslationBase(raw: string | undefined): string {
  const base = raw?.trim() ?? ''
  if (!base) return SAME_ORIGIN_TRANSLATION_BASE
  return base.endsWith('/') ? base : `${base}/`
}

/** 当前翻译语料基址（末尾一定带 `/`）。每次读取，方便运行期覆盖立刻生效。 */
export function translationBaseUrl(): string {
  const runtime = (globalThis as unknown as RuntimeOverride).__SHUSHU_TRANSLATION_BASE__
  const env = import.meta.env?.VITE_TRANSLATION_BASE_URL as string | undefined
  return normalizeTranslationBase(runtime || env)
}

/** 测试用：清空已加载分片与清单缓存。 */
export function resetTranslationClient(): void {
  loaded.clear()
  entries.clear()
  loading = null
}

/** 数据与 domain 的归一化规则保持一致 */
function shardOf(key: string): string {
  const first = key[0] ?? ''
  return first >= 'a' && first <= 'z' ? first : 'other'
}

async function loadShard(name: string): Promise<void> {
  if (loaded.has(name)) return
  const response = await fetch(`${translationBaseUrl()}${name}.json`)
  if (!response.ok) throw new Error(`本地翻译语料分片加载失败（${response.status}）`)
  const rows = (await response.json()) as unknown
  if (!Array.isArray(rows)) throw new Error('本地翻译语料格式错误')
  for (const row of rows) {
    if (Array.isArray(row) && typeof row[0] === 'string' && typeof row[1] === 'string') {
      if (!entries.has(row[0])) entries.set(row[0], [row[1], String(row[2] ?? '')])
    }
  }
  loaded.add(name)
}

export interface TranslationAttribution {
  source: string
  license: string
  pairs: number
  /** UN Corpus 等来源要求的引用格式，取自数据清单 */
  citation?: string
  un_pairs?: number
}

/** 署名信息取自数据清单，不在代码里硬编码版权文案 */
export async function getTranslationAttribution(): Promise<TranslationAttribution | null> {
  try {
    const response = await fetch(`${translationBaseUrl()}manifest.json`)
    if (!response.ok) return null
    const data = (await response.json()) as TranslationAttribution
    return data && data.source && data.license ? data : null
  } catch {
    return null
  }
}

/** 首次使用前加载清单（只记录分片名，不预取全部数据） */
export async function ensureTranslationIndex(): Promise<string[]> {
  if (loading) return loading
  const pending = (async (): Promise<string[]> => {
    const response = await fetch(`${translationBaseUrl()}manifest.json`)
    if (!response.ok) throw new Error(`本地翻译语料清单加载失败（${response.status}）`)
    const manifest = (await response.json()) as { shards?: string[] }
    return manifest.shards ?? []
  })()
  loading = pending
  try {
    return await pending
  } catch (err) {
    if (loading === pending) loading = null
    throw err
  }
}

export interface LocalTranslationHit {
  /** 真实语料译文；未命中的句子以 [未收录] 标注，不臆造 */
  text: string
  /** 命中句的逐句署名（多来源时一并保留） */
  attribution: string
  hits: number
  total: number
  missing: string[]
}

function attributionFor(keys: string[]): string {
  const seen: string[] = []
  for (const key of keys) {
    const attr = entries.get(key)?.[1] ?? ''
    if (attr && !seen.includes(attr)) seen.push(attr)
  }
  return seen.join('；')
}

/** 精确查找；整段未命中时逐句查，一句都没命中返回 null */
export async function lookupLocal(text: string): Promise<LocalTranslationHit | null> {
  await ensureTranslationIndex()
  const wholeKey = normalizeTranslationKey(text)
  const sentenceKeys = splitForLookup(text).map(normalizeTranslationKey)
  const keys = [wholeKey, ...sentenceKeys]
  const shards = [...new Set(keys.filter(Boolean).map(shardOf))]
  await Promise.all(shards.map((name) => loadShard(name).catch(() => undefined)))

  const dict = new Map<string, string>()
  for (const key of keys) {
    if (!key) continue
    const row = entries.get(key)
    if (row) dict.set(key, row[0])
  }
  const result = lookupLocalTranslation(text, dict)
  if (!result) return null

  const attrKeys = wholeKey && entries.has(wholeKey) ? [wholeKey] : sentenceKeys.filter(Boolean)
  return {
    ...result,
    attribution: attributionFor(attrKeys),
  }
}
