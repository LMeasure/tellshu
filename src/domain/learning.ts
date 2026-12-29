/**
 * 学习领域逻辑（平台无关）
 * ------------------------------------------------------------------
 * 承载「记忆→运用→掌握」分层 SRS 与学习态，**完全离线可用**（见 08 §3.2、09 Phase 1）。
 * 只写业务规则；持久化一律通过 `services/storage` 的 `storage` 单例，
 * 本文件不出现任何 dexie / indexedDB 字样 —— 换存储不该动这里。
 *
 * 状态机（对齐 06-数据模型 §4 / 02-IA §5 / 03 §6）：
 *   new(生词本) ──连续对 5 次(同一题型)──▶ apply(闯关通过)
 *   apply ──────连续对 5 次─────────────▶ mastered(掌握层)
 *   答错 ──────srs_step 归零 + 进错题本──▶ 下次复习回流
 * SRS 间隔：10min / 1h / 1d / 3d / 7d / 14d / 30d（答对步进，答错回退首档）。
 */

import { gradeDiagnosis, type DiagnoseAnswer, type DiagnoseLevel } from '../lib/diagnostic'
import { storage } from '../services/storage'
import { uuid } from '@/lib/uuid'
import type { TranscriptSegment } from './transcript/types'
import type { PdfTextSource } from './pdf'
import { enqueueSync } from '../services/sync'
import {
  GUEST_OWNER,
  getCurrentOwner,
  normalizeOwner,
  ownerBoundaryEnabled,
  rowOwnedBy,
  rowsOwnedBy,
  scopeKey,
  scopeKeyOnce,
  unscopeKey,
} from './owner'
import type {
  DailyStat,
  DictationProgress,
  DiagnoseRow,
  LearnLayer,
  LayerCounts,
  MonthlyStat,
  QuizForm,
  ReadingAnnotation,
  ReadingBookmark,
  PdfOcrSpan,
  PdfTranslation,
  ReadingDoc,
  ReadingType,
  Recitation,
  ReviewLog,
  VocabEntry,
} from './types'

/* 实体类型在此转出，页面既有 import 路径不变 */
export type {
  DailyStat,
  DictationProgress,
  DiagnoseRow,
  LearnLayer,
  LayerCounts,
  MonthlyStat,
  QuizForm,
  ReadingAnnotation,
  ReadingBookmark,
  PdfOcrSpan,
  PdfTranslation,
  ReadingDoc,
  ReadingType,
  Recitation,
  ReviewLog,
  VocabEntry,
}
/** 定级逻辑为纯函数（可单测），放在 lib/diagnostic；此处再导出供页面使用。 */
export type { DiagnoseLevel, DiagnoseAnswer }
export { gradeDiagnosis }

/** 表句柄集中在此，避免每处都写 storage.table('x') */
const T = {
  vocab: storage.table('vocab'),
  reviewLog: storage.table('reviewLog'),
  readings: storage.table('readings'),
  readingTime: storage.table('readingTime'),
  diagnose: storage.table('diagnose'),
  recitations: storage.table('recitations'),
  annotations: storage.table('annotations'),
} as const

/**
 * 单条文档读。
 * · 账号态：只看得见自己 owner 的行（缺 owner 的存量行归游客）。
 * · 游客态：不做归属拦截（见 ownerBoundaryEnabled），但调用方覆盖写时必须保留原 owner。
 */
async function ownedReading(id: string, owner: string): Promise<ReadingDoc | undefined> {
  const doc = await T.readings.get(id)
  if (!doc) return undefined
  if (!ownerBoundaryEnabled(owner)) return doc
  return rowOwnedBy(doc, owner) ? doc : undefined
}

/** SRS 间隔（毫秒）：10min / 1h / 1d / 3d / 7d / 14d / 30d */
const SRS_INTERVALS = [
  10 * 60_000,
  60 * 60_000,
  24 * 3_600_000,
  3 * 24 * 3_600_000,
  7 * 24 * 3_600_000,
  14 * 24 * 3_600_000,
  30 * 24 * 3_600_000,
]
const PASS_THRESHOLD = 5

/** 生词本 word_id 口径：有 id 用 id，否则 book（无则 'x'）+ 小写词。
 *  导出供学习稿词汇卡等处做「已在生词本」幂等检查（口径必须一致）。 */
export function makeWordId(w: { id?: string; word: string; book?: string }): string {
  return w.id || `${w.book ?? 'x'}:${w.word.toLowerCase()}`
}

/** 加入生词本（layer=new，排程 10min 首复习）。已存在则幂等返回。 */
export async function addToVocab(w: {
  id?: string
  word: string
  book?: string
  ipa?: string
  definition_zh?: string
  pos?: string
}): Promise<VocabEntry> {
  const owner = await getCurrentOwner()
  // 复合键：游客保持原键（存量兼容），账号 owner::raw；scopeKeyOnce 防二次套前缀
  const word_id = scopeKeyOnce(owner, makeWordId(w))
  const existing = await T.vocab.get(word_id)
  if (existing) return existing
  const now = Date.now()
  const entry: VocabEntry = {
    word_id,
    word: w.word,
    book: w.book,
    ipa: w.ipa,
    definition_zh: w.definition_zh,
    pos: w.pos,
    layer: 'new',
    consecutive_correct: 0,
    srs_step: 0,
    in_wrong_pool: false,
    next_review: now + SRS_INTERVALS[0],
    added_at: now,
    updated_at: now,
    owner,
  }
  await T.vocab.put(entry)
  await enqueueSync('vocab', word_id, 'upsert', entry as unknown as Record<string, unknown>)
  return entry
}

/**
 * 批量加入生词本（一轮学完自动入库用）。
 * **绝不覆盖已有条目**：已经在生词本里的词保持原 layer / SRS 进度不动，
 * 否则会把快掌握的词打回生词层 —— 这是「走生词→已掌握逻辑」的前提。
 * 返回新入数与已存在数，供完成弹窗展示真实数字。
 */
export async function addManyToVocab(
  words: {
    id?: string
    word: string
    book?: string
    ipa?: string
    definition_zh?: string
    pos?: string
  }[],
): Promise<{ added: number; existed: number }> {
  const owner = await getCurrentOwner()
  const now = Date.now()
  const seen = new Set<string>()
  const candidates: VocabEntry[] = []
  for (const w of words) {
    const word_id = scopeKeyOnce(owner, makeWordId(w))
    if (seen.has(word_id)) continue
    seen.add(word_id)
    candidates.push({
      word_id,
      word: w.word,
      book: w.book,
      ipa: w.ipa,
      definition_zh: w.definition_zh,
      pos: w.pos,
      layer: 'new',
      consecutive_correct: 0,
      srs_step: 0,
      in_wrong_pool: false,
      next_review: now + SRS_INTERVALS[0],
      added_at: now,
      updated_at: now,
      owner,
    })
  }
  if (candidates.length === 0) return { added: 0, existed: 0 }
  const existing = await T.vocab.bulkGet(candidates.map((c) => c.word_id))
  const fresh = candidates.filter((_, i) => !existing[i])
  if (fresh.length > 0) {
    await T.vocab.bulkPut(fresh)
    for (const c of fresh) {
      await enqueueSync('vocab', c.word_id, 'upsert', c as unknown as Record<string, unknown>)
    }
  }
  return { added: fresh.length, existed: candidates.length - fresh.length }
}

export async function removeFromVocab(word_id: string): Promise<void> {
  const owner = await getCurrentOwner()
  const key = scopeKeyOnce(owner, word_id)
  await T.vocab.delete(key)
  const now = Date.now()
  await enqueueSync('vocab', key, 'delete', {
    word_id: key,
    owner,
    updated_at: now,
    deleted_at: now,
  })
}

export async function isInVocab(word_id: string): Promise<boolean> {
  const owner = await getCurrentOwner()
  return (await T.vocab.get(scopeKeyOnce(owner, word_id))) !== undefined
}

export async function getVocabByLayer(layer: LearnLayer): Promise<VocabEntry[]> {
  const owner = await getCurrentOwner()
  // 复合键只影响主键；layer 索引仍可直接查，再按 owner 过滤
  return rowsOwnedBy(await T.vocab.whereIndex('layer', layer), owner)
}

export async function getWrongPool(): Promise<VocabEntry[]> {
  const owner = await getCurrentOwner()
  const all = rowsOwnedBy(await T.vocab.toArray(), owner)
  return all.filter((v) => v.in_wrong_pool)
}

/**
 * 待复习队列：next_review<=now 且未掌握的词（生词 + 错题合并）。
 * 按 added_at 交错排序，使不同单词错落分布、避免连片疲劳（见 06 §4.2）。
 */
export async function getDueReviews(now = Date.now()): Promise<VocabEntry[]> {
  const owner = await getCurrentOwner()
  const all = rowsOwnedBy(await T.vocab.toArray(), owner)
  return all
    .filter((v) => v.next_review <= now && v.layer !== 'mastered')
    .sort((a, b) => a.added_at - b.added_at)
}

/**
 * 记录一次闯关作答，返回更新后的条目。
 * - 对：consecutive_correct+1、srs_step 步进、next_review 按间隔档推后；满 5 次按层晋级。
 * - 错：consecutive_correct 清零、srs_step 归零、进错题本、10min 后回流。
 */
export async function recordQuiz(
  word_id: string,
  correct: boolean,
  quiz_form: QuizForm,
): Promise<VocabEntry | null> {
  const owner = await getCurrentOwner()
  const key = scopeKeyOnce(owner, word_id)
  const e = await T.vocab.get(key)
  if (!e) return null
  const now = Date.now()
  const uid = uuid()
  const review = { word_id: key, at: now, correct, quiz_form, uid, owner, updated_at: now }
  await T.reviewLog.add(review)
  if (correct) {
    e.consecutive_correct += 1
    e.srs_step = Math.min(e.srs_step + 1, SRS_INTERVALS.length - 1)
    e.next_review = now + SRS_INTERVALS[e.srs_step]
    e.in_wrong_pool = false
    if (e.layer === 'new' && e.consecutive_correct >= PASS_THRESHOLD) {
      e.layer = 'apply'
    } else if (e.layer === 'apply' && e.consecutive_correct >= PASS_THRESHOLD) {
      e.layer = 'mastered'
      e.mastered_at = now
    }
  } else {
    e.consecutive_correct = 0
    e.srs_step = 0
    e.next_review = now + SRS_INTERVALS[0]
    e.in_wrong_pool = true
  }
  e.last_quiz_form = quiz_form
  e.updated_at = now
  e.owner = normalizeOwner(e.owner)
  await T.vocab.put(e)
  await enqueueSync('vocab', key, 'upsert', e as unknown as Record<string, unknown>)
  await enqueueSync('reviewLog', uid, 'upsert', review as unknown as Record<string, unknown>)
  return e
}

export async function getLayerCounts(): Promise<LayerCounts> {
  const owner = await getCurrentOwner()
  const all = rowsOwnedBy(await T.vocab.toArray(), owner)
  const now = Date.now()
  return {
    new: all.filter((v) => v.layer === 'new').length,
    apply: all.filter((v) => v.layer === 'apply').length,
    mastered: all.filter((v) => v.layer === 'mastered').length,
    wrong: all.filter((v) => v.in_wrong_pool).length,
    due: all.filter((v) => v.next_review <= now && v.layer !== 'mastered').length,
    total: all.length,
  }
}

/** human-readable 下次复习描述（10min/1h/1d…） */
export function nextReviewLabel(next_review: number, now = Date.now()): string {
  const diff = next_review - now
  if (diff <= 0) return '现在可复习'
  const min = Math.round(diff / 60_000)
  if (min < 60) return `${min} 分钟后`
  const hr = Math.round(diff / 3_600_000)
  if (hr < 24) return `${hr} 小时后`
  const day = Math.round(diff / 86_400_000)
  return `${day} 天后`
}

/* ------------------------------------------------------------------
 * 导入与阅读（见 06 §7）：素材本地保存，完全离线；长按选词 → addToVocab
 * ------------------------------------------------------------------ */

function todayStr(now = Date.now()): string {
  const d = new Date(now)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * 素材体量。纯中文素材没有空格分词意义上的「词」，
 * 只数英文字母会让中文文章永远显示 0 —— 因此中文按**字**计入同一个口径：
 * 英文单词数 + 汉字数，展示时再按语言决定叫「词」还是「字」（见 Reader.unitLabel）。
 */
function countWords(text: string): number {
  const en = text.match(/[A-Za-z]+(?:['’\-][A-Za-z]+)*/g)?.length ?? 0
  const zh = text.match(/[\u4e00-\u9fa5]/g)?.length ?? 0
  return en + zh
}

function scheduleShelfLayout(doc: ReadingDoc) {
  if (typeof document === 'undefined' || doc.type !== 'book' || !doc.on_shelf || !doc.content) return
  void Promise.all([import('../lib/bookLayout'), import('../store/useAppStore')])
    .then(([layout, store]) => layout.prepareShelfBook(doc, store.useAppStore.getState().settings.readerPrefs))
    .catch(() => { /* 预排不可用时，入架和阅读仍可继续。 */ })
}

/** 保存一篇导入素材；返回带 id 的记录。已存在同 id 则覆盖更新。 */
export async function saveReading(input: {
  title: string
  type: ReadingType
  content: string
  id?: string
  blob?: Blob
  media_type?: string
  ext?: string
  on_shelf?: boolean
  /** 章节目录（书籍解析所得） */
  chapters?: ReadingDoc['chapters']
  /** 初始页码（续读/覆盖保存时用） */
  last_page?: number
  /** 音视频字幕转写的分段时间戳（type==='transcript' 时携带，供后续音频同步） */
  segments?: TranscriptSegment[]
  /** 发现书来源快照；覆盖保存时缺省则保留原值 */
  source_site?: string
  source_id?: string
  /** 作者；覆盖保存时缺省则保留原值 */
  author?: string
  /** PDF 只读索引：逐页文本 / 页数 / 是否有可提取文本 */
  pdf_pages?: string[]
  pdf_page_count?: number
  pdf_text_available?: boolean
  /** OCR 回退索引与来源（只作搜索用，不冒充原件内嵌文字） */
  pdf_ocr_pages?: string[]
  pdf_ocr_blocks?: PdfOcrSpan[][]
  pdf_text_source?: ReadingDoc['pdf_text_source']
  pdf_ocr_status?: ReadingDoc['pdf_ocr_status']
  pdf_ocr_message?: string
  pdf_translations?: PdfTranslation[]
  is_series?: boolean
  series_children?: string[]
  series_id?: string
  series_index?: number
}): Promise<ReadingDoc> {
  const now = Date.now()
  const owner = await getCurrentOwner()
  // 覆盖保存时保留原有的阅读进度 / 书架状态，避免重导入把进度清掉。
  // 账号态：若传入 id 已被别的 owner 占用，不允许覆盖 —— 换新 id 写入自己的归属。
  // 游客态：沿用 PR #20 口径，允许覆盖，但原行 owner 不得被改写（见下方 owner 字段）。
  const requestedId = input.id
  const requestedDoc = requestedId ? await T.readings.get(requestedId) : undefined
  const id =
    requestedId && requestedDoc && ownerBoundaryEnabled(owner) && !rowOwnedBy(requestedDoc, owner)
      ? `r_${now}_${Math.random().toString(36).slice(2, 8)}`
      : (requestedId ?? `r_${now}_${Math.random().toString(36).slice(2, 8)}`)
  const prev = requestedId ? await ownedReading(requestedId, owner) : undefined
  const doc: ReadingDoc = {
    id,
    title: input.title.trim() || '未命名素材',
    type: input.type,
    content: input.content ?? '',
    word_count: countWords(input.content ?? ''),
    created_at: prev?.created_at ?? now,
    on_shelf: input.on_shelf ?? prev?.on_shelf,
    blob: input.blob,
    media_type: input.media_type,
    ext: input.ext,
    chapters: input.chapters ?? prev?.chapters,
    segments: input.segments ?? prev?.segments,
    pdf_pages: input.pdf_pages ?? prev?.pdf_pages,
    pdf_page_count: input.pdf_page_count ?? prev?.pdf_page_count,
    pdf_text_available: input.pdf_text_available ?? prev?.pdf_text_available,
    pdf_ocr_pages: input.pdf_ocr_pages ?? prev?.pdf_ocr_pages,
    pdf_ocr_blocks: input.pdf_ocr_blocks ?? prev?.pdf_ocr_blocks,
    pdf_text_source: input.pdf_text_source ?? prev?.pdf_text_source,
    pdf_ocr_status: input.pdf_ocr_status ?? prev?.pdf_ocr_status,
    pdf_ocr_message: input.pdf_ocr_message ?? prev?.pdf_ocr_message,
    pdf_translations: input.pdf_translations ?? prev?.pdf_translations,
    is_series: input.is_series ?? prev?.is_series,
    series_children: input.series_children ?? prev?.series_children,
    series_id: input.series_id ?? prev?.series_id,
    series_index: input.series_index ?? prev?.series_index,
    last_page: input.last_page ?? prev?.last_page ?? 0,
    last_position: input.last_page == null && prev?.content === input.content ? prev?.last_position : undefined,
    last_read_at: prev?.last_read_at,
    pinned_at: prev?.pinned_at,
    booklists: prev?.booklists,
    bookmarks: prev?.bookmarks,
    source_site: input.source_site ?? prev?.source_site,
    source_id: input.source_id ?? prev?.source_id,
    author: input.author ?? prev?.author,
    // 覆盖保存保留原行 owner（含空字符串/缺省，不得被本次入参盖掉）；新行写当前 owner。
    owner: prev ? normalizeOwner(prev.owner) : owner,
  }
  await T.readings.put(doc)
  scheduleShelfLayout(doc)
  return doc
}

export async function getReadings(): Promise<ReadingDoc[]> {
  const owner = await getCurrentOwner()
  const all = rowsOwnedBy(await T.readings.toArray(), owner)
  return all.sort((a, b) => b.created_at - a.created_at)
}

/** 书架排序键：最近阅读优先，没读过按加入时间 */
function shelfRecency(r: ReadingDoc): number {
  return r.last_read_at ?? r.created_at
}

/**
 * 书架排序（需求 3）：置顶的书整体在前（置顶属于同一类），
 * 组内都按「最近观看在前」倒序。
 */
function sortShelf(books: ReadingDoc[]): ReadingDoc[] {
  const byRecency = (a: ReadingDoc, b: ReadingDoc) => shelfRecency(b) - shelfRecency(a)
  const pinned = books.filter((b) => b.pinned_at !== undefined).sort(byRecency)
  const rest = books.filter((b) => b.pinned_at === undefined).sort(byRecency)
  return [...pinned, ...rest]
}

/** 书架上的书（on_shelf 且 type='book'|'pdf'），置顶在前 + 最近阅读倒序。 */
export async function getShelfBooks(): Promise<ReadingDoc[]> {
  const owner = await getCurrentOwner()
  const all = rowsOwnedBy(await T.readings.toArray(), owner)
  return sortShelf(
    all.filter((r) => (r.type === 'book' || r.type === 'pdf') && r.on_shelf),
  )
}

/**
 * 发现书稳定主键。同一 (source_site, source_id) 永远得到同一个 id。
 * 例：discovered:gutenberg:7。用主键查询判定是否已入架，不新增索引、不升 Dexie 版本。
 */
export function discoveredDocId(source_site: string, source_id: string): string {
  return `discovered:${source_site}:${source_id}`
}

/** source_site 有值即发现书（正文待接入）。导入书不写该字段。 */
export function isDiscoveredBook(
  doc: Pick<ReadingDoc, 'source_site'> | null | undefined,
): boolean {
  return typeof doc?.source_site === 'string' && doc.source_site.trim() !== ''
}

/**
 * 把一本发现书入架。只写书架关联，正文恒为空串，不编造书稿。
 * 重复入架按稳定 id 覆盖，并保留 created_at / pinned_at / booklists / 阅读进度。
 */
export async function shelveDiscoveredBook(input: {
  title: string
  author?: string
  source_site: string
  source_id: string
}): Promise<ReadingDoc> {
  return saveReading({
    id: discoveredDocId(input.source_site, input.source_id),
    title: input.title,
    type: 'book',
    content: '',
    on_shelf: true,
    source_site: input.source_site,
    source_id: input.source_id,
    author: input.author,
  })
}

/** 是否已入架：按稳定主键 getReading，且该行仍在书架上。 */
export async function isBookShelved(source_site: string, source_id: string): Promise<boolean> {
  const doc = await getReading(discoveredDocId(source_site, source_id))
  return !!doc && doc.type === 'book' && doc.on_shelf === true
}

/** 加入 / 移出书架 */
export async function setOnShelf(id: string, on_shelf: boolean): Promise<void> {
  const doc = await ownedReading(id, await getCurrentOwner())
  if (!doc) return
  const updated = { ...doc, on_shelf }
  await T.readings.put(updated)
  scheduleShelfLayout(updated)
}

/** 置顶 / 取消置顶（书架多选操作）；返回置顶后的新状态。 */
export async function toggleShelfPin(id: string, pinned: boolean): Promise<boolean> {
  const doc = await ownedReading(id, await getCurrentOwner())
  if (!doc) return false
  const pinned_at = pinned ? Date.now() : undefined
  await T.readings.put({ ...doc, pinned_at })
  return pinned
}

/** 设置一本书所属的书单（全量覆盖，空数组 = 移出所有书单）。 */
export async function setDocBooklists(id: string, lists: string[]): Promise<void> {
  const doc = await ownedReading(id, await getCurrentOwner())
  if (!doc) return
  const cleaned = [...new Set(lists.map((s) => s.trim()).filter(Boolean))]
  await T.readings.put({ ...doc, booklists: cleaned.length > 0 ? cleaned : undefined })
}

/** 全部书单名（从书架书收集，去重；按名字排序）。 */
export async function getAllBooklists(): Promise<string[]> {
  const owner = await getCurrentOwner()
  const all = rowsOwnedBy(await T.readings.toArray(), owner)
  const names = new Set<string>()
  for (const r of all) for (const l of r.booklists ?? []) names.add(l)
  return [...names].sort((a, b) => a.localeCompare(b, 'zh'))
}

/* ------------------------------------------------------------------
 * 书签（需求 6：顶部下拉添加，柳条展示，目录中跳转）
 * ------------------------------------------------------------------ */

// 书签和进度共用一条记录，必须在同一个事务内读取最新内容并修改对应字段。
async function changeReading(id: string, change: (doc: ReadingDoc) => ReadingDoc) {
  const owner = await getCurrentOwner()
  let result: ReadingDoc | undefined
  await storage.updateAtomic('readings', id, doc => {
    if (!doc || (ownerBoundaryEnabled(owner) && !rowOwnedBy(doc, owner))) return { kind: 'skip' }
    result = change(doc)
    return result === doc ? { kind: 'skip' } : { kind: 'commit', value: result }
  })
  return result
}

/** 同一个原文位置的书签只添加一次。 */
export async function addBookmark(
  docId: string,
  page: number,
  para: number,
  start?: number,
): Promise<ReadingBookmark> {
  const matches = (b: ReadingBookmark) =>
    start === undefined ? b.page === page : b.para === para && (b.start ?? 0) === start
  const updated = await changeReading(docId, doc => {
    const bookmarks = doc.bookmarks ?? []
    if (bookmarks.some(matches)) return doc
    const bm: ReadingBookmark = {
      id: 'bm_' + uuid(), page, para, start, created_at: Date.now(),
    }
    return { ...doc, bookmarks: [...bookmarks, bm] }
  })
  const bookmark = updated?.bookmarks?.find(matches)
  if (!bookmark) throw new Error('素材不存在：' + docId)
  return bookmark
}

/** 移除书签（再次下拉同一个已书签页 = 移除）。 */
export async function removeBookmark(docId: string, bookmarkId: string): Promise<void> {
  await changeReading(docId, doc => ({
    ...doc, bookmarks: (doc.bookmarks ?? []).filter(b => b.id !== bookmarkId),
  }))
}

/* ------------------------------------------------------------------
 * 阅读批注（需求 5：划线 + 想法，存 annotations 表）
 * ------------------------------------------------------------------ */

export async function getAnnotationsByDoc(docId: string): Promise<ReadingAnnotation[]> {
  const owner = await getCurrentOwner()
  const rows = rowsOwnedBy(await T.annotations.whereIndex('doc_id', docId), owner)
  return rows.sort((a, b) => a.created_at - b.created_at)
}

/** 新增批注（划线或想法）。想法可携带它附着的划线信息。 */
export async function addAnnotation(input: {
  doc_id: string
  page: number
  para: number
  start: number
  end: number
  text: string
  kind: ReadingAnnotation['kind']
  style?: ReadingAnnotation['style']
  color?: ReadingAnnotation['color']
  thought?: string
}): Promise<ReadingAnnotation> {
  const now = Date.now()
  const row: ReadingAnnotation = {
    id: `an_${now}_${Math.random().toString(36).slice(2, 8)}`,
    ...input,
    owner: await getCurrentOwner(),
    created_at: now,
    updated_at: now,
  }
  await T.annotations.put(row)
  return row
}

/** 编辑批注（目前只有想法可改文字；划线可改样式/颜色）。 */
export async function updateAnnotation(
  id: string,
  patch: Partial<Pick<ReadingAnnotation, 'style' | 'color' | 'thought'>>,
): Promise<void> {
  const owner = await getCurrentOwner()
  const row = await T.annotations.get(id)
  if (!row || !rowOwnedBy(row, owner)) return
  await T.annotations.put({ ...row, ...patch, updated_at: Date.now() })
}

export async function deleteAnnotation(id: string): Promise<void> {
  const owner = await getCurrentOwner()
  const row = await T.annotations.get(id)
  if (!row || !rowOwnedBy(row, owner)) return
  await T.annotations.delete(id)
}

export async function getReading(id: string): Promise<ReadingDoc | undefined> {
  return ownedReading(id, await getCurrentOwner())
}

/**
 * 删除一篇阅读资料。
 * 阅读主行、该 doc_id 的批注、该 doc_id 的背诵在同一笔 atomicBatch 里删除；
 * 任一步失败则整笔回滚。书签在阅读行上，随主行消失。
 * 不级联 transcripts / studyNotes：字幕素材的阅读 id 为 `t_<transcript.id>`，
 * 删掉阅读行后，启动补齐仍可能按转写把阅读行写回来。
 */
export async function deleteReading(id: string): Promise<void> {
  const owner = await getCurrentOwner()
  const doc = await T.readings.get(id)
  // 删除比读更严：任何 owner 都只能删自己的行（账号之间、游客与账号之间都不得越权删）。
  if (!doc || !rowOwnedBy(doc, owner)) return
  await storage.atomicBatch(
    ['readings', 'annotations', 'recitations'] as const,
    async (ctx) => {
      await ctx.readings.delete(id)
      const anns = await ctx.annotations.whereIndex('doc_id', id)
      for (const a of anns) await ctx.annotations.delete(a.id)
      const recs = await ctx.recitations.whereIndex('doc_id', id)
      for (const r of recs) await ctx.recitations.delete(r.id)
      return { commit: true, result: undefined }
    },
  )
}

/** 更新阅读进度（最后阅读时间 + 滚动位置） */
export async function updateReadingProgress(id: string, scroll_pos: number): Promise<void> {
  const doc = await ownedReading(id, await getCurrentOwner())
  if (!doc) return
  await T.readings.put({ ...doc, last_read_at: Date.now(), scroll_pos })
}

/**
 * 保存 PDF 的 OCR 回退索引。只写行内字段，不碰原件 blob；
 * source 必须在 UI 如实显示，OCR 文本不是原件内嵌文字。
 */
export async function updatePdfOcrIndex(
  id: string,
  ocrPages: string[],
  text: string,
  source: PdfTextSource,
  status?: ReadingDoc['pdf_ocr_status'],
  message?: string,
  blocks?: PdfOcrSpan[][],
): Promise<void> {
  const doc = await ownedReading(id, await getCurrentOwner())
  if (!doc || doc.type !== 'pdf') return
  await T.readings.put({
    ...doc,
    pdf_ocr_pages: ocrPages,
    pdf_ocr_blocks: blocks ?? doc.pdf_ocr_blocks,
    pdf_text_source: source,
    pdf_ocr_status: status ?? doc.pdf_ocr_status,
    pdf_ocr_message: message ?? doc.pdf_ocr_message,
    content: text,
  })
}

/** 保存 PDF 译文历史（只写行内字段，原件不动） */
export async function updatePdfTranslations(
  id: string,
  translations: PdfTranslation[],
): Promise<void> {
  const doc = await ownedReading(id, await getCurrentOwner())
  if (!doc || doc.type !== 'pdf') return
  await T.readings.put({ ...doc, pdf_translations: translations })
}

// 连续翻页或旋转屏幕时只提交最新的位置，防止较慢的旧请求覆盖新进度。
const latestPageWrite = new Map<string, symbol>()
export async function updateReadingPage(id: string, page: number, position?: ReadingDoc['last_position']): Promise<void> {
  const request = Symbol()
  latestPageWrite.set(id, request)
  try {
    await changeReading(id, doc => latestPageWrite.get(id) === request
      ? { ...doc, last_read_at: Date.now(), last_page: page, last_position: position }
      : doc)
  } finally {
    if (latestPageWrite.get(id) === request) latestPageWrite.delete(id)
  }
}

/** 累计当日阅读/听书时长（秒），用于个人中心可视化（06 §7.3） */
export async function addReadingTime(seconds: number): Promise<void> {
  if (seconds <= 0) return
  const owner = await getCurrentOwner()
  // 复合键：date 是主键，账号用 owner::date 存，游客保持原键
  const date = scopeKeyOnce(owner, todayStr())
  const row = await T.readingTime.get(date)
  if (row) {
    // 已有行保留原 owner（含缺省→guest），不得被本次写入改写
    await T.readingTime.put({
      ...row,
      total_seconds: row.total_seconds + seconds,
      owner: row.owner ?? GUEST_OWNER,
    })
  } else {
    await T.readingTime.put({ date, total_seconds: seconds, owner })
  }
}

export async function getTotalReadingSeconds(): Promise<number> {
  const owner = await getCurrentOwner()
  const all = rowsOwnedBy(await T.readingTime.toArray(), owner)
  return all.reduce((s, r) => s + r.total_seconds, 0)
}

/** 累计当日默写时长（秒）：学习时间的「默写」子分支（与阅读时长同表分列，不混入 total_seconds） */
export async function addDictationTime(seconds: number): Promise<void> {
  if (seconds <= 0) return
  const owner = await getCurrentOwner()
  const date = scopeKeyOnce(owner, todayStr())
  const row = await T.readingTime.get(date)
  if (row) {
    await T.readingTime.put({
      ...row,
      dictation_seconds: (row.dictation_seconds ?? 0) + seconds,
      owner: row.owner ?? GUEST_OWNER,
    })
  } else {
    await T.readingTime.put({ date, total_seconds: 0, dictation_seconds: seconds, owner })
  }
}

/** 默写总时长（秒）（个人中心学习时间的「默写」子分支展示用） */
export async function getTotalDictationSeconds(): Promise<number> {
  const owner = await getCurrentOwner()
  const all = rowsOwnedBy(await T.readingTime.toArray(), owner)
  return all.reduce((s, r) => s + (r.dictation_seconds ?? 0), 0)
}

/* ------------------------------------------------------------------
 * 诊断定级（见 01-PRD §5）
 * ------------------------------------------------------------------ */

/** 保存一次诊断结果；返回带 id 的行。 */
export async function saveDiagnoseResult(input: {
  correct: number
  total: number
  level: DiagnoseLevel
  start_book: string
}): Promise<DiagnoseRow> {
  const owner = await getCurrentOwner()
  const row: DiagnoseRow = { at: Date.now(), owner, ...input }
  const id = await T.diagnose.add(row)
  return { ...row, id }
}

/** 最近一次诊断结果（用于个人中心展示当前等级）；无则 null。 */
export async function getLatestDiagnose(): Promise<DiagnoseRow | null> {
  const owner = await getCurrentOwner()
  const all = rowsOwnedBy(await T.diagnose.toArray(), owner)
  if (all.length === 0) return null
  return all.sort((a, b) => b.at - a.at)[0]
}

/* ------------------------------------------------------------------
 * 进度可视化（个人中心，见 04 §2.6 / 06 §7.3）
 * ------------------------------------------------------------------ */

function dateStr(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * 近 N 日学习统计（含今日），缺失日补 0，保证图表等长。
 * 全部来自本地真实行为日志，无数据时为全 0（不编造）。
 */
export async function getDailyStats(days = 7): Promise<DailyStat[]> {
  const owner = await getCurrentOwner()
  const [logs, vocab, times] = await Promise.all([
    T.reviewLog.toArray(),
    T.vocab.toArray(),
    T.readingTime.toArray(),
  ])
  const ownedLogs = rowsOwnedBy(logs, owner)
  const ownedVocab = rowsOwnedBy(vocab, owner)
  // readingTime 主键在账号下是 owner::date，比较时还原为裸日期
  const ownedTimes = rowsOwnedBy(times, owner).map((t) => ({
    ...t,
    date: unscopeKey(owner, t.date),
  }))
  const out: DailyStat[] = []
  const today = new Date()
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)
    const date = dateStr(d)
    out.push({
      date,
      reviews: ownedLogs.filter((l) => dateStr(new Date(l.at)) === date).length,
      mastered: ownedVocab.filter((v) => v.mastered_at && dateStr(new Date(v.mastered_at)) === date)
        .length,
      readingSeconds: ownedTimes.find((t) => t.date === date)?.total_seconds ?? 0,
      dictationSeconds: ownedTimes.find((t) => t.date === date)?.dictation_seconds ?? 0,
    })
  }
  return out
}

/**
 * 近 N 个月统计（含本月），缺失月补 0。
 * 单次遍历分组（O(n)），避免年度视图按天遍历 365 次造成卡顿。
 */
export async function getMonthlyStats(months = 12): Promise<MonthlyStat[]> {
  const owner = await getCurrentOwner()
  const [logs, vocab] = await Promise.all([T.reviewLog.toArray(), T.vocab.toArray()])
  const ownedLogs = rowsOwnedBy(logs, owner)
  const ownedVocab = rowsOwnedBy(vocab, owner)
  const buckets = new Map<string, MonthlyStat>()
  const now = new Date()
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const p = (n: number) => String(n).padStart(2, '0')
    buckets.set(`${d.getFullYear()}-${p(d.getMonth() + 1)}`, {
      month: `${d.getFullYear()}-${p(d.getMonth() + 1)}`,
      mastered: 0,
      reviews: 0,
    })
  }
  const monthKey = (t: number) => {
    const d = new Date(t)
    const p = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}`
  }
  for (const l of ownedLogs) {
    const b = buckets.get(monthKey(l.at))
    if (b) b.reviews += 1
  }
  for (const v of ownedVocab) {
    if (!v.mastered_at) continue
    const b = buckets.get(monthKey(v.mastered_at))
    if (b) b.mastered += 1
  }
  return [...buckets.values()]
}

/**
 * 连续学习天数：有复习 / 加词 / 掌握 / 阅读任一种行为即算当日活跃。
 * 今日尚未活跃时不中断连续，从昨日回溯（常见的「当天还有机会」语义）。
 */
export async function getStreakDays(): Promise<number> {
  const owner = await getCurrentOwner()
  const [logs, vocab, times] = await Promise.all([
    T.reviewLog.toArray(),
    T.vocab.toArray(),
    T.readingTime.toArray(),
  ])
  const active = new Set<string>()
  for (const l of rowsOwnedBy(logs, owner)) active.add(dateStr(new Date(l.at)))
  for (const v of rowsOwnedBy(vocab, owner)) {
    active.add(dateStr(new Date(v.added_at)))
    if (v.mastered_at) active.add(dateStr(new Date(v.mastered_at)))
  }
  for (const t of rowsOwnedBy(times, owner)) {
    if (t.total_seconds > 0) active.add(unscopeKey(owner, t.date))
  }

  const cursor = new Date()
  if (!active.has(dateStr(cursor))) cursor.setDate(cursor.getDate() - 1)
  let streak = 0
  while (active.has(dateStr(cursor))) {
    streak += 1
    cursor.setDate(cursor.getDate() - 1)
  }
  return streak
}

/* ------------------------------------------------------------------
 * 默写进度（隐藏方式 + 已输入内容），退出后可继续
 * ------------------------------------------------------------------ */

/** 保存某素材的默写进度（就地覆盖写入） */
export async function saveDictationProgress(
  id: string,
  progress: Omit<DictationProgress, 'updated_at'>,
): Promise<void> {
  const doc = await ownedReading(id, await getCurrentOwner())
  if (!doc) return
  await T.readings.put({ ...doc, dictation: { ...progress, updated_at: Date.now() } })
}

/** 清除默写进度（重新开始背诵时用） */
export async function clearDictationProgress(id: string): Promise<void> {
  const doc = await ownedReading(id, await getCurrentOwner())
  if (!doc) return
  delete doc.dictation
  await T.readings.put(doc)
}

/* ------------------------------------------------------------------
 * 背诵录音（真实音频，自动归档到「我的-背诵」）
 * ------------------------------------------------------------------ */

/** 保存一条背诵录音；返回带 id 的记录。 */
export async function addRecitation(input: {
  blob: Blob
  duration_ms: number
  media_type: string
  title: string
  doc_id?: string
  doc_title?: string
  page?: number
}): Promise<Recitation> {
  const now = Date.now()
  const row: Recitation = {
    id: `rec_${now}_${Math.random().toString(36).slice(2, 8)}`,
    owner: await getCurrentOwner(),
    doc_id: input.doc_id,
    doc_title: input.doc_title,
    page: input.page,
    title: input.title,
    duration_ms: input.duration_ms,
    size: input.blob.size,
    media_type: input.media_type,
    created_at: now,
    blob: input.blob,
  }
  await T.recitations.put(row)
  return row
}

/** 全部背诵录音，按时间倒序。 */
export async function getRecitations(): Promise<Recitation[]> {
  const owner = await getCurrentOwner()
  const all = rowsOwnedBy(await T.recitations.toArray(), owner)
  return all.sort((a, b) => b.created_at - a.created_at)
}

/** 某素材（书 / 文章）的背诵录音，按时间倒序（阅读页内展示用）。 */
export async function getRecitationsByDoc(docId: string): Promise<Recitation[]> {
  const owner = await getCurrentOwner()
  const all = rowsOwnedBy(await T.recitations.whereIndex('doc_id', docId), owner)
  return all.sort((a, b) => b.created_at - a.created_at)
}

export async function deleteRecitation(id: string): Promise<void> {
  const owner = await getCurrentOwner()
  const row = await T.recitations.get(id)
  if (!row || !rowOwnedBy(row, owner)) return
  await T.recitations.delete(id)
}

/** 累计背诵时长（毫秒），用于个人中心统计。 */
export async function getTotalRecitationMs(): Promise<number> {
  const owner = await getCurrentOwner()
  const all = rowsOwnedBy(await T.recitations.toArray(), owner)
  return all.reduce((s, r) => s + r.duration_ms, 0)
}

/* ------------------------------------------------------------------
 * 启动初始化
 * ------------------------------------------------------------------ */

/**
 * 打开底层存储（幂等）。main.tsx 在挂载前 await 一次，
 * 让首次写库的升级动作发生在渲染之前，避免首屏闪一下空状态。
 * 失败不阻断启动：打印告警，后续写入自行报错。
 */
export async function initStorage(): Promise<void> {
  try {
    await storage.open()
  } catch (err) {
    console.error('[storage] 打开本地数据库失败，学习数据可能无法保存', err)
  }
}
