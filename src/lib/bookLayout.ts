import Dexie, { type Table } from 'dexie'
import type { ReadingDoc } from '@/domain/learning'
import type { ReaderPrefs } from '@/store/useAppStore'
import flatlandTitle from '@/data/flatlandFrontispiece.json'
import { splitSentences } from './audioBus'
import { paginateSteps, type FitPage } from './fitPaging'

export const FONT_STACKS: Record<ReaderPrefs['fontFamily'], string> = {
  kai: '"Kaiti SC", KaiTi, STKaiti, "Noto Serif SC", serif',
  sans: 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
  serif: '"Songti SC", SimSun, "Noto Serif SC", Georgia, serif',
}

/** 窄屏按边距排版，宽屏再限制每行字数。测量和展示共用同一组尺寸。 */
const MARGIN_PX: Record<ReaderPrefs['margin'], number> = { sm: 16, md: 24, lg: 32 }
const COLUMN_EM: Record<ReaderPrefs['margin'], number> = { sm: 41, md: 36, lg: 31 }
/** 底部导航栏高度（h-14 = 56px）：分页预算预留，严防导航栏弹出时遮挡末行文字 */
export const NAV_RESERVE = 56
/** 首行缩进宽度（与 tailwind indent-8 = 2rem 一致） */
const INDENT_PX = 32

export function bookParagraphs(content: string) {
  return content.split(/\n+/).map(s => s.trim()).filter(Boolean)
}

export function stageTop(w: number, h: number) {
  return h < 540 ? 12 : w >= 700 ? 32 : 16
}

export function bookMetrics(prefs: ReaderPrefs, w: number, h: number) {
  const padX = MARGIN_PX[prefs.margin]
  const maxTextWidth = Math.min(800, COLUMN_EM[prefs.margin] * prefs.fontSize)
  const paperWidth = Math.max(776, maxTextWidth + padX * 2 + 96)
  const contentW = Math.min(maxTextWidth, Math.max(0, w - padX * 2))
  const pageH = Math.max(prefs.fontSize * prefs.lineHeight + 1, h - 2 * stageTop(w,h) - NAV_RESERVE - 1)
  return { padX, maxTextWidth, paperWidth, contentW, pageH, plateSize: Math.min(14,contentW/41,pageH/22) }
}

export function hasTitlePlate(doc: ReadingDoc | null | undefined, paragraphs: string[]) {
  return doc?.source_site === 'gutenberg' && doc.source_id === '201' &&
    paragraphs[2]?.replace(/\s+/g, ' ') === flatlandTitle.replace(/\s+/g, ' ')
}

type Row = { key: string; time: number; pages: FitPage[] }
let table: Table<Row, string> | undefined
function layouts() {
  if (!table) {
    const db = new Dexie('shushu-book-layout')
    db.version(1).stores({ pages: 'key,time' })
    table = db.table('pages')
  }
  return table
}

// 独立、可丢弃的缓存，只保存分页坐标和高度，不写入书籍正文或阅读进度。
async function save(key: string, pages: FitPage[]) {
  const store = layouts()
  await store.put({ key, time: Date.now(), pages })
  const old = await store.orderBy('time').reverse().offset(24).primaryKeys()
  if (old.length) await store.bulkDelete(old)
}

const hashes = new WeakMap<ReadingDoc, Promise<string>>()
function fingerprint(doc: ReadingDoc) {
  let result = hashes.get(doc)
  if (!result) {
    const source = JSON.stringify([doc.owner, doc.id, doc.content])
    result = crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
      .then(bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join(''))
    hashes.set(doc, result)
  }
  return result
}

type Job = { active: Set<AbortSignal>; shelf: boolean; result: Promise<FitPage[]> }
const jobs = new Map<string, Job>()
const recent = new Map<string, FitPage[]>()
type Metrics = ReturnType<typeof bookMetrics>

function measure(paragraphs: string[], prefs: ReaderPrefs, metrics: Metrics, plate: boolean, job: Job) {
  const { contentW, pageH, plateSize } = metrics
  const probe = document.createElement('div')
  probe.className = 'measure-probe'
  Object.assign(probe.style, { position:'fixed', width:contentW+'px', fontSize:prefs.fontSize+'px',
    lineHeight:String(prefs.lineHeight), fontFamily:FONT_STACKS[prefs.fontFamily], contain:'layout style paint' })
  document.body.append(probe)
  let last = { para:-1, start:0, end:0, height:0 }
  const steps = paginateSteps(paragraphs, (para,start,end) => {
    if (plate && para === 2) return plateSize * 22
    if (para === last.para && start === last.start && end === last.end) return last.height
    probe.style.textIndent = prefs.indent && start === 0 ? INDENT_PX + 'px' : '0'
    const raw = paragraphs[para].slice(start,end)
    probe.textContent = splitSentences(raw, {crossLanguage:true}).join(' ') + ' '
    const height = probe.getBoundingClientRect().height
    last = { para, start, end, height }
    return height
  }, pageH)
  return new Promise<FitPage[]>((resolve,reject) => {
    function batch() {
      try {
        const foreground = [...job.active].some(s => !s.aborted)
        if (!foreground && !job.shelf) return resolve([])
        const until = performance.now() + (foreground ? 6 : 3)
        let next = steps.next()
        while (!next.done && performance.now() < until) next = steps.next()
        if (next.done) return resolve(next.value)
        if (!foreground && window.requestIdleCallback) window.requestIdleCallback(batch, {timeout:120})
        else window.setTimeout(batch, foreground ? 0 : 12)
      } catch (e) { reject(e) }
    }
    batch()
  }).finally(() => probe.remove())
}

export async function layoutBook(doc: ReadingDoc, paragraphs: string[], prefs: ReaderPrefs,
  metrics: Metrics, signal?: AbortSignal): Promise<FitPage[]> {
  const plate = hasTitlePlate(doc, paragraphs)
  const persistent = doc.type === 'book' && doc.on_shelf
  let key = ''
  if (persistent && globalThis.crypto?.subtle) {
    const hash = await fingerprint(doc)
    key = JSON.stringify([1, hash, metrics.contentW, metrics.pageH, prefs.fontSize, prefs.lineHeight,
      prefs.fontFamily, prefs.indent, plate, window.devicePixelRatio, navigator.userAgent])
  }
  if (signal?.aborted) return []
  const cached = recent.get(key)
  if (cached) return cached
  const pending = jobs.get(key)
  if (pending) {
    if (signal) pending.active.add(signal)
    else pending.shelf = true
    return pending.result
  }
  const job: Job = { active: new Set(signal ? [signal] : []), shelf: !signal, result: Promise.resolve([]) }
  job.result = (async () => {
    if (key) {
      const row = await layouts().get(key).catch(() => undefined)
      if (row?.pages?.length) return row.pages
    }
    const pages = await measure(paragraphs, prefs, metrics, plate, job)
    if (key && pages.length) void save(key, pages).catch(() => {})
    return pages
  })()
  if (key) jobs.set(key,job)
  try {
    const pages = await job.result
    if (key && pages.length) {
      recent.set(key,pages)
      if (recent.size > 5) recent.delete(recent.keys().next().value!)
    }
    return pages
  } finally { if (key) jobs.delete(key) }
}

// 用现有书页样式获取视口、安全区和标题栏尺寸。打开时仍以实际正文区域为准。
function shelfMetrics(doc: ReadingDoc, prefs: ReaderPrefs) {
  const root = document.createElement('div')
  root.className = 'reader-surface book-reading flex h-[100dvh] flex-col'
  root.inert = true
  root.setAttribute('aria-hidden','true')
  root.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none;contain:strict;background:none'
  const add = (parent: HTMLElement, tag: string, cls: string) => {
    const node = document.createElement(tag)
    node.className = cls
    parent.append(node)
    return node
  }
  const paper = add(root,'div','reader-paper')
  paper.style.maxWidth = bookMetrics(prefs,0,0).paperWidth+'px'
  const head = add(paper,'header','safe-top shrink-0 border-b px-3 py-2')
  const toolbar = add(head,'div','reader-toolbar mx-auto flex max-w-3xl items-center')
  const title = add(toolbar,'a','reader-identity')
  add(title,'span','reader-book-name').textContent = '书'
  if (doc.chapters?.length) add(title,'span','reader-book-chapter').textContent = '卷首'
  const stage = add(paper,'div','min-h-0 flex-1')
  document.body.append(root)
  try { return bookMetrics(prefs, stage.clientWidth, stage.clientHeight) }
  finally { root.remove() }
}

let queue = Promise.resolve()
export function prepareShelfBook(doc: ReadingDoc, prefs: ReaderPrefs) {
  if (doc.type !== 'book' || !doc.on_shelf || !doc.content.trim()) return
  queue = queue.then(async () => {
    await document.fonts?.ready
    const metrics = shelfMetrics(doc,prefs)
    if (!metrics.contentW) return
    await layoutBook(doc,bookParagraphs(doc.content),prefs,metrics)
  }).catch(() => { /* 缓存并非入架条件，阅读器会按实际尺寸重新测量。 */ })
}
