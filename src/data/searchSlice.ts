/**
 * 搜索索引的两位前缀切片。
 * ------------------------------------------------------------------
 * 整份 search-index.json 约 4.1MB（gzip 后仍约 738KB）。英文词首查询只需要
 * 查询词规范化后前两位所在的那一片（`search-slices/<键>.json`，
 * 由 scripts/build_search_slices.py 从现有索引原样切开，不新增释义）。
 *
 * 分片键必须与生成脚本一致：NFKD、小写、只留 a–z、取前 2 位，不足补 `_`。
 *   book → bo，a → a_，be → be，father-in-law → fa，blasé → bl
 *
 * `search-slices/index.json` 声明方案和已有的键，不含词条。
 * 清单 404 / HTML（切片还没上传）时，调用方退回整份 search-index.json。
 * 清单就绪而这个前缀不在 keys 里，就是没有以这些字母开头的词，不是「切片未发布」。
 * 中文释义、跨前缀的包含匹配仍读整份索引（由 repository 在词首结果之后补）。
 */

import type { SearchIndexWord } from '../lib/search'
import { fetchJson } from './dataClient'

export const SEARCH_SLICE_PREFIX_LEN = 2

export const SEARCH_SLICE_MANIFEST = 'search-slices/index.json'

const KEY_RE = /^[a-z_]{2}$/

export interface SearchSliceManifest {
  kind?: string
  prefix_len?: number
  total?: number
  shards?: number
  keys?: unknown
  source?: string
  license?: string
  generated_at?: string
}

/** 与 scripts/build_search_slices.py 的 search_slice_key 相同。 */
export function searchSliceKey(word: string): string {
  return (latinLetters(word) + '__').slice(0, SEARCH_SLICE_PREFIX_LEN)
}

/** 查询里的 a–z（NFKD、小写）。没有拉丁字母时返回空串，调用方改走全量索引。 */
export function latinLetters(query: string): string {
  const norm = query.trim().toLowerCase().normalize('NFKD')
  let letters = ''
  for (const ch of norm) {
    if (ch >= 'a' && ch <= 'z') letters += ch
  }
  return letters
}

export function searchSliceRel(key: string): string {
  return `search-slices/${key}.json`
}

/**
 * 这个拉丁字母串要读哪些切片。
 * 1 个字母展开成清单里所有以它开头的键；2 个及以上只取前两位那一个键。
 * 键不在清单里就返回空数组（该前缀没有词），不发 404。
 */
export function sliceRelsForLetters(letters: string, keys: readonly string[]): string[] {
  if (!letters) return []
  if (letters.length >= 2) {
    const key = (letters + '__').slice(0, SEARCH_SLICE_PREFIX_LEN)
    return keys.includes(key) ? [searchSliceRel(key)] : []
  }
  const letter = letters[0] ?? ''
  return keys.filter((key) => key.startsWith(letter)).map((key) => searchSliceRel(key))
}

export type PrefixSliceLoad =
  | { state: 'prefix'; words: SearchIndexWord[] }
  | { state: 'use-full' }

type ManifestState = 'ready' | 'missing' | 'unavailable'

let manifestState: 'ready' | 'missing' | null = null
let manifestInflight: Promise<ManifestState> | null = null
let manifestKeys: string[] = []

export function resetSearchSliceCache(): void {
  manifestState = null
  manifestInflight = null
  manifestKeys = []
}

function acceptManifest(data: SearchSliceManifest | null): 'ready' | 'missing' {
  if (!data || data.kind !== 'search-prefix-slices' || data.prefix_len !== SEARCH_SLICE_PREFIX_LEN) {
    return 'missing'
  }
  if (!Array.isArray(data.keys)) return 'missing'
  const keys: string[] = []
  for (const key of data.keys) {
    if (typeof key === 'string' && KEY_RE.test(key)) keys.push(key)
  }
  manifestKeys = keys
  return 'ready'
}

/** 读切片清单。404 / HTML 在本会话内记住。网络失败不钉死。 */
export function loadSearchSliceManifest(): Promise<ManifestState> {
  if (manifestState) return Promise.resolve(manifestState)
  if (manifestInflight) return manifestInflight
  const pending = fetchJson<SearchSliceManifest>(SEARCH_SLICE_MANIFEST).then((result) => {
    if (manifestInflight === pending) manifestInflight = null
    if (result.ok) {
      const state = acceptManifest(result.data)
      manifestState = state
      return state
    }
    if (result.reason === 'html' || (result.reason === 'http' && (result.status === 404 || result.status === 403))) {
      manifestState = 'missing'
      return 'missing'
    }
    return 'unavailable'
  })
  manifestInflight = pending
  return pending
}

/** 清单已就绪且查询含拉丁字母时，词首结果来自切片，全量索引可以稍后补包含 / 中文。 */
export function prefixSliceSearchReady(query: string): boolean {
  return manifestState === 'ready' && latinLetters(query).length > 0
}

function asSearchWords(data: unknown): SearchIndexWord[] | null {
  if (!data || typeof data !== 'object') return null
  const words = (data as { words?: unknown }).words
  if (!Array.isArray(words)) return null
  const out: SearchIndexWord[] = []
  for (const row of words) {
    if (row && typeof row === 'object' && typeof (row as SearchIndexWord).word === 'string') {
      out.push(row as SearchIndexWord)
    }
  }
  return out
}

async function readSliceFiles(rels: readonly string[]): Promise<{ ok: true; words: SearchIndexWord[] } | { ok: false }> {
  if (rels.length === 0) return { ok: true, words: [] }
  const results = await Promise.all(rels.map((rel) => fetchJson<unknown>(rel)))
  const words: SearchIndexWord[] = []
  for (const result of results) {
    if (!result.ok) return { ok: false }
    const rows = asSearchWords(result.data)
    if (!rows) return { ok: false }
    words.push(...rows)
  }
  return { ok: true, words }
}

async function readPlannedSlices(letters: string): Promise<PrefixSliceLoad> {
  const rels = sliceRelsForLetters(letters, manifestKeys)
  if (rels.length === 0) return { state: 'prefix', words: [] }
  const sliced = await readSliceFiles(rels)
  if (!sliced.ok) return { state: 'use-full' }
  return { state: 'prefix', words: sliced.words }
}

function sameRels(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/**
 * 为这次查询加载前缀切片。
 * 两位及以上的拉丁查询会和清单并行请求那一片，避免多一个来回。
 * 清单未发布或这一片读失败时返回 use-full，调用方再拉整份索引。
 */
export async function loadPrefixSlices(query: string): Promise<PrefixSliceLoad> {
  const letters = latinLetters(query)
  if (!letters) return { state: 'use-full' }
  if (manifestState === 'missing') return { state: 'use-full' }
  if (manifestState === 'ready') return readPlannedSlices(letters)

  const predicted =
    letters.length >= 2 ? [searchSliceRel((letters + '__').slice(0, SEARCH_SLICE_PREFIX_LEN))] : []
  const predictedTask = predicted.length > 0 ? readSliceFiles(predicted) : null
  const state = await loadSearchSliceManifest()
  if (state !== 'ready') return { state: 'use-full' }

  const rels = sliceRelsForLetters(letters, manifestKeys)
  if (predictedTask && sameRels(predicted, rels)) {
    const sliced = await predictedTask
    if (!sliced.ok) return { state: 'use-full' }
    return { state: 'prefix', words: sliced.words }
  }
  if (rels.length === 0) return { state: 'prefix', words: [] }
  return readPlannedSlices(letters)
}
