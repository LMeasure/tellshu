/**
 * PDF 阅读的纯领域逻辑（不碰 pdf.js、不碰 DOM、不碰 Dexie）。
 *
 * 设计约束（2026-11-29）：
 * - 原始 PDF 只读：本模块只处理「从原件提取出的文本/坐标」，永不产生写回原件的操作。
 * - 标注独立层：划线矩形是页面容器的归一化坐标（0..1），页面缩放/视口变化后仍可复现。
 * - 不编造：提取不到文本时返回空串，由界面如实显示「该页无可提取文本」。
 */

/** 归一化矩形：相对页面容器宽高的 0..1 比例 */
export interface PdfRect {
  x: number
  y: number
  w: number
  h: number
  /**
   * 绕左基线的旋转弧度。横排为 0 时省略。
   * 矩形本身是旋转前的字形盒，渲染时再绕基线转回去，避免用轴对齐包围盒把选区撑大。
   */
  angle?: number
  /** 基线距矩形顶边的比例（0..1）。省略时按底边为基线。 */
  originY?: number
}

/** pdf.js TextItem 的最小投影，便于脱离 pdf.js 单测 */
export interface PdfTextItem {
  str: string
  /** PDF 用户空间变换矩阵 [a,b,c,d,e,f] */
  transform: [number, number, number, number, number, number]
  /** PDF 用户空间中的文本宽度 */
  width: number
  hasEOL?: boolean
  /**
   * 字体上升部 / 下降部，相对字号的比例（pdf.js text style）。
   * 下降部为负数。缺省时按整字号向上占满（兼容旧夹具）。
   */
  ascent?: number
  descent?: number
  /**
   * 每个 UTF-16 码元的前进宽度，与 `width` 同一单位。
   * 来自 PDF 字形宽度（不是页面字体的 measureText）。长度须等于 `str`。
   */
  charWidths?: readonly number[]
}

/** 文本层里一个可选中片段 */
export interface PdfTextSpan {
  /** 该片段在页文本中的 [start,end) */
  start: number
  end: number
  text: string
  /** 相对页面左上角的 CSS 像素（已乘缩放） */
  x: number
  y: number
  width: number
  height: number
  /** 文字旋转弧度，正常横排为 0 */
  angle: number
  /**
   * 字符边界的累计宽度比例，长度 text.length+1，首 0 尾 1。
   * 选区按它切，而不按浏览器行盒。
   */
  advances: number[]
  /** 基线在片段盒内距顶边的比例 */
  originY: number
}

export interface PdfPageText {
  text: string
  spans: PdfTextSpan[]
}

/** 搜索命中（页码从 1 开始，与用户看到的页码一致） */
export interface PdfSearchHit {
  page: number
  start: number
  end: number
  excerpt: string
}

/** 选区两端在文本层中的位置 */
export interface PdfSelectionPoint {
  spanIndex: number
  offset: number
}

const MAX_SEARCH_HITS = 200

function clampRatio(value: number | undefined, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, n))
}

/** 把每个码元的前进宽度收成 0..1 的边界。缺宽度时均分，仍铺满整段 PDF 宽度。 */
export function advancesFor(text: string, charWidths?: readonly number[]): number[] {
  const n = text.length
  const out = new Array<number>(n + 1)
  out[0] = 0
  if (n === 0) return out
  const usable =
    charWidths && charWidths.length === n ? charWidths.map((w) => (Number.isFinite(w) && w > 0 ? w : 0)) : null
  const sum = usable ? usable.reduce((a, b) => a + b, 0) : 0
  if (!usable || sum <= 0) {
    for (let i = 1; i <= n; i += 1) out[i] = i / n
    return out
  }
  let acc = 0
  for (let i = 0; i < n; i += 1) {
    acc += usable[i] ?? 0
    out[i + 1] = acc / sum
  }
  out[n] = 1
  return out
}

/** 与 pdf.js 的 Util.transform([a,b,c,d,e,f],[a,b,c,d,e,f]) 同语义 */
export function transformMatrix(
  m: readonly number[],
  r: readonly number[],
): [number, number, number, number, number, number] {
  return [
    m[0] * r[0] + m[2] * r[1],
    m[1] * r[0] + m[3] * r[1],
    m[0] * r[2] + m[2] * r[3],
    m[1] * r[2] + m[3] * r[3],
    m[0] * r[4] + m[2] * r[5] + m[4],
    m[1] * r[4] + m[3] * r[5] + m[5],
  ]
}

/**
 * 选区用的字号和宽度。
 * 正常横排里横向、竖向缩放差不多，字号取竖向分量。
 * 有些字体（Type3 的字框，或文本矩阵把竖向单独放大）会让竖向分量比横向大几倍到几十倍，
 * 画布上的字仍按横向 em 画。这时若用竖向分量当高度，一个词宽的盒子会从基线向上撑满整页，
 * 看起来就是一条竖带穿过每一行。高度改跟横向 em，宽度仍用视口缩放，不跟着缩。
 */
function glyphBox(
  item: PdfTextItem,
  tx: readonly number[],
): { fontHeight: number; width: number } {
  const horiz = Math.hypot(tx[0] ?? 0, tx[1] ?? 0)
  const vert = Math.hypot(tx[2] ?? 0, tx[3] ?? 0)
  const rawHoriz = Math.hypot(item.transform[0], item.transform[1])
  const rawVert = Math.hypot(item.transform[2], item.transform[3])
  const baseRaw = rawVert > 0.01 ? rawVert : rawHoriz > 0.01 ? rawHoriz : 1
  const baseScaled = rawVert > 0.01 ? vert : horiz
  const viewportScale = baseScaled > 0 ? baseScaled / baseRaw : 1
  const width = Math.abs(item.width * viewportScale)
  let fontHeight = vert > 0.01 ? vert : horiz
  if (horiz > 0.5 && fontHeight > horiz * 2.5) fontHeight = horiz
  return { fontHeight: Math.max(fontHeight, 0.01), width }
}

/**
 * 把 pdf.js 提取的文本项变成「页文本 + 可定位片段」。
 *
 * `viewportTransform` 由调用方给出（pdf.js 的 viewport.transform）：
 * `[scale,0,0,-scale,0,pageHeight*scale]`。传进来而不是在此构造，
 * 是为了让本函数保持纯函数、可单测。
 */
export function buildPageText(
  items: readonly PdfTextItem[],
  viewportTransform: readonly number[],
): PdfPageText {
  let text = ''
  const spans: PdfTextSpan[] = []
  let prevRight: number | null = null
  let prevFontHeight = 0

  for (const item of items) {
    if (!item.str) {
      if (item.hasEOL) text += '\n'
      continue
    }
    const tx = transformMatrix(viewportTransform, item.transform)
    const { fontHeight, width } = glyphBox(item, tx)
    // 与 pdf.js TextLayer 一致：旋转角取 atan2(tx[1], tx[0])。
    // 用 tx[3]/tx[2] 会把正常横排误判成 -90°，选区框会整块歪掉。
    const angle = Math.atan2(tx[1], tx[0])
    // 字形盒用 PDF 字体的 ascent/descent，而不是 CSS 行盒。
    // 实测浏览器对 31px 字号的选区行盒高约 35px，并且比画布上的字形高出约 11px，
    // 下降部（y/g/p）又盖不住。ascent=0.718、descent=-0.207 时顶边与墨迹对齐。
    const ascent = clampRatio(item.ascent, 1, 0.2, 1.25)
    const descent = clampRatio(item.descent, 0, -1, 0)
    const boxHeight = Math.max(0.01, (ascent - descent) * fontHeight)
    const top = tx[5] - ascent * fontHeight

    if (
      prevRight !== null &&
      !/\s$/.test(text) &&
      !/^\s/.test(item.str) &&
      tx[4] - prevRight > Math.max(prevFontHeight, fontHeight) * 0.22
    ) {
      text += ' '
    }

    const start = text.length
    text += item.str
    spans.push({
      start,
      end: text.length,
      text: item.str,
      x: tx[4],
      y: top,
      width,
      height: boxHeight,
      angle,
      advances: advancesFor(item.str, item.charWidths),
      originY: boxHeight > 0 ? (ascent * fontHeight) / boxHeight : 1,
    })
    prevRight = tx[4] + width
    prevFontHeight = fontHeight
    if (item.hasEOL) text += '\n'
  }

  return { text, spans }
}

/** 大小写不敏感的全文检索；空查询返回空数组，不返回假结果。 */
export function searchPages(pages: readonly string[], query: string): PdfSearchHit[] {
  const q = query.trim().toLocaleLowerCase()
  if (!q) return []
  const hits: PdfSearchHit[] = []
  for (let p = 0; p < pages.length && hits.length < MAX_SEARCH_HITS; p += 1) {
    const raw = pages[p] ?? ''
    const lower = raw.toLocaleLowerCase()
    let from = 0
    while (from <= lower.length - q.length) {
      const at = lower.indexOf(q, from)
      if (at < 0) break
      const end = at + q.length
      const excerptStart = Math.max(0, at - 40)
      const excerptEnd = Math.min(raw.length, end + 40)
      hits.push({
        page: p + 1,
        start: at,
        end,
        excerpt: `${excerptStart > 0 ? '…' : ''}${raw.slice(excerptStart, excerptEnd)}${
          excerptEnd < raw.length ? '…' : ''
        }`,
      })
      from = end
      if (hits.length >= MAX_SEARCH_HITS) break
    }
  }
  return hits
}

/** 按句子/换行边界切分翻译请求，单块不超过 maxChars（后端 q 上限 5000）。 */
export function chunkForTranslation(text: string, maxChars = 3000): string[] {
  const clean = text.trim()
  if (!clean) return []
  if (clean.length <= maxChars) return [clean]

  const out: string[] = []
  let buf = ''
  const flush = () => {
    if (buf.trim()) out.push(buf.trim())
    buf = ''
  }
  for (const token of clean.split(/(?<=[.!?。！？\n])\s*/u)) {
    if (token.length > maxChars) {
      flush()
      for (let i = 0; i < token.length; i += maxChars) out.push(token.slice(i, i + maxChars))
      continue
    }
    if (buf.length + token.length > maxChars) flush()
    buf += (buf ? ' ' : '') + token
  }
  flush()
  return out
}

/**
 * 把浏览器 Selection 的 client rects 转成归一化矩形。
 * 只在 0..1 内保留有面积的矩形；容器尺寸为 0 时返回空（不编造坐标）。
 */
export function normalizeRects(
  rects: readonly { left: number; top: number; right: number; bottom: number }[],
  container: { left: number; top: number; width: number; height: number },
): PdfRect[] {
  if (container.width <= 0 || container.height <= 0) return []
  const out: PdfRect[] = []
  for (const r of rects) {
    const x = (r.left - container.left) / container.width
    const y = (r.top - container.top) / container.height
    const w = (r.right - r.left) / container.width
    const h = (r.bottom - r.top) / container.height
    const x1 = Math.max(0, Math.min(1, x))
    const y1 = Math.max(0, Math.min(1, y))
    const x2 = Math.max(0, Math.min(1, x + w))
    const y2 = Math.max(0, Math.min(1, y + h))
    if (x2 - x1 > 0.0005 && y2 - y1 > 0.0005) {
      out.push({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 })
    }
  }
  return out
}

/** 归一化矩形 → CSS 百分比定位，供标注层渲染 */
export function rectToCss(rect: PdfRect): {
  left: string
  top: string
  width: string
  height: string
} {
  return {
    left: `${rect.x * 100}%`,
    top: `${rect.y * 100}%`,
    width: `${rect.w * 100}%`,
    height: `${rect.h * 100}%`,
  }
}

/** 选区两端（可能反向拖动）→ 页文本内的有序 [start,end) */
export function resolveSelectionRange(
  spans: readonly PdfTextSpan[],
  anchor: PdfSelectionPoint,
  focus: PdfSelectionPoint,
): { start: number; end: number } | null {
  const a = spans[anchor.spanIndex]
  const b = spans[focus.spanIndex]
  if (!a || !b) return null
  const pa = a.start + Math.max(0, Math.min(a.text.length, anchor.offset))
  const pb = b.start + Math.max(0, Math.min(b.text.length, focus.offset))
  if (pa === pb) return null
  return { start: Math.min(pa, pb), end: Math.max(pa, pb) }
}

/** 按字符区间找覆盖到的片段下标（搜索命中定位用） */
export function spansInRange(
  spans: readonly PdfTextSpan[],
  start: number,
  end: number,
): number[] {
  const out: number[] = []
  for (let i = 0; i < spans.length; i += 1) {
    const s = spans[i]!
    if (s.end > start && s.start < end) out.push(i)
  }
  return out
}

/** 搜索索引的文本来源：提取 / OCR / 两者混合 */
export type PdfTextSource = 'extracted' | 'ocr' | 'mixed'

/**
 * 合并原件内嵌文本与 OCR 回退文本，作为「搜索索引」使用。
 * 原件内嵌文本优先；只有空页才用 OCR 结果补位。
 * 返回的 source 必须在 UI 如实显示 —— OCR 文本不是原件内嵌文字。
 */
export function effectivePdfPages(
  pages: readonly string[],
  ocrPages?: readonly string[],
): { texts: string[]; source: PdfTextSource } {
  const texts = pages.map((page, i) => {
    if (page && page.trim()) return page
    const ocr = ocrPages?.[i]
    return ocr && ocr.trim() ? ocr : ''
  })
  const anyExtracted = pages.some((p) => Boolean(p?.trim()))
  const anyOcrUsed = texts.some((t, i) => Boolean(t) && !pages[i]?.trim())
  const source: PdfTextSource = anyOcrUsed ? (anyExtracted ? 'mixed' : 'ocr') : 'extracted'
  return { texts, source }
}

/** 原文件只读的诚实提示：提取文本为 0 时不显示空白，由 UI 走此文案。 */
export const PDF_NO_TEXT_MESSAGE = '该页无可提取文本（扫描版图片 PDF；导入时会自动 OCR 识别）'
