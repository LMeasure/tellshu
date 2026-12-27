/**
 * 单词微词分片（详情 / 阅读器查词）
 * ------------------------------------------------------------------
 * 先读 words/index.json 确认格式。foundation-v1 使用 UTF-8 FNV-1a
 * 高 12 位定位到 4096 个分片，分片内部再按完整拼写查找。
 * 旧版 word-shards 保留 NFKD、三字母前缀规则。
 * 清单 404 / HTML（还没上传到 R2，或 Pages 把路径回落成首页）时，
 * 调用方可以回退到旧的「按词本」路径；清单就绪而该词不在分片里，就是未收录。
 */

import type { ContentWord } from './types'
import { fetchJson } from './dataClient'

export const WORD_SHARD_PREFIX_LEN = 3

export const WORD_SHARD_MANIFEST = 'words/index.json'

export interface WordShardManifest {
  kind?: string
  prefix_len?: number
  total?: number
  shards?: number
  source?: string
  license?: string
  generated_at?: string
}

export function wordShardKey(word: string): string {
  const norm = word.trim().toLowerCase().normalize('NFKD')
  let letters = ''
  for (const ch of norm) {
    if (ch >= 'a' && ch <= 'z') letters += ch
  }
  return (letters + '___').slice(0, WORD_SHARD_PREFIX_LEN)
}

export function wordShardRel(word: string): string {
  return `words/${wordShardKey(word)}.json`
}

export type WordShardRead =
  | { state: 'hit'; word: ContentWord }
  | { state: 'absent' }
  | { state: 'unavailable' }

/** 'ready' 分片已发布；'missing' 部署里没有这套分片；'unavailable' 这次没读到（不断言未收录）。 */
export type WordShardManifestState = 'ready' | 'missing' | 'unavailable'

let foundation = false

export function foundationKey(word: string) {
  const normalized = word.trim().toLowerCase().replace(/’/g, "'")
  let hash = 2166136261
  for (const byte of new TextEncoder().encode(normalized)) {
    hash = Math.imul(hash ^ byte, 16777619)
  }
  return (hash >>> 20).toString(16).padStart(3, '0')
}

let manifestState: 'ready' | 'missing' | null = null
let manifestInflight: Promise<WordShardManifestState> | null = null

export function resetWordShardCache(): void {
  foundation = false
  manifestState = null
  manifestInflight = null
}

function manifestFrom(data: WordShardManifest | null): 'ready' | 'missing' {
  foundation = data?.kind === 'foundation-v1' && data.shards === 4096
  if (foundation) return 'ready'
  if (data && data.kind === 'word-shards' && data.prefix_len === WORD_SHARD_PREFIX_LEN) {
    return 'ready'
  }
  return 'missing'
}

/** 读分片清单。404 / HTML 在本会话内记住，避免每个词都多一次必失败的请求。网络失败不钉死。 */
export function loadWordShardManifest(): Promise<WordShardManifestState> {
  if (manifestState) return Promise.resolve(manifestState)
  if (manifestInflight) return manifestInflight
  const pending = fetchJson<WordShardManifest>(WORD_SHARD_MANIFEST).then((result) => {
    if (manifestInflight !== pending) return 'unavailable'
    manifestInflight = null
    if (result.ok) {
      const state = manifestFrom(result.data)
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

function pickWord(rows: unknown, query: string): ContentWord | null {
  if (!Array.isArray(rows)) return null
  const q = query.trim().toLowerCase()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const word = (row as ContentWord).word
    if (typeof word === 'string' && word.toLowerCase() === q) return row as ContentWord
  }
  return null
}

/** 清单决定使用百万词库还是兼容旧版三字母分片。 */
export async function readWordShard(word: string): Promise<WordShardRead> {
  const q = word.trim().toLowerCase()
  if (!q) return { state: 'absent' }
  if (await loadWordShardManifest() !== 'ready') return { state: 'unavailable' }
  if (foundation) {
    const key = q.replace(/’/g, "'")
    const shard = await fetchJson<Record<string, ContentWord>>(
      'foundation/' + foundationKey(key) + '.json', { timeoutMs: 8000 },
    )
    if (!shard.ok || !shard.data || typeof shard.data !== 'object' || Array.isArray(shard.data)) {
      return { state: 'unavailable' }
    }
    const row = Object.prototype.hasOwnProperty.call(shard.data, key) && shard.data[key]
    if (!row) return { state: 'absent' }
    return typeof row.word === 'string' && row.word.toLowerCase().replace(/’/g, "'") === key
      ? { state: 'hit', word: row } : { state: 'unavailable' }
  }
  const shard = await fetchJson<unknown>(wordShardRel(q), { timeoutMs: 8000 })
  if (!shard.ok) {
    if (shard.reason === 'http' && (shard.status === 404 || shard.status === 403)) return { state: 'absent' }
    return { state: 'unavailable' }
  }
  const hit = pickWord(shard.data, q)
  return hit ? { state: 'hit', word: hit } : { state: 'absent' }
}
