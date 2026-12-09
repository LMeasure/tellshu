import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  AlertCircle,
  ArrowLeft,
  BookOpenText,
  Copy,
  Languages,
  Loader2,
  Minus,
  NotebookPen,
  Plus,
  ScanLine,
  Search,
  Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Sheet } from '@/components/ui/sheet'
import {
  PdfPageView,
  type PdfSelectionCapture,
} from '@/components/pdf/PdfPageView'
import {
  getReading,
  updatePdfOcrIndex,
  updatePdfTranslations,
  updateReadingPage,
  type ReadingAnnotation,
  type ReadingDoc,
} from '@/domain/learning'
import {
  addPdfAnnotation,
  deletePdfAnnotation,
  listPdfAnnotations,
  updatePdfAnnotation,
} from '@/domain/pdfAnnotations'
import {
  chunkForTranslation,
  effectivePdfPages,
  PDF_NO_TEXT_MESSAGE,
  searchPages,
} from '@/domain/pdf'
import { ocrFailureMessage, pendingOcrPages, recognizePdfPages } from '@/domain/pdfOcr'
import type { PdfPageHandle, PdfDocumentHandle } from '@/services/pdf'
import { lookupLocal } from '@/data/translationClient'
import { lookupWordVariants } from '@/data/repository'
import { LOCAL_TRANSLATION_MISSING } from '@/domain/localTranslation'
import { MARKER_SWATCH } from '@/domain/pdfSelect'
import { lemmaCandidates } from '@/lib/wordSense'
import { GESTURE_SHIELD_ATTR } from '@/lib/gestureShield'
import {
  PdfTranslatePopup,
  type PdfWordTranslation,
} from '@/components/pdf/PdfTranslatePopup'
import type { AnnotationColor, PdfOcrSpan, PdfTranslation } from '@/domain/types'

const MARKER_COLORS = ['red', 'yellow', 'blue'] as const
const MARKER_LABEL: Record<(typeof MARKER_COLORS)[number], string> = {
  red: '红',
  yellow: '黄',
  blue: '蓝',
}

/** 翻译未接入是事实，不是错误码猜测失败时的兜底文案 */
function translationMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '')
  if (/503|service_unavailable|未配置 TRANSLATE_API_URL|翻译服务不可用/i.test(raw)) {
    return '翻译服务未接入（后端未配置 TRANSLATE_API_URL）'
  }
  return raw || '翻译失败'
}

export function PdfReader() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [doc, setDoc] = useState<ReadingDoc | null | undefined>(undefined)
  const [pdf, setPdf] = useState<PdfDocumentHandle | null>(null)
  // 大文件不能把每页 handle / DOM 全常驻：只保留当前页，页数用数字记
  const [numPages, setNumPages] = useState(0)
  const [pageHandle, setPageHandle] = useState<PdfPageHandle | null>(null)
  const [pageTexts, setPageTexts] = useState<string[]>([])
  const [anns, setAnns] = useState<ReadingAnnotation[]>([])
  const [fatal, setFatal] = useState('')
  const [scale, setScale] = useState(1.3)
  const [currentPage, setCurrentPage] = useState(1)
  const [selection, setSelection] = useState<PdfSelectionCapture | null>(null)
  const [panel, setPanel] = useState<'search' | 'notes' | 'translate' | null>(null)
  const [query, setQuery] = useState('')
  const [highlight, setHighlight] = useState<{ page: number; start: number; end: number } | null>(null)
  const [noteDraft, setNoteDraft] = useState('')
  const [editing, setEditing] = useState<ReadingAnnotation | null>(null)
  const [translations, setTranslations] = useState<PdfTranslation[]>([])
  const [translateError, setTranslateError] = useState('')
  const [translating, setTranslating] = useState(false)
  const [ocrTexts, setOcrTexts] = useState<string[]>([])
  const [ocrBlocks, setOcrBlocks] = useState<PdfOcrSpan[][]>([])
  const [ocrBusy, setOcrBusy] = useState(false)
  const [ocrStatus, setOcrStatus] = useState('')
  const [wordPopup, setWordPopup] = useState<{
    anchor: PdfSelectionCapture['anchor']
    items: PdfWordTranslation[]
  } | null>(null)

  useEffect(() => {
    let alive = true
    let handle: PdfDocumentHandle | null = null
    async function boot() {
      if (!id) return
      const found = await getReading(id)
      if (!alive) return
      if (!found || found.type !== 'pdf' || !found.blob) {
        setDoc(null)
        return
      }
      setDoc(found)
      setCurrentPage(Math.max(1, Math.min(found.last_page ?? 1, found.pdf_page_count ?? 1)))
      setAnns(await listPdfAnnotations(found.id))
      setOcrTexts(found.pdf_ocr_pages ?? [])
      setOcrBlocks(found.pdf_ocr_blocks ?? [])
      setTranslations(found.pdf_translations ?? [])
      try {
        // pdf.js 按需加载：只在真正打开 PDF 时拉取这段 chunk
        const { openPdfDocument } = await import('@/services/pdf')
        handle = await openPdfDocument(found.blob)
        if (!alive) return
        // 文本在导入时已逐页提取并存行内字段，打开时绝不重复提取整本；
        // 页数也只是数字，不预取上千个 page handle。
        setNumPages(handle.numPages)
        setPageTexts(found.pdf_pages ?? [])
        setPdf(handle)
      } catch (err) {
        if (alive) setFatal(err instanceof Error ? err.message : 'PDF 打开失败')
      }
    }
    void boot()
    return () => {
      alive = false
      void handle?.dispose()
    }
  }, [id])

  // 只取当前页：内存与 DOM 占用不随文件页数增长（150MB 全集的关键）
  useEffect(() => {
    let alive = true
    if (!pdf || currentPage < 1 || currentPage > numPages) return
    void pdf
      .page(currentPage - 1)
      .then((page) => {
        if (!alive) return
        setPageHandle(page)
        setScale((s) => {
          if (s !== 1.3) return s
          const fit = Math.max(0.5, Math.min(1.3, (window.innerWidth - 24) / page.width))
          return +fit.toFixed(2)
        })
      })
      .catch(() => {
        if (alive) setPageHandle(null)
      })
    return () => {
      alive = false
    }
  }, [pdf, currentPage, numPages])

  // 搜索索引 = 原件提取文本 + OCR 空页补位；source 必须在 UI 如实显示
  const effective = useMemo(
    () => effectivePdfPages(pageTexts, ocrTexts),
    [pageTexts, ocrTexts],
  )
  const hits = useMemo(() => searchPages(effective.texts, query), [effective.texts, query])

  function goToPage(page: number) {
    if (page < 1 || page > numPages) return
    setCurrentPage(page)
    if (doc) void updateReadingPage(doc.id, page)
  }

  async function refreshAnns() {
    if (!doc) return
    setAnns(await listPdfAnnotations(doc.id))
  }

  async function saveMarker(color: AnnotationColor) {
    if (!doc || !selection) return
    await addPdfAnnotation({
      doc_id: doc.id,
      page: selection.page,
      start: selection.start,
      end: selection.end,
      text: selection.quote,
      kind: 'underline',
      style: 'highlight',
      color,
      pdf_rects: selection.rects,
      pdf_quote: selection.quote,
    })
    await refreshAnns()
    setSelection(null)
    setWordPopup(null)
    window.getSelection()?.removeAllRanges()
  }

  async function saveNote() {
    if (!doc || !noteDraft.trim()) return
    if (editing) {
      await updatePdfAnnotation(editing.id, { thought: noteDraft.trim() })
    } else if (selection) {
      await addPdfAnnotation({
        doc_id: doc.id,
        page: selection.page,
        start: selection.start,
        end: selection.end,
        text: selection.quote,
        kind: 'thought',
        color: 'green',
        pdf_rects: selection.rects,
        pdf_quote: selection.quote,
        thought: noteDraft.trim(),
      })
      setSelection(null)
      window.getSelection()?.removeAllRanges()
    }
    setEditing(null)
    setNoteDraft('')
    await refreshAnns()
  }

  /**
   * 选区翻译：按词去 R2 词库（linguabase，与单击查词同一条 lookupWordVariants）。
   * 结果贴在选区旁边的小窗里，不打开侧栏。查不到写「未收录」，不编造。
   */
  async function translateSelection() {
    if (!selection || selection.words.length === 0) return
    const anchor = selection.anchor
    const words = selection.words
    const pageNo = selection.page
    let items: PdfWordTranslation[] = words.map((word) => ({ word, status: 'loading', entry: null }))
    setWordPopup({ anchor, items })
    let saved = [...translations]
    for (let i = 0; i < words.length; i += 1) {
      const word = words[i]!
      let next: PdfWordTranslation = { word, status: 'missing', entry: null }
      try {
        const entry = await lookupWordVariants(lemmaCandidates(word))
        if (entry && (entry.definition_zh || entry.definition_en)) {
          next = { word, status: 'found', entry }
          const row: PdfTranslation = {
            id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            page: pageNo,
            source: word,
            translated: entry.definition_zh || entry.definition_en || '',
            created_at: Date.now(),
          }
          saved = [row, ...saved]
          setTranslations(saved)
          if (doc) await updatePdfTranslations(doc.id, saved)
        } else {
          next = { word, status: 'missing', entry: null }
        }
      } catch (err) {
        next = { word, status: 'error', entry: null }
        setTranslateError(translationMessage(err))
      }
      items = items.map((item, index) => (index === i ? next : item))
      setWordPopup({ anchor, items })
    }
  }

  /** 整页翻译仍走本地语料精确查找；命中即落库一条，查不到显示未收录，不编造 */
  async function translate(parts: string[], page: number) {
    setPanel('translate')
    setTranslating(true)
    setTranslateError('')
    let saved = [...translations]
    try {
      for (const part of parts) {
        const hit = await lookupLocal(part)
        if (!hit) {
          setTranslateError(LOCAL_TRANSLATION_MISSING)
          continue
        }
        const row: PdfTranslation = {
          id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          page,
          source: part,
          translated: hit.text,
          attribution: hit.attribution,
          created_at: Date.now(),
        }
        saved = [row, ...saved]
        setTranslations(saved)
        if (doc) await updatePdfTranslations(doc.id, saved)
      }
    } catch (err) {
      setTranslateError(translationMessage(err))
    } finally {
      setTranslating(false)
    }
  }

  async function removeTranslation(id: string) {
    const next = translations.filter((t) => t.id !== id)
    setTranslations(next)
    if (doc) await updatePdfTranslations(doc.id, next)
  }

  /** 只在自动 OCR 失败过后由提示条里的文字入口触发，不占工具栏图标 */
  async function retryOcr() {
    if (!doc?.blob) return
    setOcrBusy(true)
    setOcrStatus('正在重新识别…')
    try {
      // 断点续识别：已有文本的页直接跳过，只补没识别出来的页，
      // 避免每次都从第一页重来、撞上后端 10 次/小时限流（每批 20 页）。
      const pending = pendingOcrPages(ocrTexts, numPages)
      const donePages = numPages - pending.length
      if (pending.length === 0) {
        setOcrStatus('所有页都已有识别文本，无需重试')
        return
      }
      setOcrStatus(`将补识别 ${pending.length} 页（已完成 ${donePages} 页跳过）`)

      const outcome = await recognizePdfPages({
        blob: doc.blob,
        pageNumbers: pending,
        sourceBook: doc.title,
        onProgress: (done, total, phase) => setOcrStatus(`${phase} ${done} / ${total}`),
      })
      const merged = [...ocrTexts]
      const mergedBlocks = [...ocrBlocks]
      for (const hit of outcome.pages) {
        merged[hit.page - 1] = hit.text
        if (hit.blocks?.length) mergedBlocks[hit.page - 1] = hit.blocks
      }
      const combined = effectivePdfPages(pageTexts, merged)
      const recognized = merged.filter((t) => t?.trim()).length
      // 只要还有页没识别出来，就保留 failed 状态让提示条继续显示重试入口。
      const status = recognized >= numPages ? 'done' : 'failed'
      const message = outcome.pages.length
        ? `本次识别 ${outcome.pages.length} 页，累计 ${recognized}/${numPages} 页（索引保存，原件未改动）。${
            status === 'failed' ? `剩余 ${numPages - recognized} 页待识别，可点「重新识别」继续。` : ''
          }`
        : `重新识别未成功：${outcome.failures[0]?.message ?? '未识别到文字'}（剩余 ${numPages - recognized} 页）`
      await updatePdfOcrIndex(
        doc.id,
        merged,
        combined.texts.join('\n\n'),
        combined.source,
        status,
        message,
        mergedBlocks,
      )
      setOcrTexts(merged)
      setOcrBlocks(mergedBlocks)
      setDoc({ ...doc, pdf_ocr_pages: merged, pdf_ocr_blocks: mergedBlocks, pdf_text_source: combined.source, pdf_ocr_status: status, pdf_ocr_message: message })
    } catch (err) {
      const msg = ocrFailureMessage(err instanceof Error ? err.message : String(err))
      await updatePdfOcrIndex(
        doc.id,
        ocrTexts,
        effective.texts.join('\n\n'),
        effective.source,
        'unavailable',
        `重新识别未成功：${msg}`,
      )
      setDoc({ ...doc, pdf_ocr_status: 'unavailable', pdf_ocr_message: `重新识别未成功：${msg}` })
    } finally {
      setOcrBusy(false)
      setOcrStatus('')
    }
  }

  if (doc === undefined) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在打开 PDF…
      </div>
    )
  }
  if (doc === null) {
    return (
      <div className="min-h-screen bg-muted">
        <EmptyState
          icon={BookOpenText}
          title="没有找到这份 PDF"
          description="它可能已被删除，或不是 PDF 素材。"
        />
        <div className="mx-auto max-w-app px-4">
          <Button variant="secondary" onClick={() => navigate('/import')}>
            去导入
          </Button>
        </div>
      </div>
    )
  }

  const hasText = effective.texts.some((t) => t.trim().length > 0)
  const sourceLabel =
    effective.source === 'ocr'
      ? '搜索索引：OCR 识别（非原件内嵌文字）'
      : effective.source === 'mixed'
        ? '搜索索引：原件提取 + OCR 补位'
        : '搜索基于原件提取文本'
  const toolbarLeft = Math.max(
    8,
    Math.min(typeof window === 'undefined' ? 8 : window.innerWidth - 296, (selection?.clientX ?? 0) - 130),
  )
  const toolbarTop = Math.max(64, (selection?.clientY ?? 0) - 56)

  return (
    <div className="min-h-screen bg-muted">
      <header className="sticky top-0 z-30 flex items-center gap-1 border-b border-border bg-card/95 px-2 py-2 backdrop-blur safe-top">
        <button
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg"
          onClick={() => navigate('/import')}
          aria-label="返回导入页"
          title="返回导入页"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{doc.title}</div>
          <div className="text-[11px] text-muted-foreground">
            PDF 原件只读 · {numPages} 页 · {sourceLabel}
          </div>
        </div>
        <button
          className="flex h-11 w-11 items-center justify-center rounded-lg"
          onClick={() => setPanel('search')}
          aria-label="搜索 PDF 内容"
          title="搜索 PDF 内容"
        >
          <Search className="h-5 w-5" />
        </button>
        <button
          className="flex h-11 w-11 items-center justify-center rounded-lg"
          onClick={() => {
            setEditing(null)
            setNoteDraft('')
            setPanel('notes')
          }}
          aria-label="查看笔记"
          title="查看笔记"
        >
          <NotebookPen className="h-5 w-5" />
        </button>
        <button
          className="flex h-11 w-11 items-center justify-center rounded-lg"
          onClick={() => {
            const text = pageTexts[currentPage - 1] ?? ''
            if (!text.trim()) {
              setPanel('translate')
              setTranslations([])
              setTranslateError(PDF_NO_TEXT_MESSAGE)
              return
            }
            void translate(chunkForTranslation(text), currentPage)
          }}
          aria-label="翻译本页"
          title="翻译本页"
        >
          <Languages className="h-5 w-5" />
        </button>
      </header>

      <div className="flex items-center justify-center gap-2 border-b border-border bg-card px-3 py-1.5">
        <button
          className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-muted"
          onClick={() => setScale((s) => Math.max(0.7, +(s - 0.15).toFixed(2)))}
          aria-label="缩小页面"
          title="缩小页面"
        >
          <Minus className="h-4 w-4" />
        </button>
        <span className="w-14 text-center text-xs text-muted-foreground">{Math.round(scale * 100)}%</span>
        <button
          className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-muted"
          onClick={() => setScale((s) => Math.min(2.2, +(s + 0.15).toFixed(2)))}
          aria-label="放大页面"
          title="放大页面"
        >
          <Plus className="h-4 w-4" />
        </button>
        <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
          <button
            className="rounded px-2 py-1 hover:bg-muted disabled:opacity-40"
            disabled={currentPage <= 1}
            onClick={() => goToPage(currentPage - 1)}
            aria-label="上一页"
            title="上一页"
          >
            上一页
          </button>
          <span className="w-16 text-center">
            {currentPage} / {numPages || doc.pdf_page_count || 0}
          </span>
          <button
            className="rounded px-2 py-1 hover:bg-muted disabled:opacity-40"
            disabled={currentPage >= numPages}
            onClick={() => goToPage(currentPage + 1)}
            aria-label="下一页"
            title="下一页"
          >
            下一页
          </button>
        </div>
      </div>

      {fatal ? (
        <EmptyState icon={AlertCircle} title="PDF 打开失败" description={fatal} />
      ) : (doc.pdf_ocr_message || (!hasText && numPages > 0)) && !ocrBusy ? (
        <div className="mx-auto flex max-w-app items-center gap-2 px-4 py-2 text-xs text-muted-foreground">
          <ScanLine className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{doc.pdf_ocr_message ?? PDF_NO_TEXT_MESSAGE}</span>
          {doc.pdf_ocr_status && doc.pdf_ocr_status !== 'done' && (
            <button
              className="shrink-0 text-primary underline"
              onClick={() => void retryOcr()}
              aria-label="重新 OCR 识别"
              title="重新 OCR 识别"
            >
              重新识别
            </button>
          )}
        </div>
      ) : ocrBusy ? (
        <div className="mx-auto flex max-w-app items-center gap-2 px-4 py-2 text-xs text-accent">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> {ocrStatus || '正在识别…'}
        </div>
      ) : null}

      <main className="mx-auto w-fit max-w-full overflow-x-auto px-2 pb-8">
        {pageHandle ? (
          <div key={`${doc.id}-${currentPage}`}>
            <PdfPageView
              page={pageHandle}
              scale={scale}
              annotations={anns}
              ocrSpans={
                pageTexts[currentPage - 1]?.trim()
                  ? undefined
                  : ocrBlocks[currentPage - 1]
              }
              searchHighlight={highlight?.page === currentPage ? highlight : null}
              selection={selection}
              onSelection={(next) => {
                setSelection(next)
                setWordPopup(null)
              }}
              onAnnotationClick={(ann) => {
                setEditing(ann)
                setNoteDraft(ann.thought ?? ann.pdf_quote ?? '')
                setPanel('notes')
                setSelection(null)
              }}
            />
          </div>
        ) : (
          <div className="py-16 text-center text-sm text-muted-foreground">
            正在加载第 {currentPage} 页…
          </div>
        )}
      </main>

      {/* 选区工具条：浮在选区上方，不遮挡原文 */}
      {selection && !panel && (
        <div
          className="fixed z-40 flex items-center gap-1 rounded-xl border border-border bg-card px-2 py-1.5 shadow-soft"
          style={{ left: toolbarLeft, top: toolbarTop }}
          data-testid="pdf-selection-toolbar"
          {...{ [GESTURE_SHIELD_ATTR]: '' }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {MARKER_COLORS.map((c) => (
            <button
              key={c}
              className="h-9 w-9 rounded-lg border border-border"
              style={{ background: MARKER_SWATCH[c] }}
              onClick={() => void saveMarker(c)}
              aria-label={`用${MARKER_LABEL[c]}色标亮`}
              title={`用${MARKER_LABEL[c]}色标亮`}
            />
          ))}
          <button
            className="flex h-9 items-center gap-1 rounded-lg px-2 text-xs hover:bg-muted"
            onClick={() => {
              setEditing(null)
              setNoteDraft('')
              setPanel('notes')
            }}
            aria-label="为选中内容写笔记"
            title="为选中内容写笔记"
          >
            <NotebookPen className="h-4 w-4" /> 笔记
          </button>
          <button
            className="flex h-9 items-center gap-1 rounded-lg px-2 text-xs hover:bg-muted"
            onClick={() => void translateSelection()}
            aria-label="翻译选中内容"
            title="翻译选中内容"
          >
            <Languages className="h-4 w-4" /> 翻译
          </button>
        </div>
      )}

      <Sheet
        open={panel === 'search'}
        onClose={() => setPanel(null)}
        title="搜索本 PDF"
      >
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="输入原文关键词（不区分大小写）"
          className="mb-3 h-11 w-full rounded-lg border border-border bg-background px-3 text-sm"
          aria-label="搜索本 PDF 的关键词"
        />
        {!query.trim() ? (
          <EmptyState icon={Search} title="输入关键词开始搜索" description="只在已从原件提取出的文本中检索，不编造结果。" />
        ) : hits.length === 0 ? (
          <EmptyState
            icon={Search}
            title="没有找到匹配内容"
            description={hasText ? '换个词试试；扫描版 PDF 没有文本层时无法检索。' : PDF_NO_TEXT_MESSAGE}
          />
        ) : (
          <div className="space-y-2">
            <div className="text-xs text-muted-foreground">共 {hits.length} 处命中</div>
            {hits.map((hit, i) => (
              <button
                key={`${hit.page}-${hit.start}-${i}`}
                className="w-full rounded-lg border border-border bg-card p-3 text-left text-sm hover:bg-muted"
                onClick={() => {
                  setHighlight({ page: hit.page, start: hit.start, end: hit.end })
                  goToPage(hit.page)
                  setPanel(null)
                }}
                aria-label={`跳到第 ${hit.page} 页的第 ${i + 1} 处命中`}
                title={`跳到第 ${hit.page} 页`}
              >
                <span className="mr-2 rounded bg-secondary px-1.5 py-0.5 text-xs text-primary">
                  第 {hit.page} 页
                </span>
                <span className="text-muted-foreground">{hit.excerpt}</span>
              </button>
            ))}
          </div>
        )}
      </Sheet>

      <Sheet open={panel === 'notes'} onClose={() => setPanel(null)} title="划线与笔记">
        {(editing || selection) && (
          <div className="mb-3 rounded-lg bg-secondary/50 p-3">
            <div className="mb-2 line-clamp-2 text-xs text-muted-foreground">
              {editing ? (editing.pdf_quote ?? editing.text) : selection?.quote}
            </div>
            <textarea
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder="写下你的想法…"
              className="h-20 w-full resize-none rounded-lg border border-border bg-background p-2 text-sm"
              aria-label="笔记内容"
            />
            <div className="mt-2 flex gap-2">
              <Button size="sm" onClick={() => void saveNote()} disabled={!noteDraft.trim()}>
                {editing ? '保存修改' : '保存笔记'}
              </Button>
              {editing && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    await deletePdfAnnotation(editing.id)
                    setEditing(null)
                    setNoteDraft('')
                    await refreshAnns()
                  }}
                  aria-label="删除这条笔记"
                  title="删除这条笔记"
                >
                  <Trash2 className="h-4 w-4" /> 删除
                </Button>
              )}
            </div>
          </div>
        )}
        {anns.length === 0 ? (
          <EmptyState
            icon={NotebookPen}
            title="还没有划线或笔记"
            description="在 PDF 原文上按词拖选，再点红、黄或蓝色标亮，或写笔记。"
          />
        ) : (
          <div className="space-y-2">
            {anns.map((ann) => (
              <button
                key={ann.id}
                className="w-full rounded-lg border border-border bg-card p-3 text-left"
                onClick={() => {
                  setEditing(ann)
                  setNoteDraft(ann.thought ?? ann.pdf_quote ?? '')
                  setHighlight(null)
                  goToPage(ann.page)
                }}
                aria-label={`查看第 ${ann.page} 页的笔记`}
                title={`查看第 ${ann.page} 页的笔记`}
              >
                <div className="mb-1 text-[11px] text-muted-foreground">第 {ann.page} 页</div>
                <div className="line-clamp-2 text-sm">{ann.pdf_quote ?? ann.text}</div>
                {ann.thought && <div className="mt-1 text-xs text-primary">{ann.thought}</div>}
              </button>
            ))}
          </div>
        )}
      </Sheet>

      <Sheet open={panel === 'translate'} onClose={() => setPanel(null)} title="翻译">
        {translating && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> 正在翻译…
          </div>
        )}
        {translateError && (
          <div className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
            {translateError}
          </div>
        )}
        {translations.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs text-muted-foreground">共 {translations.length} 条译文</div>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void navigator.clipboard.writeText(translations.map((t) => t.translated).join('\n\n'))
                }
                aria-label="复制全部译文"
                title="复制全部译文"
              >
                <Copy className="h-4 w-4" /> 复制全部
              </Button>
            </div>
            {translations.map((t) => (
              <div key={t.id} className="rounded-lg border border-border bg-card p-3">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground">
                    第 {t.page} 页 · {new Date(t.created_at).toLocaleString('zh-CN')}
                  </span>
                  <div className="flex gap-1">
                    <button
                      className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-muted"
                      onClick={() => void navigator.clipboard.writeText(t.translated)}
                      aria-label="复制这条译文"
                      title="复制这条译文"
                    >
                      <Copy className="h-4 w-4" />
                    </button>
                    <button
                      className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-muted"
                      onClick={() => void removeTranslation(t.id)}
                      aria-label="删除这条译文"
                      title="删除这条译文"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <div className="line-clamp-2 text-xs text-muted-foreground">{t.source}</div>
                <div className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{t.translated}</div>
                {t.attribution && (
                  <div className="mt-1 truncate text-[10px] text-muted-foreground">
                    语料署名：{t.attribution}
                  </div>
                )}
              </div>
            ))}
            <div className="text-[11px] text-muted-foreground">
              译文来自本地公开双语语料的精确匹配并自动保存；未收录会如实提示，不用近似句冒充。
            </div>
          </div>
        )}
        {!translating && !translateError && translations.length === 0 && (
          <EmptyState
            icon={Languages}
            title="还没有译文"
            description="选中文字点「翻译」，或用顶部按钮翻译当前页；译文会自动保存。"
          />
        )}
      </Sheet>

      {wordPopup && (
        <PdfTranslatePopup
          anchor={wordPopup.anchor}
          items={wordPopup.items}
          onClose={() => setWordPopup(null)}
        />
      )}
    </div>
  )
}
