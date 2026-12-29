/**
 * 搜索页结果拼装（纯函数）
 * ------------------------------------------------------------------
 * 本地 OpenEtymology 索引与 /api/search 并行。本地命中一到就先画，
 * 不等待已经不存在的词典 API。API 成功后只并入词典扫描库命中；
 * 本地已经画出的词条不被空的或更慢的服务端结果盖掉。
 */

export interface SearchSourceState<W, D> {
  localWords: W[] | null
  localDict: D[] | null
  serverWords: W[] | null
  serverDict: D[] | null
  serverFailed: boolean
}

export interface DictMergeFields {
  word: string
  definitionZh: string
}

export function mergeDictCards<D extends DictMergeFields>(
  server: readonly D[],
  local: readonly D[],
): D[] {
  const out: D[] = []
  const seen = new Set<string>()
  for (const hit of [...server, ...local]) {
    const key = `${hit.word.trim().toLowerCase()}\0${hit.definitionZh}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(hit)
  }
  return out
}

export function paintSearchSources<W, D extends DictMergeFields>(
  s: SearchSourceState<W, D>,
): { words: W[] | null; dict: D[] | null; offline: boolean } {
  const localHit = s.localWords !== null && s.localWords.length > 0
  const serverHit = s.serverWords !== null && s.serverWords.length > 0
  const serverSettled = s.serverFailed || s.serverWords !== null
  const localSettled = s.localWords !== null

  let words: W[] | null = null
  if (localHit && s.localWords) {
    // 本地词库命中优先展示，不等 API，也不被后到的服务端词表替换。
    words = s.localWords
  } else if (serverHit && s.serverWords) {
    words = s.serverWords
  } else if (localSettled && serverSettled) {
    words = s.localWords ?? s.serverWords ?? []
  }

  const dict = words === null ? null : mergeDictCards(s.serverDict ?? [], s.localDict ?? [])
  const offline = s.serverFailed && !serverHit
  return { words, dict, offline }
}
