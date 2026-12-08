import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle } from 'lucide-react'
import type { PdfPageHandle } from '@/services/pdf'
import {
  normalizeRects,
  rectToCss,
  resolveSelectionRange,
  spansInRange,
  type PdfRect,
  type PdfSelectionPoint,
  type PdfTextSpan,
} from '@/domain/pdf'
import { ANNOTATION_COLOR_HEX } from '@/lib/annotate'
import type { PdfOcrSpan, ReadingAnnotation } from '@/domain/types'

/** 一次选区的完整快照：由本组件捕获，交给页面保存/翻译 */
export interface PdfSelectionCapture {
  page: number
  start: number
  end: number
  quote: string
  rects: PdfRect[]
  /** 第一个矩形的视口坐标，供浮层定位 */
  clientX: number
  clientY: number
}

function spanPoint(node: Node | null, offset: number): PdfSelectionPoint | null {
  if (!node) return null
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement
  const span = el?.closest<HTMLElement>('[data-pdf-span]')
  if (!span) return null
  const index = Number(span.dataset.pdfSpan)
  if (!Number.isFinite(index)) return null
  const isText = node.nodeType === Node.TEXT_NODE
  return { spanIndex: index, offset: isText ? offset : 0 }
}

export function PdfPageView({
  page,
  scale,
  annotations,
  ocrSpans,
  searchHighlight,
  onSelection,
  onAnnotationClick,
}: {
  page: PdfPageHandle
  scale: number
  annotations: ReadingAnnotation[]
  /** 扫描页 OCR 文本框（归一化），无原生文本层时生成透明文本层 */
  ocrSpans?: PdfOcrSpan[]
  searchHighlight?: { start: number; end: number } | null
  onSelection: (selection: PdfSelectionCapture | null) => void
  onAnnotationClick: (annotation: ReadingAnnotation) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [spans, setSpans] = useState<PdfTextSpan[]>([])
  const [renderError, setRenderError] = useState('')
  const [visible, setVisible] = useState(false)

  // 页面宽度一律由 scale 决定，不用 CSS max-width 压缩：
  // canvas 被 CSS 缩小时文本层坐标不会跟着缩，划线会整体错位。
  const width = page.width * scale
  const height = page.height * scale

  /** 有原生文本层就用原生的；扫描页用 OCR 文本框生成同构的透明文本层 */
  const renderSpans = useMemo<PdfTextSpan[]>(() => {
    if (spans.length > 0) return spans
    if (!ocrSpans?.length) return []
    let cursor = 0
    return ocrSpans.map((s) => {
      const span: PdfTextSpan = {
        start: cursor,
        end: cursor + s.text.length,
        text: s.text,
        x: s.x * width,
        y: s.y * height,
        width: s.width * width,
        height: s.height * height,
        angle: 0,
      }
      cursor += s.text.length + 1
      return span
    })
  }, [spans, ocrSpans, width, height])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => setVisible(entries.some((e) => e.isIntersecting)),
      { rootMargin: '700px 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    if (!visible) return
    let cancelled = false
    setRenderError('')
    const canvas = canvasRef.current
    if (!canvas) return
    page
      .render(canvas, scale)
      .catch((err: unknown) => {
        if (!cancelled) setRenderError(err instanceof Error ? err.message : '页面渲染失败')
      })
    page
      .text(scale)
      .then((text) => {
        if (!cancelled) setSpans(text.spans)
      })
      .catch(() => {
        if (!cancelled) setSpans([])
      })
    return () => {
      cancelled = true
      page.cancelRender()
    }
  }, [page, scale, visible])

  const pageAnns = useMemo(
    () => annotations.filter((a) => a.page === page.pageNumber && a.pdf_rects?.length),
    [annotations, page.pageNumber],
  )

  const searchRects = useMemo(() => {
    if (!searchHighlight) return []
    const indexes = spansInRange(renderSpans, searchHighlight.start, searchHighlight.end)
    return indexes
      .map((i) => renderSpans[i])
      .filter((s): s is PdfTextSpan => Boolean(s))
      .map((s) => ({
        x: (s.x / width) || 0,
        y: (s.y / height) || 0,
        w: (s.width / width) || 0,
        h: (s.height / height) || 0,
      }))
      .filter((r) => r.w > 0 && r.h > 0)
  }, [searchHighlight, renderSpans, width, height])

  function captureSelection() {
    const sel = window.getSelection()
    const wrap = wrapRef.current
    if (!sel || sel.isCollapsed || !wrap || sel.rangeCount === 0) {
      onSelection(null)
      return
    }
    const a = spanPoint(sel.anchorNode, sel.anchorOffset)
    const b = spanPoint(sel.focusNode, sel.focusOffset)
    if (!a || !b) return
    const range = resolveSelectionRange(renderSpans, a, b)
    const quote = sel.toString().trim()
    if (!range || !quote) return
    const wrapRect = wrap.getBoundingClientRect()
    const rects = normalizeRects(
      Array.from(sel.getRangeAt(0).getClientRects()).filter(
        (r) => r.top >= wrapRect.top - 2 && r.bottom <= wrapRect.bottom + 2,
      ),
      { left: wrapRect.left, top: wrapRect.top, width: wrapRect.width, height: wrapRect.height },
    )
    const first = rects[0]
    onSelection({
      page: page.pageNumber,
      start: range.start,
      end: range.end,
      quote,
      rects,
      clientX: first ? wrapRect.left + first.x * wrapRect.width : wrapRect.left + 20,
      clientY: first ? wrapRect.top + first.y * wrapRect.height : wrapRect.top + 20,
    })
  }

  return (
    <div
      ref={wrapRef}
      className="relative mx-auto mb-4 overflow-hidden bg-white shadow-soft"
      style={{ width: `${width}px`, height: `${height}px` }}
      onMouseUp={captureSelection}
      onTouchEnd={captureSelection}
    >
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute inset-0 block"
        style={{ width: '100%', height: '100%', zIndex: 0 }}
      />

      {/* 透明文本层：保持原件视觉不变，只负责可选中与定位。
          显式写 webkit 前缀与 zIndex：部分国产 Chromium 浏览器（夸克/360/QQ/搜狗）
          对 Tailwind 的 select-text 支持不完整，且会把透明文字当成不可选内容。 */}
      <div
        className="absolute inset-0 select-text"
        aria-label={`第 ${page.pageNumber} 页文本层`}
        style={{ zIndex: 1, WebkitUserSelect: 'text', userSelect: 'text' }}
      >
        {renderSpans.map((s, i) => (
          <span
            key={i}
            data-pdf-span={i}
            className="absolute select-text whitespace-pre"
            style={{
              WebkitUserSelect: 'text',
              userSelect: 'text',
              WebkitTouchCallout: 'default',
              left: `${s.x}px`,
              top: `${s.y}px`,
              width: `${s.width}px`,
              height: `${s.height}px`,
              fontFamily: 'sans-serif',
              fontSize: `${s.height}px`,
              lineHeight: 1,
              color: 'transparent',
              transformOrigin: 'left bottom',
              transform: `rotate(${s.angle}rad)`,
            }}
          >
            {s.text}
          </span>
        ))}
      </div>

      {/* 标注层：只存独立行，原件一像素不动 */}
      <div className="pointer-events-none absolute inset-0">
        {pageAnns.flatMap((ann) =>
          (ann.pdf_rects ?? []).map((r, i) => (
            <button
              key={`${ann.id}-${i}`}
              type="button"
              className="pointer-events-auto absolute border-b-2"
              style={{
                ...rectToCss(r),
                borderColor: ANNOTATION_COLOR_HEX[ann.color ?? 'yellow'],
                background: `${ANNOTATION_COLOR_HEX[ann.color ?? 'yellow']}40`,
              }}
              aria-label="查看这条划线笔记"
              title="查看这条划线笔记"
              onClick={(e) => {
                e.stopPropagation()
                onAnnotationClick(ann)
              }}
            />
          )),
        )}
        {searchRects.map((r, i) => (
          <div
            key={`hit-${i}`}
            className="absolute rounded-sm bg-accent/40 ring-1 ring-accent"
            style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}
          />
        ))}
      </div>

      {renderError && (
        <div className="absolute inset-x-2 bottom-2 flex items-center gap-1 rounded bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
          <AlertCircle className="h-3 w-3" /> {renderError}
        </div>
      )}
      <div className="absolute right-2 top-2 rounded bg-black/40 px-2 py-0.5 text-[11px] text-white">
        {page.pageNumber}
      </div>
    </div>
  )
}
