/**
 * PDF 选区：按词切分、按字形宽度落矩形、红黄蓝叠色。
 *
 * 选区框不用浏览器 getClientRects()。那是 CSS 字体的行盒，
 * 实测比 PDF 画布上的字形更高、并且整体偏上，下降部还盖不住。
 * 这里的矩形来自文本片段的 PDF 字形盒（位置 / 宽 / 高）。
 */
import type { AnnotationColor } from './types'
import type { PdfRect, PdfTextSpan } from './pdf'

/** 词单位：字母或数字，内部的连字符「-」不切开。其它符号（含空格、撇号）都是分隔。 */
const WORD_UNIT = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu

export interface PdfWordUnit {
  text: string
  start: number
  end: number
}

export interface PdfGlyphWidth {
  unicode: string
  /** 字体设计单位里的前进宽度（标准字体 1000 = 1em） */
  width: number
}

/**
 * 按文本项顺序把字形宽度分回去。
 * 仅当字形串与文本项拼起来完全一致时才采用，否则返回 null，调用方均分宽度。
 * TJ 里的数字调整记在前一个字形上（PDF 规定该数字从当前位置减去）。
 */
export function charWidthsForItems(
  items: readonly { str: string }[],
  glyphs: readonly PdfGlyphWidth[],
): (number[] | null)[] {
  const want = items.map((item) => item.str).join('')
  const got = glyphs.map((glyph) => glyph.unicode).join('')
  if (want !== got) return items.map(() => null)
  let index = 0
  return items.map((item) => {
    const widths: number[] = []
    let rest = item.str
    while (rest.length > 0) {
      const glyph = glyphs[index]
      if (!glyph || !glyph.unicode || !rest.startsWith(glyph.unicode)) return null
      const share = glyph.width / glyph.unicode.length
      for (let i = 0; i < glyph.unicode.length; i += 1) widths.push(share)
      rest = rest.slice(glyph.unicode.length)
      index += 1
    }
    return widths
  })
}

/** 把操作符列表里的 showText 参数收成字形宽度。数字调整并进前一个字形。 */
export function glyphsFromShowTextArgs(args: readonly unknown[]): PdfGlyphWidth[] {
  const out: PdfGlyphWidth[] = []
  for (const entry of args) {
    if (typeof entry === 'number' && Number.isFinite(entry)) {
      const prev = out[out.length - 1]
      if (prev) prev.width += -entry
      continue
    }
    if (!entry || typeof entry !== 'object') continue
    const unicode = (entry as { unicode?: unknown }).unicode
    const width = (entry as { width?: unknown }).width
    if (typeof unicode !== 'string' || unicode.length === 0) continue
    if (typeof width !== 'number' || !Number.isFinite(width)) continue
    out.push({ unicode, width })
  }
  return out
}

/** [start, end) 里碰到的词。端点落在词中间时整词计入。 */
export function wordUnitsInRange(text: string, start: number, end: number): PdfWordUnit[] {
  const lo = Math.max(0, Math.min(start, end))
  const hi = Math.min(text.length, Math.max(start, end))
  if (hi <= lo) return []
  const out: PdfWordUnit[] = []
  for (const match of text.matchAll(WORD_UNIT)) {
    const at = match.index ?? 0
    const wordEnd = at + match[0].length
    if (wordEnd > lo && at < hi) out.push({ text: match[0], start: at, end: wordEnd })
  }
  return out
}

/** 把字符区间扩成整词。没有词时返回 null（不编造选区）。 */
export function snapRangeToWords(
  text: string,
  start: number,
  end: number,
): { start: number; end: number; words: PdfWordUnit[] } | null {
  const words = wordUnitsInRange(text, start, end)
  if (words.length === 0) return null
  return {
    start: words[0]!.start,
    end: words[words.length - 1]!.end,
    words,
  }
}

function containsLocal(span: PdfTextSpan, x: number, y: number): { lx: number } | null {
  const originX = span.x
  const originY = span.y + span.height * span.originY
  const dx = x - originX
  const dy = y - originY
  const cos = Math.cos(-span.angle)
  const sin = Math.sin(-span.angle)
  const lx = dx * cos - dy * sin
  const ly = dx * sin + dy * cos
  const top = -span.originY * span.height
  const localY = ly - top
  if (lx < -0.75 || localY < -0.75 || lx > span.width + 0.75 || localY > span.height + 0.75) return null
  return { lx }
}

/** 页面坐标（片段同一坐标系，左上角为原点）落在哪个字符上。点不在字形盒内则 null。 */
export function offsetAtPoint(spans: readonly PdfTextSpan[], x: number, y: number): number | null {
  let best: { offset: number; area: number } | null = null
  for (const span of spans) {
    if (span.width <= 0 || span.height <= 0 || span.text.length === 0) continue
    const local = containsLocal(span, x, y)
    if (!local) continue
    const frac = Math.min(0.999999, Math.max(0, local.lx / span.width))
    let charIndex = 0
    const bounds = span.advances
    while (charIndex < span.text.length - 1 && (bounds[charIndex + 1] ?? 1) <= frac) charIndex += 1
    const area = span.width * span.height
    if (!best || area < best.area) best = { offset: span.start + charIndex, area }
  }
  return best ? best.offset : null
}

interface GlyphFrag {
  x: number
  y: number
  w: number
  h: number
  angle: number
  originY: number
}

/** 字符区间盖到的字形碎片。pdf.js 经常一字一个文本项，这里先不合并。 */
function glyphFragments(
  spans: readonly PdfTextSpan[],
  ranges: readonly { start: number; end: number }[],
): GlyphFrag[] {
  const out: GlyphFrag[] = []
  for (const range of ranges) {
    if (range.end <= range.start) continue
    for (const span of spans) {
      if (span.end <= range.start || span.start >= range.end) continue
      const from = Math.max(range.start, span.start) - span.start
      const to = Math.min(range.end, span.end) - span.start
      const a0 = span.advances[from] ?? 0
      const a1 = span.advances[to] ?? 1
      const width = span.width * (a1 - a0)
      if (width <= 0.01 || span.height <= 0) continue
      out.push({
        x: span.x + span.width * a0,
        y: span.y,
        w: width,
        h: span.height,
        angle: span.angle || 0,
        originY: span.originY,
      })
    }
  }
  return out
}

function toPdfRect(frag: GlyphFrag, pageWidth: number, pageHeight: number): PdfRect {
  const rect: PdfRect = {
    x: frag.x / pageWidth,
    y: frag.y / pageHeight,
    w: frag.w / pageWidth,
    h: frag.h / pageHeight,
  }
  if (frag.angle) rect.angle = frag.angle
  if (frag.originY !== 1) rect.originY = frag.originY
  return rect
}

/**
 * 同一行的字形碎片收成一条横带：左端是该行选区的第一个字形，右端是最后一个，
 * 字母和词之间的空隙补上。高度仍用该行字形盒，不把两行合成一个大矩形。
 * 旋转文字不并进横带。
 */
export function mergeLineFragments(frags: readonly GlyphFrag[]): GlyphFrag[] {
  const pending = [...frags].sort((a, b) => a.y - b.y || a.x - b.x)
  const bands: GlyphFrag[] = []
  while (pending.length > 0) {
    const seed = pending.shift()!
    if (Math.abs(seed.angle) > 0.02) {
      bands.push(seed)
      continue
    }
    const seedBase = seed.y + seed.h * seed.originY
    const group = [seed]
    for (let i = 0; i < pending.length; ) {
      const frag = pending[i]!
      const base = frag.y + frag.h * frag.originY
      // 用较矮的那个做容差。竖向被撑大的盒子不能把上下几行收成一条。
      const limit = Math.max(1.5, Math.min(seed.h, frag.h) * 0.65)
      if (Math.abs(frag.angle) <= 0.02 && Math.abs(base - seedBase) <= limit) {
        group.push(frag)
        pending.splice(i, 1)
      } else {
        i += 1
      }
    }
    const tallest = group.reduce((a, b) => (a.h >= b.h ? a : b))
    const x = Math.min(...group.map((frag) => frag.x))
    const right = Math.max(...group.map((frag) => frag.x + frag.w))
    bands.push({
      x,
      y: tallest.y,
      w: right - x,
      h: tallest.h,
      angle: 0,
      originY: tallest.originY,
    })
  }
  return bands
}

/** 若干字符区间 → 归一化字形矩形。每个文本项一块，不把同一行连起来。 */
export function rectsCoveringRanges(
  spans: readonly PdfTextSpan[],
  ranges: readonly { start: number; end: number }[],
  pageWidth: number,
  pageHeight: number,
): PdfRect[] {
  if (pageWidth <= 0 || pageHeight <= 0) return []
  return glyphFragments(spans, ranges).map((frag) => toPdfRect(frag, pageWidth, pageHeight))
}

/** 选区和高亮的可见形状：一行一条横带。 */
export function lineBandsForRanges(
  spans: readonly PdfTextSpan[],
  ranges: readonly { start: number; end: number }[],
  pageWidth: number,
  pageHeight: number,
): PdfRect[] {
  if (pageWidth <= 0 || pageHeight <= 0) return []
  return mergeLineFragments(glyphFragments(spans, ranges)).map((frag) => toPdfRect(frag, pageWidth, pageHeight))
}

export interface Rgb {
  r: number
  g: number
  b: number
}

/**
 * 荧光笔颜料，不是屏幕光相加。
 * 黄 + 蓝的中点是绿；再加一笔黄则沿黄→绿的线段靠近黄。
 */
const INK = {
  red: { r: 220, g: 48, b: 48 },
  yellow: { r: 255, g: 214, b: 0 },
  blue: { r: 37, g: 99, b: 235 },
}
const PAIR = {
  redYellow: { r: 245, g: 140, b: 16 },
  yellowBlue: { r: 36, g: 170, b: 52 },
  redBlue: { r: 150, g: 48, b: 186 },
}

function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  }
}

/** wa 份 a 与 wb 份 b。等量时正好落在 mid（黄+蓝 = 绿）。 */
function mixPair(a: Rgb, mid: Rgb, b: Rgb, wa: number, wb: number): Rgb {
  const t = wb / (wa + wb)
  if (t <= 0.5) return lerpRgb(a, mid, t / 0.5)
  return lerpRgb(mid, b, (t - 0.5) / 0.5)
}

/** 红 / 黄 / 蓝的层数。0 层返回 null。同色叠多层仍是该色。 */
export function mixMarkerRgb(red: number, yellow: number, blue: number): Rgb | null {
  const r = Math.max(0, red)
  const y = Math.max(0, yellow)
  const b = Math.max(0, blue)
  if (r + y + b <= 0) return null
  if (y === 0 && b === 0) return INK.red
  if (r === 0 && b === 0) return INK.yellow
  if (r === 0 && y === 0) return INK.blue
  if (r === 0) return mixPair(INK.yellow, PAIR.yellowBlue, INK.blue, y, b)
  if (y === 0) return mixPair(INK.red, PAIR.redBlue, INK.blue, r, b)
  if (b === 0) return mixPair(INK.red, PAIR.redYellow, INK.yellow, r, y)
  const wyb = y * b
  const wry = r * y
  const wrb = r * b
  const cyb = mixPair(INK.yellow, PAIR.yellowBlue, INK.blue, y, b)
  const cry = mixPair(INK.red, PAIR.redYellow, INK.yellow, r, y)
  const crb = mixPair(INK.red, PAIR.redBlue, INK.blue, r, b)
  const weight = wyb + wry + wrb
  return {
    r: Math.round((cyb.r * wyb + cry.r * wry + crb.r * wrb) / weight),
    g: Math.round((cyb.g * wyb + cry.g * wry + crb.g * wrb) / weight),
    b: Math.round((cyb.b * wyb + cry.b * wry + crb.b * wrb) / weight),
  }
}

/** 马克笔罩色：颜料色 + 固定透明度，文字仍可读。不画下划线。 */
export const MARKER_ALPHA = 0.45

export function markerWash(rgb: Rgb, alpha = MARKER_ALPHA): string {
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`
}

/** 旧数据里黄/蓝之外的绿、橙，单独铺一层罩色，不再加下划线。 */
const LEGACY_WASH: Partial<Record<AnnotationColor, string>> = {
  green: 'rgba(69, 182, 73, 0.45)',
  orange: 'rgba(245, 158, 11, 0.45)',
}

export interface MarkerLayer {
  id: string
  start: number
  end: number
  color: AnnotationColor
}

export interface PaintedMarker {
  rect: PdfRect
  background: string
  id: string
}

interface Slice {
  start: number
  end: number
  red: number
  yellow: number
  blue: number
  legacy: AnnotationColor | null
  id: string
}

function sameSlice(a: Slice, b: Slice): boolean {
  return a.red === b.red && a.yellow === b.yellow && a.blue === b.blue && a.legacy === b.legacy && a.id === b.id
}

/**
 * 按字符把重叠的颜色切开再混。
 * 只混红黄蓝；一段里没有这三色时才退回绿/橙旧标记。
 */
export function composeMarkerSlices(layers: readonly MarkerLayer[]): Slice[] {
  const points = new Set<number>()
  for (const layer of layers) {
    if (layer.end > layer.start) {
      points.add(layer.start)
      points.add(layer.end)
    }
  }
  const sorted = [...points].sort((a, b) => a - b)
  const out: Slice[] = []
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const start = sorted[i]!
    const end = sorted[i + 1]!
    const covering = layers.filter((layer) => layer.start <= start && layer.end >= end)
    if (covering.length === 0) continue
    const slice: Slice = {
      start,
      end,
      red: covering.filter((layer) => layer.color === 'red').length,
      yellow: covering.filter((layer) => layer.color === 'yellow').length,
      blue: covering.filter((layer) => layer.color === 'blue').length,
      legacy: null,
      id: covering[covering.length - 1]!.id,
    }
    if (slice.red + slice.yellow + slice.blue === 0) {
      const old = covering.find((layer) => layer.color === 'green' || layer.color === 'orange')
      slice.legacy = old?.color ?? null
      if (!slice.legacy) continue
    }
    const prev = out[out.length - 1]
    if (prev && prev.end === start && sameSlice(prev, slice)) prev.end = end
    else out.push(slice)
  }
  return out
}

/**
 * 上色仍用标注的整段字符区间。
 * 词的切分只留给翻译；若按词拆开再画，逐字母的 PDF 会变成一条条竖条。
 */
export function markerLayersForText(layers: readonly MarkerLayer[]): MarkerLayer[] {
  return layers.filter((layer) => layer.end > layer.start)
}

export function paintMarkerLayers(
  layers: readonly MarkerLayer[],
  spans: readonly PdfTextSpan[],
  pageWidth: number,
  pageHeight: number,
): PaintedMarker[] {
  const slices = composeMarkerSlices(markerLayersForText(layers))
  const painted: PaintedMarker[] = []
  for (const slice of slices) {
    const rgb = mixMarkerRgb(slice.red, slice.yellow, slice.blue)
    const background = rgb ? markerWash(rgb) : slice.legacy ? LEGACY_WASH[slice.legacy] : null
    if (!background) continue
    for (const rect of lineBandsForRanges(spans, [slice], pageWidth, pageHeight)) {
      painted.push({ rect, background, id: slice.id })
    }
  }
  return painted
}

/** 纯色按钮用的颜料色（不透明），与叠色公式的端点一致。 */
export const MARKER_SWATCH: Record<'red' | 'yellow' | 'blue', string> = {
  red: `rgb(${INK.red.r}, ${INK.red.g}, ${INK.red.b})`,
  yellow: `rgb(${INK.yellow.r}, ${INK.yellow.g}, ${INK.yellow.b})`,
  blue: `rgb(${INK.blue.r}, ${INK.blue.g}, ${INK.blue.b})`,
}
