/**
 * 全局搜索浮层的相似度打分（纯逻辑，可在 Node 下单测）
 * ------------------------------------------------------------------
 * 背景：`lib/search.ts` 的 rankSearchMatches 只有三档（词首先缀 > 词内包含 >
 * 中文释义包含），档内按索引文件顺序排 —— 「谁更接近」完全没保证，也没有
 * 精确匹置顶、拼写容错、词形还原。本模块补上连续打分，供搜索浮层
 * （components/search/GlobalSearchDock.tsx）使用；/search 页仍走旧档位，
 * 是否迁移另议（不混用两套语义）。
 *
 * 分档（分数越高越匹配，同分按词长升序 + 字母序）：
 *   1000  精确相等
 *    900  词首先缀（+ 查询占词长比例 ×80，短词更近："in" > "indoor"）
 *    700  词内包含（+ 比例 ×60）
 *    500  拼写容错（编辑距离 ≤2，查询 ≥4 字母；500 - 距离×80 + 比例×40）
 *    450  词形还原命中（"running" → "run"；450 - 50 前缀变体）
 *    300  中文释义包含（仅查询含中文时；纯 ASCII 查询不走这档 ——
 *         否则 "adv" 会命中所有释义里带 "adv." 缩写词的词，纯噪音）
 *
 * 排序方向：本模块返回「最匹配在前」（desc）；UI 层反转为「最匹配在最底、
 * 紧挨输入框」，职责分离。
 */

import { lemmaCandidates } from '../domain/dict/lemma'
import type { SearchIndexWord } from './search'

/** 匹配档位分（导出供测试与 UI 展示「匹配原因」用） */
export const SCORE = {
  exact: 1000,
  prefix: 900,
  contains: 700,
  fuzzy: 500,
  lemma: 450,
  zh: 300,
} as const

/** 拼写容错：最大编辑距离 */
export const FUZZY_MAX_DIST = 2
/** 拼写容错：查询至少这么长才值得做（短查询歧义大） */
export const FUZZY_MIN_QLEN = 4
/** 词形还原档：查询至少这么长 */
export const LEMMA_MIN_QLEN = 3
/** 中文释义档：只在查询含 CJK 字符时启用（见文件头说明） */
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/

/** 一次查询的预计算上下文：小写查询 + 词形还原候选（每个查询只算一次） */
export interface QueryContext {
  q: string
  /** 词形还原候选（已小写、去重、不含原词） */
  lemmas: string[]
  distance?: (word: string) => number
}

export function buildQueryContext(query: string): QueryContext {
  const q = query.trim().toLowerCase()
  if (!q) return { q: '', lemmas: [] }
  const lemmas =
    q.length >= LEMMA_MIN_QLEN
      ? [...new Set(lemmaCandidates(q).map((c) => c.toLowerCase()).filter((c) => c && c !== q))]
      : []
  return { q, lemmas }
}

/**
 * 编辑距离（双行 DP + 行内早退）。
 * 任一行最小值 > max 时直接返回 max + 1（调用方只关心 ≤ max 的判定）。
 */
export function levenshtein(a: string, b: string, max = FUZZY_MAX_DIST): number {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const curr = new Array<number>(b.length + 1)
    curr[0] = i
    let rowMin = curr[0]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
      if (curr[j] < rowMin) rowMin = curr[j]
    }
    if (rowMin > max) return max + 1
    prev = curr
  }
  return prev[b.length]
}

/** 单个词对查询的匹配分；0 = 不匹配 */
export function scoreMatch(ctx: QueryContext, word: SearchIndexWord): number {
  const q = ctx.q
  if (!q) return 0
  const lw = word.word.toLowerCase()
  if (!lw) return 0

  // ① 精确
  if (lw === q) return SCORE.exact

  // ② 词首先缀（查询占比越高越近，短词更近）
  if (lw.startsWith(q)) return SCORE.prefix + Math.round((q.length / lw.length) * 80)

  // ③ 词内包含
  if (lw.includes(q)) return SCORE.contains + Math.round((q.length / lw.length) * 60)

  // ④ 词形还原（"running" → "run" / "leaves" → "leaf"）
  if (ctx.lemmas.length > 0) {
    let best = 0
    for (const lc of ctx.lemmas) {
      if (lc === lw) best = Math.max(best, SCORE.lemma)
      else if (lw.startsWith(lc)) best = Math.max(best, SCORE.lemma - 50)
    }
    if (best > 0) return best
  }

  // ⑤ 拼写容错（仅 ≥4 字母查询；长度差 > 2 直接跳过 —— 距离上限的必然结论）
  if (q.length >= FUZZY_MIN_QLEN && Math.abs(lw.length - q.length) <= FUZZY_MAX_DIST) {
    const d = ctx.distance ? ctx.distance(lw) : levenshtein(lw, q, FUZZY_MAX_DIST)
    if (d <= FUZZY_MAX_DIST) {
      const ratio = Math.round((Math.min(lw.length, q.length) / Math.max(lw.length, q.length)) * 40)
      return SCORE.fuzzy - d * 80 + ratio
    }
  }

  // ⑥ 中文释义包含（仅查询含中文；纯 ASCII 查询会命中 "adv." 之类缩写，不收）
  if (CJK_RE.test(q) && word.zh && word.zh.includes(q)) {
    return SCORE.zh + Math.round((q.length / word.zh.length) * 20)
  }
  return 0
}

/**
 * 全量打分排序（desc：最匹配在前）。
 * 单次线性扫描 22,791 词 + 仅对通过预过滤的词算编辑距离，实测个位数毫秒。
 */
export function rankByScore(
  words: SearchIndexWord[],
  query: string,
  limit: number,
): SearchIndexWord[] {
  return rankWithContext(words, buildQueryContext(query), limit)
}

function rankWithContext(words: SearchIndexWord[], ctx: QueryContext, limit: number) {
  if (!ctx.q) return []
  const scored: Array<{ w: SearchIndexWord; s: number }> = []
  for (const w of words) {
    const s = scoreMatch(ctx, w)
    if (s > 0) scored.push({ w, s })
  }
  scored.sort(
    (a, b) =>
      b.s - a.s ||
      a.w.word.length - b.w.word.length ||
      a.w.word.localeCompare(b.w.word),
  )
  return scored.slice(0, limit).map((x) => x.w)
}

/** 同一次打分共用一行编辑距离，避免为每个候选词的每个字符分配数组。 */
function rankFullIndex(words: SearchIndexWord[], q: string, limit: number) {
  const ctx = buildQueryContext(q)
  if (q.length >= FUZZY_MIN_QLEN) {
    const row = new Int32Array(q.length + 1)
    ctx.distance = (word) => {
      for (let j = 0; j <= q.length; j++) row[j] = j
      for (let i = 1; i <= word.length; i++) {
        let diagonal = row[0]
        let best = i
        row[0] = i
        for (let j = 1; j <= q.length; j++) {
          const above = row[j]
          const cost = word.charCodeAt(i - 1) === q.charCodeAt(j - 1) ? 0 : 1
          row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + cost)
          diagonal = above
          best = Math.min(best, row[j])
        }
        if (best > FUZZY_MAX_DIST) return FUZZY_MAX_DIST + 1
      }
      return row[q.length]
    }
  }
  return rankWithContext(words, ctx, limit)
}

/** 绑定单份只读索引。前缀分高于其余匹配，前缀内部按词长和字母序即可。 */
export function createSearchRanker(words: SearchIndexWord[]) {
  const buckets: SearchIndexWord[][] = []
  const recent = new Map<string, SearchIndexWord[]>()

  function prefixTop(q: string, limit: number) {
    if (!/^[a-z]+$/.test(q)) return null
    if (!buckets.length) {
      for (const row of words) {
        const initial = row.word[0]?.toLowerCase()
        if (!initial) continue
        const key = initial.charCodeAt(0) - 97
        if (key >= 0 && key < 26) (buckets[key] ??= []).push(row)
      }
    }
    const bucket = buckets[q.charCodeAt(0) - 97]
    if (!bucket || bucket.length < limit) return null
    const hits = bucket.filter(row => row.word.toLowerCase().startsWith(q))
    if (hits.length < limit) return null
    hits.sort((a, b) => a.word.length - b.word.length || a.word.localeCompare(b.word))
    return hits.slice(0, limit)
  }

  return (query: string, limit: number): SearchIndexWord[] => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    if (!Number.isInteger(limit) || limit <= 0 || limit > 256 || q.length > 128) {
      return rankByScore(words, q, limit)
    }
    const key = limit + ':' + q
    const cached = recent.get(key)
    if (cached) return cached.slice()
    // 不足时完整打分，保留词形、拼写容错、中文及原始同分次序。
    const hits = prefixTop(q, limit) ?? rankFullIndex(words, q, limit)
    if (recent.size >= 32) recent.delete(recent.keys().next().value!)
    recent.set(key, hits)
    return hits.slice()
  }
}
