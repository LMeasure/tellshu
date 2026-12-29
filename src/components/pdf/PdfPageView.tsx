import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { AlertCircle } from 'lucide-react'
import type { PdfPageHandle } from '@/services/pdf'
import {
  advancesFor,
  rectToCss,
  resolveSelectionRange,
  type PdfRect,
  type PdfSelectionPoint,
  type PdfTextSpan,
} from '@/domain/pdf'
import { layoutOcrSpans, ocrBlockNeedsSplit } from '@/domain/pdfOcrLayout'
import {
  markerWash,
  mixMarkerRgb,
  offsetAtPoint,
  lineBandsForRanges,
  lineBandsForSpans,
  paintMarkerLayers,
  createDragPicker,
  snapRangeToWords,
  wordsInVisualOrder,
  type MarkerLayer,
} from '@/domain/pdfSelect'
import type { PdfOcrSpan, ReadingAnnotation } from '@/domain/types'

/** 一次选区的完整快照：由本组件捕获，交给页面保存/翻译 */
export interface PdfSelectionCapture {
  page: number
  start: number
  end: number
  quote: string
  /** 按词切开后的单位（连字符不拆） */
  words: string[]
  rects: PdfRect[]
  /** 第一个矩形的视口坐标，供浮层定位 */
  clientX: number
  clientY: number
  /** 选区包围盒的视口坐标，译文小窗贴着它放 */
  anchor: { left: number; top: number; right: number; bottom: number }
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

function textFromSpans(spans: readonly PdfTextSpan[]): string {
  if (spans.length === 0) return ''
  const end = spans[spans.length - 1]!.end
  const chars = new Array<string>(end).fill(' ')
  for (const span of spans) {
    for (let i = 0; i < span.text.length; i += 1) chars[span.start + i] = span.text[i] ?? ' '
  }
  return chars.join('')
}

/** 选区罩色：不是红黄蓝标记，只表示「当前选中」，无下划线。 */
const SELECTION_WASH = 'rgba(26, 115, 232, 0.28)'

export function PdfPageView({
  page,
  scale,
  annotations,
  ocrSpans,
  searchHighlight,
  selection,
  onSelection,
  onAnnotationClick,
}: {
  page: PdfPageHandle
  scale: number
  annotations: ReadingAnnotation[]
  /** 扫描页 OCR 文本框（归一化），无原生文本层时生成透明文本层 */
  ocrSpans?: PdfOcrSpan[]
  searchHighlight?: { start: number; end: number } | null
  /** 当前选区（父级持有）。本页据此画罩色，父级清空后罩色一起消失。 */
  selection: PdfSelectionCapture | null
  onSelection: (selection: PdfSelectionCapture | null) => void
  onAnnotationClick: (annotation: ReadingAnnotation) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [spans, setSpans] = useState<PdfTextSpan[]>([])
  const [pageText, setPageText] = useState('')
  const [ocrLayout, setOcrLayout] = useState<PdfTextSpan[] | null>(null)
  const [renderError, setRenderError] = useState('')
  const [visible, setVisible] = useState(false)
  const pointerCommit = useRef(0)
  const dragRef = useRef<{
    pointerId: number
    x: number
    y: number
    anchor: number | null
    /** 按下时在页面里的坐标。扫描页按这个栏选，不按字符下标扫过整段 OCR。 */
    ax: number
    ay: number
    moved: boolean
    active: boolean
    /** 触摸长按已经进入选词，松手时不再当成「点开笔记」 */
    longPressed: boolean
    type: string
    timer: number
    /** 拖动过程中最后一次选中的片段。松手点落在空隙里时用它，避免选区被清掉。 */
    held: PdfTextSpan[] | null
  } | null>(null)

  // 页面宽度一律由 scale 决定，不用 CSS max-width 压缩：
  // canvas 被 CSS 缩小时文本层坐标不会跟着缩，划线会整体错位。
  const width = page.width * scale
  const height = page.height * scale

  /** 有原生文本层就用原生的；扫描页用 OCR 文本框生成同构的透明文本层 */
  const renderSpans = useMemo<PdfTextSpan[]>(() => {
    if (spans.length > 0) return spans
    if (ocrLayout && ocrLayout.length > 0) return ocrLayout
    if (!ocrSpans?.length) return []
    let cursor = 0
    return ocrSpans.flatMap((s) => {
      const next = cursor + s.text.length
      const own = cursor
      cursor = next + 1
      if (ocrBlockNeedsSplit(s)) return []
      const span: PdfTextSpan = {
        start: own,
        end: next,
        text: s.text,
        x: s.x * width,
        y: s.y * height,
        width: s.width * width,
        height: s.height * height,
        angle: 0,
        advances: advancesFor(s.text),
        originY: 1,
      }
      return [span]
    })
  }, [spans, ocrSpans, ocrLayout, width, height])

  const pickDrag = useMemo(() => createDragPicker(renderSpans, width), [renderSpans, width])
  const renderText = spans.length > 0 ? pageText : textFromSpans(renderSpans)
  const ocrRef = useRef(ocrSpans)
  ocrRef.current = ocrSpans
  const paintKeyRef = useRef('')
  const pendingDrag = useRef<{ ax: number; ay: number; bx: number; by: number } | null>(null)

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
    const key = `${page.pageNumber}:${scale}`
    if (paintKeyRef.current === key) return
    paintKeyRef.current = key
    let alive = true
    setRenderError('')
    const canvas = canvasRef.current
    if (!canvas) return
    const finish = () => {
      if (!alive || paintKeyRef.current !== key) return
      const blocks = ocrRef.current
      if (!blocks?.some(ocrBlockNeedsSplit)) {
        setOcrLayout(null)
        return
      }
      const ctx = canvas.getContext('2d')
      if (!ctx || canvas.width < 8 || canvas.height < 8) return
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
      const laid = layoutOcrSpans(image.data, canvas.width, canvas.height, blocks, width, height)
      if (alive && paintKeyRef.current === key) setOcrLayout(laid)
    }
    page
      .render(canvas, scale)
      .then(finish)
      .catch((err: unknown) => {
        if (alive) setRenderError(err instanceof Error ? err.message : '页面渲染失败')
      })
    page
      .text(scale)
      .then((text) => {
        if (!alive || paintKeyRef.current !== key) return
        setSpans(text.spans)
        setPageText(text.text)
      })
      .catch(() => {
        if (!alive || paintKeyRef.current !== key) return
        setSpans([])
        setPageText('')
      })
    return () => {
      alive = false
      // 不在这里 cancelRender。选区更新会让父组件重绘，清理函数若取消绘制，
      // 画布会在按下期间被清空，第一次拖动就变成白页并且松手没有选区。
    }
  }, [page, scale, visible, width, height])

  const pageAnns = useMemo(
    () => annotations.filter((a) => a.page === page.pageNumber && (a.pdf_rects?.length || a.end > a.start)),
    [annotations, page.pageNumber],
  )

  const painted = useMemo(() => {
    if (!renderSpans.length || !renderText) return null
    const layers: MarkerLayer[] = []
    for (const ann of pageAnns) {
      const color = ann.color ?? (ann.kind === 'thought' ? 'green' : 'yellow')
      layers.push({ id: ann.id, start: ann.start, end: ann.end, color })
    }
    return paintMarkerLayers(layers, renderSpans, width, height)
  }, [pageAnns, renderSpans, renderText, width, height])

  const searchRects = useMemo(() => {
    if (!searchHighlight) return []
    return lineBandsForRanges(renderSpans, [searchHighlight], width, height)
  }, [searchHighlight, renderSpans, width, height])

  const liveRects =
    selection && selection.page === page.pageNumber ? selection.rects : []

  function clientAnchor(rects: PdfRect[]): PdfSelectionCapture['anchor'] {
    const wrap = wrapRef.current?.getBoundingClientRect()
    if (!wrap || rects.length === 0) {
      const left = wrap?.left ?? 0
      const top = wrap?.top ?? 0
      return { left, top, right: left + 20, bottom: top + 20 }
    }
    let left = Infinity
    let top = Infinity
    let right = -Infinity
    let bottom = -Infinity
    for (const rect of rects) {
      const x = wrap.left + rect.x * wrap.width
      const y = wrap.top + rect.y * wrap.height
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + rect.w * wrap.width)
      bottom = Math.max(bottom, y + rect.h * wrap.height)
    }
    return { left, top, right, bottom }
  }

  const ocrMode = spans.length === 0 && (ocrLayout?.length ?? 0) > 0

  function emitRange(start: number, end: number) {
    const snapped = snapRangeToWords(renderText, start, end)
    if (!snapped) {
      onSelection(null)
      return
    }
    const rects = lineBandsForRanges(renderSpans, [{ start: snapped.start, end: snapped.end }], width, height)
    if (rects.length === 0) return
    const anchor = clientAnchor(rects)
    const quote = renderText.slice(snapped.start, snapped.end).replace(/\s+/g, ' ').trim()
    onSelection({
      page: page.pageNumber,
      start: snapped.start,
      end: snapped.end,
      quote,
      words: snapped.words.map((word) => word.text),
      rects,
      clientX: (anchor.left + anchor.right) / 2,
      clientY: anchor.top,
      anchor,
    })
  }

  function emitPicked(picked: readonly PdfTextSpan[]) {
    if (picked.length === 0) return
    // 只用选中的盒子。按字符下标去画会把同一段 OCR 里的页码和 Unit 标签也涂上。
    const rects = lineBandsForSpans(picked, width, height)
    if (rects.length === 0) return
    // 用盒子上的整词，不用页文本里“中点落在盒子里”的别的词。
    // 否则高亮已经盖住 burn，词表却从后面的粘连串开始。
    // 扫描页的词有时被排进 Unit 栏，选区盒子碰不到。用原来的 OCR 字符串把两段选区之间的词补上。
    const ocrSource = ocrSpans?.length ? ocrSpans.map((block) => block.text).join('\n') : undefined
    const words = wordsInVisualOrder(picked, ocrMode ? ocrSource : undefined)
    const anchor = clientAnchor(rects)
    onSelection({
      page: page.pageNumber,
      start: Math.min(...picked.map((span) => span.start)),
      end: Math.max(...picked.map((span) => span.end)),
      quote: words.join(' '),
      words,
      rects,
      clientX: (anchor.left + anchor.right) / 2,
      clientY: anchor.top,
      anchor,
    })
  }

  /** 扫描页：只选拖动所在栏里的词。选不中时不把已有选区清掉。 */
  function emitOcrDrag(ax: number, ay: number, bx: number, by: number): boolean {
    if (!ocrLayout?.length) {
      pendingDrag.current = { ax, ay, bx, by }
      return false
    }
    const picked = pickDrag(ax, ay, bx, by)
    if (picked.length === 0) return false
    pendingDrag.current = null
    const drag = dragRef.current
    if (drag) drag.held = picked
    emitPicked(picked)
    return true
  }

  useEffect(() => {
    const pending = pendingDrag.current
    if (!pending || !ocrLayout?.length) return
    pendingDrag.current = null
    emitOcrDrag(pending.ax, pending.ay, pending.bx, pending.by)
  }, [ocrLayout])

  function offsetFromClient(clientX: number, clientY: number): number | null {
    const point = pagePointFromClient(clientX, clientY)
    if (!point) return null
    return offsetAtPoint(renderSpans, point.x, point.y)
  }

  function pagePointFromClient(clientX: number, clientY: number): { x: number; y: number } | null {
    const wrap = wrapRef.current
    if (!wrap) return null
    const box = wrap.getBoundingClientRect()
    if (box.width <= 0 || box.height <= 0) return null
    return { x: ((clientX - box.left) / box.width) * width, y: ((clientY - box.top) / box.height) * height }
  }

  function clearDrag() {
    const drag = dragRef.current
    if (drag) window.clearTimeout(drag.timer)
    dragRef.current = null
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    const offset = offsetFromClient(event.clientX, event.clientY)
    const point = pagePointFromClient(event.clientX, event.clientY)
    const touch = event.pointerType === 'touch'
    if (!touch) {
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        /* 鼠标仍可在元素内拖动 */
      }
    }
    const timer = touch
      ? window.setTimeout(() => {
          const drag = dragRef.current
          if (!drag || drag.moved || drag.anchor == null) return
          drag.active = true
          drag.longPressed = true
          if (ocrMode) emitOcrDrag(drag.ax, drag.ay, drag.ax, drag.ay)
          else emitRange(drag.anchor, drag.anchor + 1)
          const wrap = wrapRef.current
          if (wrap) {
            try {
              wrap.setPointerCapture(drag.pointerId)
            } catch {
              /* 长按后捕获失败时，后续移动只要还在页内就能扩展 */
            }
          }
        }, 380)
      : 0
    dragRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      anchor: offset,
      ax: point?.x ?? 0,
      ay: point?.y ?? 0,
      moved: false,
      active: !touch,
      longPressed: false,
      type: event.pointerType,
      timer,
      held: null,
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!drag.moved && dx * dx + dy * dy > 36) {
      drag.moved = true
      if (drag.type === 'touch' && !drag.active) {
        window.clearTimeout(drag.timer)
        return
      }
    }
    if (!drag.active) return
    if (!ocrMode && drag.anchor == null) return
    const point = pagePointFromClient(event.clientX, event.clientY)
    if (ocrMode && point) {
      event.preventDefault()
      emitOcrDrag(drag.ax, drag.ay, point.x, point.y)
      return
    }
    const offset = point ? offsetAtPoint(renderSpans, point.x, point.y) : null
    const anchor = drag.anchor
    if (offset == null || anchor == null) return
    event.preventDefault()
    emitRange(Math.min(anchor, offset), Math.max(anchor, offset) + 1)
  }

  function markerIdAt(clientX: number, clientY: number): string | null {
    if (!painted?.length) return null
    const wrap = wrapRef.current?.getBoundingClientRect()
    if (!wrap || wrap.width <= 0 || wrap.height <= 0) return null
    const x = (clientX - wrap.left) / wrap.width
    const y = (clientY - wrap.top) / wrap.height
    for (let i = painted.length - 1; i >= 0; i -= 1) {
      const rect = painted[i]!.rect
      if (rect.angle) continue
      if (x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h) return painted[i]!.id
    }
    return null
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    clearDrag()
    pointerCommit.current = Date.now()
    if (!drag.moved && !drag.longPressed) {
      const id = markerIdAt(event.clientX, event.clientY)
      const ann = id ? pageAnns.find((item) => item.id === id) : undefined
      if (ann) {
        onAnnotationClick(ann)
        onSelection(null)
        return
      }
    }
    if (drag.anchor == null && !drag.moved) {
      onSelection(null)
      return
    }
    if (drag.type === 'touch' && !drag.active) {
      if (!drag.moved) {
        if (ocrMode) emitOcrDrag(drag.ax, drag.ay, drag.ax, drag.ay)
        else if (drag.anchor != null) emitRange(drag.anchor, drag.anchor + 1)
      }
      return
    }
    if (ocrMode) {
      const point = pagePointFromClient(event.clientX, event.clientY)
      const kept = point ? emitOcrDrag(drag.ax, drag.ay, point.x, point.y) : false
      if (!kept && drag.held) emitPicked(drag.held)
      return
    }
    if (drag.anchor == null) return
    const offset = offsetFromClient(event.clientX, event.clientY) ?? drag.anchor
    emitRange(Math.min(drag.anchor, offset), Math.max(drag.anchor, offset) + 1)
  }

  /** 程序化选区（验收脚本）仍走 DOM Selection，几何改由字形盒重算。 */
  function captureDomSelection() {
    if (Date.now() - pointerCommit.current < 400) return
    const sel = window.getSelection()
    const wrap = wrapRef.current
    if (!sel || sel.isCollapsed || !wrap || sel.rangeCount === 0) {
      // 扫描页的选区由指针几何决定。浏览器在松手时选区是空的，不能把刚画好的横带清掉。
      if (!ocrMode && !(ocrLayout && ocrLayout.length > 0)) onSelection(null)
      return
    }
    const a = spanPoint(sel.anchorNode, sel.anchorOffset)
    const b = spanPoint(sel.focusNode, sel.focusOffset)
    if (!a || !b) return
    const range = resolveSelectionRange(renderSpans, a, b)
    if (!range) return
    emitRange(range.start, range.end)
  }

  function paintStyle(rect: PdfRect, background: string): CSSProperties {
    return {
      ...rectToCss(rect),
      background,
      borderRadius: 2,
      transform: rect.angle ? `rotate(${rect.angle}rad)` : undefined,
      transformOrigin: rect.angle ? `0 ${(rect.originY ?? 1) * 100}%` : undefined,
    }
  }

  const fallbackMarks = painted ? [] : pageAnns.filter((ann) => ann.pdf_rects?.length)

  function fallbackWash(color: ReadingAnnotation['color']): string {
    if (color === 'red' || color === 'yellow' || color === 'blue') {
      const rgb = mixMarkerRgb(color === 'red' ? 1 : 0, color === 'yellow' ? 1 : 0, color === 'blue' ? 1 : 0)
      if (rgb) return markerWash(rgb)
    }
    if (color === 'green') return 'rgba(69, 182, 73, 0.45)'
    if (color === 'orange') return 'rgba(245, 158, 11, 0.45)'
    return markerWash({ r: 255, g: 214, b: 0 })
  }

  return (
    <div
      ref={wrapRef}
      className="pdf-text-layer relative mx-auto mb-4 overflow-hidden bg-white shadow-soft"
      style={{ width: `${width}px`, height: `${height}px` }}
      onMouseUp={captureDomSelection}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={(event) => { if (dragRef.current?.pointerId === event.pointerId) clearDrag() }}
    >
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute inset-0 block"
        style={{ width: '100%', height: '100%', zIndex: 0 }}
      />

      {/* 透明文本层：盒子就是 PDF 字形盒。命中用字形前进宽度，不用浏览器行盒。 */}
      <div
        className="absolute inset-0"
        aria-label={`第 ${page.pageNumber} 页文本层`}
        style={{ zIndex: 1 }}
      >
        {renderSpans.map((s, i) => (
          <span
            key={i}
            data-pdf-span={i}
            className="absolute whitespace-pre"
            style={{
              left: `${s.x}px`,
              top: `${s.y}px`,
              width: `${Math.max(s.width, 0)}px`,
              height: `${Math.max(s.height, 0)}px`,
              overflow: 'hidden',
              fontFamily: 'sans-serif',
              fontSize: `${Math.max(s.height, 1)}px`,
              lineHeight: 1,
              color: 'transparent',
              userSelect: 'none',
              WebkitUserSelect: 'none',
            }}
          >
            {s.text}
          </span>
        ))}
      </div>

      {/* 标记层：红黄蓝叠色后的马克笔罩，无下划线。几何按当前字形盒重算。 */}
      <div className="absolute inset-0" style={{ zIndex: 2 }}>
        {(painted ?? []).map((mark, i) => (
          <button
            key={`${mark.id}-${i}`}
            type="button"
            className="pointer-events-none absolute border-0 bg-transparent p-0"
            style={paintStyle(mark.rect, mark.background)}
            aria-label="查看这条高亮"
            title="查看这条高亮"
          />
        ))}
        {fallbackMarks.flatMap((ann) =>
          (ann.pdf_rects ?? []).map((rect, i) => (
            <button
              key={`${ann.id}-fallback-${i}`}
              type="button"
              className="pointer-events-none absolute border-0 bg-transparent p-0"
              style={paintStyle(rect, fallbackWash(ann.color))}
              aria-label="查看这条高亮"
              title="查看这条高亮"
            />
          )),
        )}
        {searchRects.map((rect, i) => (
          <div
            key={`hit-${i}`}
            className="pointer-events-none absolute rounded-sm bg-accent/40 ring-1 ring-accent"
            style={rectToCss(rect)}
          />
        ))}
        {liveRects.map((rect, i) => (
          <div
            key={`live-${i}`}
            className="pointer-events-none absolute"
            style={paintStyle(rect, SELECTION_WASH)}
          />
        ))}
      </div>

      {renderError && (
        <div className="absolute inset-x-2 bottom-2 flex items-center gap-1 rounded bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
          <AlertCircle className="h-3 w-3" /> {renderError}
        </div>
      )}
      <div className="pointer-events-none absolute right-2 top-2 rounded bg-black/40 px-2 py-0.5 text-[11px] text-white">
        {page.pageNumber}
      </div>
    </div>
  )
}
