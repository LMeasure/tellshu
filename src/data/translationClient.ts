/**
 * 本地翻译语料客户端（唯一 fetch 翻译数据的地方）。
 *
 * - 数据外置在 `/data/translation/v1/`，按英文首字母分 25 片，按需加载并缓存；
 * - 只做精确查找，查不到返回 null，界面显示「未收录」，不编造译文；
 * - 每条真实译文附 CC BY 逐句署名（数据第三列）。
 *
 * 基址（2026-12-09 修）：原先硬编码同源 `/data/translation/v1/`，而生产环境（Vercel）
 * 只部署 `dist/`，不含 `data/`，导致线上整包 404。现与词库一致支持外置：
 *   1. 运行期覆盖 `__SHUSHU_TRANSLATION_BASE__`（写在 index.html inline script）
 *   2. 构建期 `VITE_TRANSLATION_BASE_URL`
 *   3. 同源回退 `/data/translation/v1/`（开发中间件 / 自托管）
 * 路径形状保持 `/data/translation/v\d+/`，以便继续命中 PWA 的 CacheFirst 规则。
 */
import {
  lookupLocalTranslation,
  normalizeTranslationKey,
  splitForLookup,
} from '@/domain/localTranslation'

type RuntimeOverride = { __SHUSHU_TRANSLATION_BASE__?: string }

const APP_BASE = (import.meta.env?.BASE_URL as string | undefined) || '/'
const SAME_ORIGIN_BASE = `${APP_BASE}data/translation/v1/`

function normalizeBase(raw: string): string {
  const base = raw.trim()
  if (!base) return SAME_ORIGIN_BASE
  return base.endsWith('/') ? base : `${base}/`
}

let cachedBase: string | null = null

/** 当前译文语料基址（惰性解析并缓存，末尾一定带 `/`）。 */
export function translationBaseUrl(): string {
  if (cachedBase === null) {
    const runtime = (globalThis as unknown as RuntimeOverride).__SHUSHU_TRANSLATION_BASE__
    const env = import.meta.env?.VITE_TRANSLATION_BASE_URL as string | undefined
    cachedBase = normalizeBase(runtime || env || '')
  }
  return cachedBase
}

/** 测试用：重置基址缓存 */
export function resetTranslationBaseUrl(): void {
  cachedBase = null
}

type Row = [string, string, string?]
const loaded = new Set<string>()
const entries = new Map<string, Row>()
let loading: Promise<string[]> | null = null

/** 数据与 domain 的归一化规则保持一致 */
function shardOf(key: string): string {
  const first = key[0] ?? ''
  return first >= 'a' && first <= 'z' ? first : 'other'
}

async function loadShard(name: string): Promise<void> {
  if (loaded.has(name)) return
  const response = await fetch(`${translationBaseUrl()}${name}.json`)
  if (!response.ok) throw new Error(`本地翻译语料分片加载失败（${response.status}）`)
  const rows = (await response.json()) as Row[]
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
  loading = (async (): Promise<string[]> => {
    const response = await fetch(`${translationBaseUrl()}manifest.json`)
    if (!response.ok) throw new Error(`本地翻译语料清单加载失败（${response.status}）`)
    const manifest = (await response.json()) as { shards?: string[] }
    return manifest.shards ?? []
  })()
  return loading
}

export interface LocalTranslationHit {
  /** 真实语料译文；未命中的句子以 [未收录] 标注，不臆造 */
  text: string
  /** CC BY 逐句署名 */
  attribution: string
  hits: number
  total: number
  missing: string[]
}

/** 精确查找；整段未命中时逐句查，一句都没命中返回 null */
export async function lookupLocal(text: string): Promise<LocalTranslationHit | null> {
  await ensureTranslationIndex()
  const keys = [normalizeTranslationKey(text), ...splitForLookup(text).map(normalizeTranslationKey)]
  const shards = [...new Set(keys.filter(Boolean).map(shardOf))]
  await Promise.all(shards.map((name) => loadShard(name).catch(() => undefined)))

  const dict = new Map<string, string>()
  for (const [key, row] of entries) dict.set(key, row[0])
  const result = lookupLocalTranslation(text, dict)
  if (!result) return null

  const firstHit = keys.find((key) => key && entries.has(key))
  return {
    ...result,
    attribution: firstHit ? (entries.get(firstHit)?.[1] ?? '') : '',
  }
}
