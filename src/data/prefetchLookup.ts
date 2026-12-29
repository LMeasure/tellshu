/**
 * 预热查词用的小索引。
 * ------------------------------------------------------------------
 * 首屏渲染之后再拉，避免和外壳抢带宽；搜索层打开时则立刻拉切片清单。
 * 不预取 search-index.json（gzip 后仍约 738KB）。词详情和阅读器不需要那份
 * 全量索引；英文词首查询按 search-slices/<前两位>.json 现取，包含匹配和
 * 中文释义再按需拉全量。这里只预取清单和目录。
 */

import { prefetchData } from './dataClient'

const LOOKUP_INDEXES = ['search-slices/index.json', 'index.json', 'words/index.json', 'catalog.json'] as const

type IdleHost = {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
}

export function prefetchLookupData(opts?: { immediate?: boolean }): void {
  const run = () => {
    for (const rel of LOOKUP_INDEXES) prefetchData(rel)
  }
  if (opts?.immediate) {
    run()
    return
  }
  const ric = (globalThis as IdleHost).requestIdleCallback
  if (typeof ric === 'function') ric(run, { timeout: 500 })
  else globalThis.setTimeout(run, 0)
}
