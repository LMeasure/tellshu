/**
 * 预热查词用的小索引。
 * ------------------------------------------------------------------
 * 首屏渲染之后再拉，避免和外壳抢带宽；搜索层打开时则立刻拉，
 * 让第一次输入撞上已经在飞或已经进 Cache API 的 search-index.json。
 * 只预取索引与分片清单，不预取整本词书。
 */

import { prefetchData } from './dataClient'

const LOOKUP_INDEXES = ['search-index.json', 'index.json', 'words/index.json', 'catalog.json'] as const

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
