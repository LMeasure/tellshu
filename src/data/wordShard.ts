/**
 * 单词微词分片（详情 / 阅读器查词）
 * ------------------------------------------------------------------
 * 整本词书是 5–10MB。打开一个词只应下载该词所在的前缀分片
 * （`words/<三位>.json`，由 scripts/build_word_shards.py 从现有词本切出）。
 *
 * 分片键必须与生成脚本一致：NFKD、小写、只留 a–z、取前 3 位，不足补 `_`。
 *   book → boo，a → a__，be → be_，father-in-law → fat，blasé → bla
 *
 * `words/index.json` 只声明分片方案（kind / prefix_len），不含词条。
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

let manifestState: 'ready' | 'missing' | null = null
let manifestInflight: Promise<WordShardManifestState> | null = null

export function resetWordShardCache(): void {
  manifestState = null
  manifestInflight = null
}

function manifestFrom(data: WordShardManifest | null): 'ready' | 'missing' {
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
    if (manifestInflight === pending) manifestInflight = null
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

/**
 * 读这个词的微词分片。
 * 清单与分片并行发出：清单未就绪时丢掉分片结果，让调用方走旧路径；
 * 清单就绪后只信分片，不再为「未收录」去拉整本。
 */
export async function readWordShard(word: string): Promise<WordShardRead> {
  const q = word.trim().toLowerCase()
  if (!q) return { state: 'absent' }
  if (manifestState === 'missing') return { state: 'unavailable' }

  const rel = wordShardRel(q)
  if (manifestState === 'ready') {
    const shard = await fetchJson<unknown>(rel, { timeoutMs: 8_000 })
    if (!shard.ok) {
      if (shard.reason === 'http' && (shard.status === 404 || shard.status === 403)) return { state: 'absent' }
      return { state: 'unavailable' }
    }
    const hit = pickWord(shard.data, q)
    return hit ? { state: 'hit', word: hit } : { state: 'absent' }
  }

  const [manifest, shard] = await Promise.all([
    loadWordShardManifest(),
    fetchJson<unknown>(rel, { timeoutMs: 8_000 }),
  ])
  if (manifest !== 'ready') return { state: 'unavailable' }
  if (!shard.ok) {
    if (shard.reason === 'http' && (shard.status === 404 || shard.status === 403)) return { state: 'absent' }
    return { state: 'unavailable' }
  }
  const hit = pickWord(shard.data, q)
  return hit ? { state: 'hit', word: hit } : { state: 'absent' }
}
