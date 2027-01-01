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
    const ordered = [...group].sort((a, b) => a.x - b.x)
    const heights = ordered.map((frag) => frag.h).sort((a, b) => a - b)
    const medH = heights[heights.length >> 1] ?? 12
    // 词间空隙要补上。目录右边的页码和单词之间是一整列空白，不能连成一条。
    const columnGap = Math.max(36, medH * 3.2)
    let run: GlyphFrag[] = []
    const flush = () => {
      if (run.length === 0) return
      const tallest = run.reduce((a, b) => (a.h >= b.h ? a : b))
      const x = Math.min(...run.map((frag) => frag.x))
      const right = Math.max(...run.map((frag) => frag.x + frag.w))
      bands.push({
        x,
        y: tallest.y,
        w: right - x,
        h: tallest.h,
        angle: 0,
        originY: tallest.originY,
      })
      run = []
    }
    for (const frag of ordered) {
      if (run.length > 0) {
        const prev = run[run.length - 1]!
        if (frag.x - (prev.x + prev.w) > columnGap) flush()
      }
      run.push(frag)
    }
    flush()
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

/**
 * 只画这几个片段。同一行从最左画到最右，行内的空洞补上。
 * 不按字符下标把页码或 Unit 标签再加进来。
 */
export function lineBandsForSpans(
  spans: readonly PdfTextSpan[],
  pageWidth: number,
  pageHeight: number,
): PdfRect[] {
  if (pageWidth <= 0 || pageHeight <= 0 || spans.length === 0) return []
  const pending = spans.map((span) => ({
    x: span.x,
    y: span.y,
    w: span.width,
    h: span.height,
    angle: span.angle || 0,
    originY: span.originY,
  }))
  pending.sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2))
  const groups: GlyphFrag[][] = []
  for (const frag of pending) {
    const cy = frag.y + frag.h / 2
    const group = groups.find((items) => {
      const seed = items[0]!
      const seedCy = seed.y + seed.h / 2
      return Math.abs(cy - seedCy) <= Math.max(4, Math.min(frag.h, seed.h) * 0.8)
    })
    if (group) group.push(frag)
    else groups.push([frag])
  }
  const heights = pending.map((frag) => frag.h).sort((a, b) => a - b)
  const medH = heights[heights.length >> 1] ?? 14
  // 用实际画出来的横带（中位 y、中位高），不用碎片外接矩形。外接矩形会压进下一行，空带就漏过去。
  const bounds = groups.map(drawnBounds)
  const topBound = bounds.reduce((min, box) => Math.min(min, box.top), Infinity)
  const kept = groups.filter((group, index) => {
    const box = bounds[index]!
    // 起点那一行即使只选到一个词也要画，不能因为下一行更宽就丢掉。
    if (Math.abs(box.top - topBound) <= 1 && box.w >= Math.max(8, medH * 0.8)) return true
    return !isGapMark(box, bounds, medH)
  })
  const rowLeft = (group: readonly GlyphFrag[]) => Math.min(...group.map((frag) => frag.x))
  const rowTop = (group: readonly GlyphFrag[]) => Math.min(...group.map((frag) => frag.y))
  const textGroups = kept.filter((group) => isTextLineBox(drawnBounds(group), medH))
  const lefts = textGroups.map(rowLeft).sort((a, b) => a - b)
  const columnLeft = lefts[lefts.length >> 1] ?? 0
  const topMost = textGroups.reduce((min, group) => Math.min(min, rowTop(group)), Infinity)
  const alignTol = Math.max(6, medH * 0.35)
  return kept.map((group) => {
    const hs = group.map((frag) => frag.h).sort((a, b) => a - b)
    const h = hs[hs.length >> 1] ?? group[0]!.h
    const ys = group.map((frag) => frag.y).sort((a, b) => a - b)
    const y = ys[ys.length >> 1] ?? group[0]!.y
    let x = rowLeft(group)
    const box = drawnBounds(group)
    const isTopLine = Number.isFinite(topMost) && Math.abs(rowTop(group) - topMost) <= Math.max(4, medH * 0.6)
    // 只把真正的文字行补到单词栏左缘，盖住 100% 时从 airport 才开始的 airplane。
    // 行与行之间的碎块不补，否则会在 active、electricity 上方拉出一条空带。
    if (
      textGroups.length >= 3 &&
      isTextLineBox(box, medH) &&
      !isTopLine &&
      x > columnLeft + alignTol
    ) {
      x = columnLeft
    }
    const right = Math.max(...group.map((frag) => frag.x + frag.w))
    return toPdfRect({ x, y, w: Math.max(0, right - x), h, angle: 0, originY: 1 }, pageWidth, pageHeight)
  })
}

function drawnBounds(group: readonly GlyphFrag[]): {
  x: number
  right: number
  top: number
  bottom: number
  w: number
  h: number
  ink: number
} {
  const hs = group.map((frag) => frag.h).sort((a, b) => a - b)
  const h = hs[hs.length >> 1] ?? group[0]!.h
  const ys = group.map((frag) => frag.y).sort((a, b) => a - b)
  const top = ys[ys.length >> 1] ?? group[0]!.y
  const x = Math.min(...group.map((frag) => frag.x))
  const right = Math.max(...group.map((frag) => frag.x + frag.w))
  const ink = group.reduce((sum, frag) => sum + frag.w, 0)
  return { x, right, top, bottom: top + h, w: right - x, h, ink }
}

function isTextLineBox(box: { w: number; h: number; ink?: number }, medH: number): boolean {
  const ink = box.ink ?? box.w
  // 空隙里 stage/unique 那种小点，外接宽度很大，但墨迹只占一成。不能当成文字行再向左补齐。
  return box.w >= medH * 3 && ink >= box.w * 0.45 && box.h >= medH * 0.55 && box.h <= medH * 2
}

/** 贴在更宽的文字行上、或落在行距和最后一行下面的盒子。不单独画出来。 */
function isGapMark(
  box: { x: number; right: number; top: number; bottom: number; w: number; h: number },
  boxes: readonly { x: number; right: number; top: number; bottom: number; w: number; h: number }[],
  medH: number,
): boolean {
  const lines = boxes.filter(
    (line) => line !== box && line.w >= medH * 4 && line.h >= medH * 0.55 && line.h <= medH * 2.4,
  )
  if (lines.length === 0) return false
  // 贴着更宽行的窄带不画。上方那条用这一页量到的空隙：大约 0.4 行高，
  // 比 stress, suddenly, topic 到下一行的空隙（大约 0.7 行高）更近。
  const stick = Math.max(2, medH * 0.22)
  const above = Math.max(stick, medH * 0.55)
  for (const line of lines) {
    if (line.w < box.w * 1.7) continue
    const overlap = Math.min(box.right, line.right) - Math.max(box.x, line.x)
    if (overlap < box.w * 0.6) continue
    if (box.bottom <= line.top + 1) {
      const gap = line.top - box.bottom
      if (gap >= 0 && gap <= above) return true
    }
    const gap = box.top >= line.bottom ? box.top - line.bottom : line.top >= box.bottom ? line.top - box.bottom : -1
    // 贴在上一行底下、墨迹是满的短行是 social, tear，不是空隙碎块。
    if (gap >= 0 && gap <= stick && !isTextLineBox(box, medH)) return true
  }
  const cy = (box.top + box.bottom) / 2
  const onLine = lines.some((line) => cy >= line.top && cy <= line.bottom)
  const lowestLine = lines.reduce((a, b) => (a.bottom > b.bottom ? a : b))
  // 贴在最后一行底下的窄块不画。隔开一行行距的短选区仍要画，否则下一行只选到一个词时横带会消失。
  if (cy > lowestLine.bottom && box.w < lowestLine.w * 0.55 && box.top <= lowestLine.bottom + Math.max(3, medH * 0.45)) return true
  if (isTextLineBox(box, medH) && box.w >= medH * 4) return false
  // 下一行只选中一个词时，盒子比整行窄，但和上一行隔着正常行距。
  if (!onLine && box.h >= medH * 0.7 && box.w >= medH * 1.4) {
    const prev = lines.filter((line) => line.bottom <= box.top + 1).sort((a, b) => b.bottom - a.bottom)[0]
    if (prev && box.top - prev.bottom >= medH * 0.7) return false
  }
  return !onLine
}

interface SpanRun {
  spans: PdfTextSpan[]
  left: number
  right: number
  top: number
  bottom: number
  col: number
}

function groupSpanLines(spans: readonly PdfTextSpan[]): PdfTextSpan[][] {
  const pending = [...spans].sort((a, b) => a.y - b.y || a.x - b.x)
  const lines: PdfTextSpan[][] = []
  while (pending.length > 0) {
    const seed = pending.shift()!
    const seedBase = seed.y + seed.height * (seed.originY || 1)
    const group = [seed]
    for (let i = 0; i < pending.length; ) {
      const span = pending[i]!
      const base = span.y + span.height * (span.originY || 1)
      const limit = Math.max(1.5, Math.min(seed.height, span.height) * 0.65)
      if (Math.abs(span.angle || 0) <= 0.02 && Math.abs(base - seedBase) <= limit) {
        group.push(span)
        pending.splice(i, 1)
      } else i += 1
    }
    lines.push(group)
  }
  return lines
}

function spanTextScore(text: string): number {
  const raw = text.trim()
  if (!raw) return 0
  const letters = raw.replace(/[^A-Za-z\u00C0-\u024F]/g, '').length
  const words = raw.split(/\s+/).filter(Boolean).length
  return letters * 3 + words * 2 + (raw.length >= 3 ? 4 : 0)
}

function sameBox(a: PdfTextSpan, b: PdfTextSpan): boolean {
  return (
    Math.abs(a.x - b.x) <= 1.2 &&
    Math.abs(a.y - b.y) <= 1.2 &&
    Math.abs(a.width - b.width) <= 1.2 &&
    Math.abs(a.height - b.height) <= 1.2
  )
}

/**
 * 同一位置只叠了两套盒子时，留更像印出来的词的那一套。
 * 目录页 100% 会把许多词堆在同一个窄盒子里，那种不能收成一个。
 */
export function dedupeOverlappingSpans(spans: readonly PdfTextSpan[]): PdfTextSpan[] {
  const groups: PdfTextSpan[][] = []
  for (const span of spans) {
    const group = groups.find((items) => sameBox(items[0]!, span))
    if (group) group.push(span)
    else groups.push([span])
  }
  const out: PdfTextSpan[] = []
  for (const group of groups) {
    if (group.length === 1) {
      out.push(group[0]!)
      continue
    }
    const texts = group.filter((span) => span.text.trim())
    const weak = (text: string) => {
      const raw = text.trim()
      return !raw || raw.length <= 2 || spanTextScore(raw) < 12
    }
    if (texts.length <= 1) {
      const best = [...group].sort((a, b) => spanTextScore(b.text) - spanTextScore(a.text))[0]!
      out.push(best)
      continue
    }
    if (group.length === 2 && weak(group[0]!.text) !== weak(group[1]!.text)) {
      out.push(weak(group[0]!.text) ? group[1]! : group[0]!)
      continue
    }
    out.push(...group)
  }
  return out
}

/** 同一行里隔得很开的几段是不同的栏（单词列、页码列）。 */
function runsOnLines(lines: readonly PdfTextSpan[][], pageWidth: number): SpanRun[] {
  // 目录行里词与词之间可以空出一大截，空盒子还在。栏缝仍按页宽，避免把一行拆成两栏。
  const gap = Math.max(36, pageWidth * 0.04)
  const runs: SpanRun[] = []
  for (const line of lines) {
    const ordered = [...line].sort((a, b) => a.x - b.x)
    let cur: PdfTextSpan[] = []
    const flush = () => {
      if (cur.length === 0) return
      runs.push({
        spans: cur,
        left: Math.min(...cur.map((span) => span.x)),
        right: Math.max(...cur.map((span) => span.x + span.width)),
        top: Math.min(...cur.map((span) => span.y)),
        bottom: Math.max(...cur.map((span) => span.y + span.height)),
        col: -1,
      })
      cur = []
    }
    for (const span of ordered) {
      if (cur.length > 0) {
        const prev = cur[cur.length - 1]!
        if (span.x - (prev.x + prev.width) > gap) flush()
      }
      cur.push(span)
    }
    flush()
  }
  // 黄框和右侧练习栏在 100% 时缝比页宽栏缝更窄。一行里最大的缝够宽就拆开。
  const splitRuns: SpanRun[] = []
  for (const run of runs) {
    const ordered = [...run.spans].sort((a, b) => a.x - b.x)
    const medH = ordered.map((span) => span.height).sort((a, b) => a - b)[ordered.length >> 1] ?? 12
    let cut = -1
    let widest = Math.max(22, medH * 2.8)
    for (let i = 1; i < ordered.length; i += 1) {
      const hole = ordered[i]!.x - (ordered[i - 1]!.x + ordered[i - 1]!.width)
      if (hole > widest && ordered[i]!.x > pageWidth * 0.62) {
        widest = hole
        cut = i
      }
    }
    if (cut < 0) {
      splitRuns.push(run)
      continue
    }
    for (const part of [ordered.slice(0, cut), ordered.slice(cut)]) {
      if (part.length === 0) continue
      splitRuns.push({
        spans: part,
        left: Math.min(...part.map((span) => span.x)),
        right: Math.max(...part.map((span) => span.x + span.width)),
        top: Math.min(...part.map((span) => span.y)),
        bottom: Math.max(...part.map((span) => span.y + span.height)),
        col: -1,
      })
    }
  }
  runs.length = 0
  runs.push(...splitRuns)
  const cols: { left: number; right: number }[] = []
  for (const run of [...runs].sort((a, b) => a.left - b.left || a.top - b.top)) {
    let best = -1
    let bestOverlap = 0
    for (let i = 0; i < cols.length; i += 1) {
      const col = cols[i]!
      const overlap = Math.min(run.right, col.right) - Math.max(run.left, col.left)
      if (overlap > bestOverlap) {
        bestOverlap = overlap
        best = i
      }
    }
    const narrowInside =
      best >= 0 &&
      run.right - run.left < 10 &&
      run.left >= cols[best]!.left - 6 &&
      run.right <= cols[best]!.right + 6
    if (best >= 0 && (bestOverlap > 8 || narrowInside)) {
      run.col = best
      cols[best]!.left = Math.min(cols[best]!.left, run.left)
      cols[best]!.right = Math.max(cols[best]!.right, run.right)
    } else {
      run.col = cols.length
      cols.push({ left: run.left, right: run.right })
    }
  }
  return runs
}

function isPageNumberText(text: string): boolean {
  return /^\s*\d{1,3}\s*$/.test(text)
}

function isUnitLabelText(text: string): boolean {
  const raw = text.trim()
  // Unit1、Unit12，以及「Unit 10」拆开后的 Unit，是左侧标签。
  // Unit 9 词表里的 unit 是小写单词，要留下来。
  if (/^unit\d+$/i.test(raw)) return true
  return raw === 'Unit'
}

/** 锚点所在的那一截：遇到页码或 Unit 标签就停，避免整行被收成一栏。 */
function columnSlice(line: readonly PdfTextSpan[], x: number): PdfTextSpan[] {
  const ordered = [...line].sort((a, b) => a.x - b.x)
  if (ordered.length === 0) return []
  const heights = ordered.map((span) => span.height).sort((a, b) => a - b)
  const medH = heights[heights.length >> 1] ?? 14
  const gap = Math.max(22, medH * 2.2)
  let idx = ordered.findIndex((span) => x >= span.x - 4 && x <= span.x + span.width + 4)
  if (idx < 0) {
    let best = 0
    let bestDx = Infinity
    ordered.forEach((span, i) => {
      const dx = Math.abs(span.x + span.width / 2 - x)
      if (dx < bestDx) {
        bestDx = dx
        best = i
      }
    })
    idx = best
  }
  let lo = idx
  let hi = idx
  while (lo > 0) {
    const prev = ordered[lo - 1]!
    const cur = ordered[lo]!
    const hole = cur.x - (prev.x + prev.width)
    if (hole > gap || isUnitLabelText(prev.text) || isPageNumberText(prev.text)) break
    lo -= 1
  }
  while (hi < ordered.length - 1) {
    const cur = ordered[hi]!
    const next = ordered[hi + 1]!
    const hole = next.x - (cur.x + cur.width)
    if (hole > gap || isPageNumberText(next.text) || isUnitLabelText(next.text)) break
    hi += 1
  }
  return ordered.slice(lo, hi + 1)
}

function runAtPoint(runs: readonly SpanRun[], x: number, y: number): SpanRun | null {
  const padX = (run: SpanRun) => Math.max(10, (run.bottom - run.top) * 0.9)
  const leftReach = (run: SpanRun) => Math.max(padX(run), (run.bottom - run.top) * 2.8)
  const padY = (run: SpanRun) => Math.max(10, (run.bottom - run.top) * 0.7)
  const hitX = (run: SpanRun) => x >= run.left - (x < run.left ? leftReach(run) : padX(run)) && x <= run.right + padX(run)
  const boxDy = (run: SpanRun) => (y < run.top ? run.top - y : y > run.bottom ? y - run.bottom : 0)
  const inside = runs
    .filter((run) => hitX(run) && y >= run.top - padY(run) && y <= run.bottom + padY(run))
    .sort((a, b) => boxDy(a) - boxDy(b) || Math.abs(runCenterY(a) - y) - Math.abs(runCenterY(b) - y))[0]
  if (inside) return inside
  let nearest: SpanRun | null = null
  let best = Infinity
  for (const run of runs) {
    if (!hitX(run)) continue
    const dy = boxDy(run)
    const limit = Math.max(12, (run.bottom - run.top) * 1.15)
    if (dy <= limit && dy < best) {
      best = dy
      nearest = run
    }
  }
  return nearest
}

function runCenterY(run: SpanRun): number {
  return (run.top + run.bottom) / 2
}

/**
 * 扫描页按拖动的栏选词，不按 OCR 字符串里两个下标之间的全部字符。
 * 起点和终点在同一栏时，不把另一栏（页码）卷进来。
 * 第一行从起点选到该栏行尾，中间行选整栏，最后一行选到终点。
 */
export function pickSpansForDrag(
  spans: readonly PdfTextSpan[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
  pageWidth: number,
): PdfTextSpan[] {
  if (spans.length === 0 || pageWidth <= 0) return []
  const unique = dedupeOverlappingSpans(spans)
  const runs = runsOnLines(groupSpanLines(unique), pageWidth)
  const anchor = runAtPoint(runs, ax, ay)
  if (!anchor) return []
  const focus = runAtPoint(runs, bx, by)
  const columns = new Set<number>([anchor.col])
  if (focus && focus.col !== anchor.col) columns.add(focus.col)
  const upper = ay <= by ? { x: ax, y: ay } : { x: bx, y: by }
  const lower = ay <= by ? { x: bx, y: by } : { x: ax, y: ay }
  const medAll = medSpanHeight(unique)
  const horiz = Math.abs(ay - by) <= Math.max(6, medAll * 0.7)
  const chosen = runs.filter((run) => {
    if (!columns.has(run.col)) return false
    if (horiz) {
      const lineTop = anchor.top
      return columns.has(run.col) && Math.abs(run.top - lineTop) < Math.max(4, medAll * 0.45)
    }
    if (run === anchor || run === focus) return true
    const cy = runCenterY(run)
    const slack = Math.max(6, (run.bottom - run.top) * 0.45)
    return cy >= upper.y - slack && cy <= lower.y + slack
  })
  if (chosen.length === 0) return []
  const focusRun = focus ?? anchor
  const firstTop = Math.min(anchor.top, focusRun.top)
  const lastTop = Math.max(anchor.top, focusRun.top)
  const sameLine = horiz || Math.abs(firstTop - lastTop) < Math.max(4, medAll * 0.45)
  // 用锚点所在的那一行。只按 y 去找会命中同一高度上的左栏，黄框里的词就被栏宽裁掉。
  const slice = columnSlice(anchor.spans, ax)
  const colLeft = Math.min(...slice.map((span) => span.x))
  const colRight = Math.max(...slice.map((span) => span.x + span.width))
  const selected: PdfTextSpan[] = []
  for (const run of chosen) {
    const isFirst = Math.abs(run.top - firstTop) < Math.max(4, medAll * 0.45)
    const isLast = Math.abs(run.top - lastTop) < Math.max(4, medAll * 0.45)
    for (const span of run.spans) {
      const center = span.x + span.width / 2
      if (center < colLeft - 8 || center > colRight + 8) continue
      if (isPageNumberText(span.text) || isUnitLabelText(span.text)) continue
      const right = span.x + span.width
      if (sameLine && isFirst) {
        const lo = Math.min(upper.x, lower.x)
        const hi = Math.max(upper.x, lower.x)
        if (right >= lo - 1 && span.x <= hi + 1) selected.push(span)
      } else if (isFirst && !isLast) {
        // 往下拖时第一行停在指针的横向位置，不吸到行尾。
        const hi = Math.max(upper.x, lower.x)
        if (right >= upper.x - 1 && span.x <= hi + 1) selected.push(span)
      } else if (isLast && !isFirst) {
        if (span.x <= lower.x + 1) selected.push(span)
      } else {
        selected.push(span)
      }
    }
  }
  const medH = medSpanHeight(selected)
  const dragLo = Math.min(ax, bx)
  const dragHi = Math.max(ax, bx)
  const grown = absorbAdjacentWords(
    absorbLeadingLetters(selected, unique, medH, upper.x, upper.y),
    unique,
    medH,
    upper.x,
    upper.y,
    sameLine ? dragLo : undefined,
    sameLine ? dragHi : lower.x,
  )
  const clipped = clipAnchorLineToPrintedWord(
    clipFirstLineToAnchor(grown, upper.x, upper.y),
    unique,
    upper.x,
    upper.y,
    medH,
  )
  const kept = clipPastUnitLabels(clipped, unique, medH)
  if (kept.length > 0 || !sameLine) return kept
  // 从行首左侧空白起拖时，指针还没进第一个词，也要把这个词选上。
  const line = anchor.spans
    .filter((span) => !isPageNumberText(span.text) && !isUnitLabelText(span.text) && span.text.trim())
    .sort((a, b) => a.x - b.x)
  const first = line[0]
  if (!first) return kept
  const hi = Math.max(ax, bx)
  const reach = Math.max(18, first.height * 2.8)
  if (hi >= first.x - 1 && Math.min(ax, bx) <= first.x + first.width && Math.min(ax, bx) >= first.x - reach) return [first]
  return kept
}

/** 起点落在盒子中段时，横带从该词的词首开始，不把盒子左缘已经吃进的上一个词涂上。 */
function clipFirstLineToAnchor(selected: PdfTextSpan[], anchorX: number, anchorY: number): PdfTextSpan[] {
  return selected.map((span) => {
    if (anchorY < span.y - 4 || anchorY > span.y + span.height + 4) return span
    // 单个词的盒子不再从中间裁开。100% 的 The 被裁掉一半后，高亮只剩左半边。
    if (!/[\s,]/.test(span.text) && tokensOfSpan(span.text).length <= 1) return span
    if (anchorX <= span.x + 1 || anchorX >= span.x + span.width - 1) return span
    const rel = (anchorX - span.x) / span.width
    let idx = span.text.length - 1
    for (let i = 0; i < span.text.length; i += 1) {
      const right = span.advances[i + 1] ?? 1
      if (rel < right) {
        idx = i
        break
      }
    }
    let start = idx
    while (start > 0 && isSpanWordChar(span.text[start - 1]!)) start -= 1
    while (start < span.text.length && !isSpanWordChar(span.text[start]!)) start += 1
    if (start <= 0 || start >= span.text.length) return span
    const cut = span.advances[start] ?? start / span.text.length
    if (cut <= 0.02 || cut >= 0.98) return span
    const scale = 1 - cut
    return {
      ...span,
      text: span.text.slice(start),
      start: span.start + start,
      end: span.end,
      x: span.x + span.width * cut,
      width: span.width * scale,
      advances: span.advances.slice(start).map((value) => (value - cut) / scale),
    }
  })
}

function isSpanWordChar(ch: string): boolean {
  return /[A-Za-z0-9'’-]/u.test(ch)
}

function tokensOfSpan(text: string): string[] {
  return text.split(/[^A-Za-z0-9'’-]+/u).filter(Boolean)
}

/**
 * 起点落在粘连盒子里时，OCR 串往往没有空格。按印出的词和字宽把左缘收到该词词首。
 * 字宽按放大图上的字母：10px 行高时 g 在 211 附近，逗号之后的 i 大约从 219 起。
 */
function clipAnchorLineToPrintedWord(
  selected: PdfTextSpan[],
  all: readonly PdfTextSpan[],
  anchorX: number,
  anchorY: number,
  medH: number,
): PdfTextSpan[] {
  const onLine = (span: PdfTextSpan) => anchorY >= span.y - 4 && anchorY <= span.y + span.height + 4
  const anchorSpan = all.find((span) => onLine(span) && anchorX >= span.x && anchorX <= span.x + span.width)
  // 只有粘在一起、字符串里没有逗号或空格的盒子才按印出的词裁。ca 和 se 这种切开的词仍靠原样拼接。
  if (!anchorSpan || anchorSpan.text.length < 8 || /[\s,]/.test(anchorSpan.text)) return selected
  const line = all.filter((span) => onLine(span) && !isMarginNoise(span.text) && span.text.trim()).sort((a, b) => a.x - b.x)
  if (line.length === 0) return selected
  const printed = recoverContentsWords(line.map((span) => span.text)) ?? line.flatMap((span) => splitGluedToken(span.text))
  if (printed.length === 0) return selected
  const letter = Math.max(3.2, medH * 0.514)
  let cursor = line[0]!.x
  let wordStart = cursor
  let hitWord = ''
  for (const word of printed) {
    const width = Math.max(letter, word.length * letter)
    const right = cursor + width
    if (anchorX >= cursor - letter * 0.35 && anchorX <= right + letter * 0.35) {
      wordStart = cursor
      hitWord = word
      break
    }
    cursor = right + letter
  }
  if (!hitWord || wordStart <= line[0]!.x + 0.5) return selected
  return selected.flatMap((span) => {
    if (!onLine(span) || isMarginNoise(span.text)) return [span]
    const right = span.x + span.width
    if (right <= wordStart + 0.5) return []
    if (span.x >= wordStart - 0.5) return [span]
    const kept = right - wordStart
    if (kept < 1) return []
    const text = trimGluedToWord(span.text, hitWord)
    const cut = text === span.text ? 0 : span.text.length - text.length
    const adv = cut === 0 ? span.advances : span.advances.slice(cut).map((value, index, all) => {
      const base = span.advances[cut] ?? 0
      const scale = 1 - base || 1
      return index === all.length - 1 ? 1 : (value - base) / scale
    })
    return [{ ...span, text, start: span.start + cut, x: wordStart, width: kept, advances: adv.length ? adv : span.advances }]
  })
}

function trimGluedToWord(text: string, word: string): string {
  const parts = splitGluedToken(text)
  const at = parts.indexOf(word)
  if (at <= 0) return text
  const raw = text.toLowerCase()
  let from = 0
  for (let i = 0; i < at; i += 1) {
    const target = parts[i]!
    let bestAt = from
    let best = 1e9
    const maxLen = Math.min(raw.length - from, target.length + 3)
    for (let len = Math.max(2, target.length - 3); len <= maxLen; len += 1) {
      const dist = editDistance(raw.slice(from, from + len), target)
      if (dist < best) {
        best = dist
        bestAt = from + len
      }
    }
    from = bestAt
  }
  return from > 0 && from < text.length ? text.slice(from) : text
}

function isMarginNoise(text: string): boolean {
  const raw = text.trim()
  return !raw || isPageNumberText(raw) || isUnitLabelText(raw) || /^(appendix|index)$/i.test(raw)
}

/** Unit 标签右缘的中位数。每一行的单词栏都从这道线右边开始，包括没有标签的续行。 */
function pageUnitFence(all: readonly PdfTextSpan[]): number {
  const rights = all.filter((span) => isUnitLabelText(span.text)).map((span) => span.x + span.width)
  if (rights.length === 0) return -Infinity
  rights.sort((a, b) => a - b)
  return rights[rights.length >> 1]!
}

function sameInkLine(span: PdfTextSpan, top: number, bottom: number): boolean {
  const spanBottom = span.y + span.height
  const overlap = Math.min(bottom, spanBottom) - Math.max(top, span.y)
  return overlap >= Math.min(span.height, bottom - top) * 0.45
}

/**
 * 行首 airplane、行尾 price 到 taste 和已选词在同一行，只是中心落在栏外。
 * 并进单词栏。Unit 标签留在栏的左边，不并。
 */
function absorbAdjacentWords(
  selected: PdfTextSpan[],
  all: readonly PdfTextSpan[],
  medH: number,
  anchorX = -Infinity,
  anchorY = -Infinity,
  limitLo?: number,
  limitHi?: number,
): PdfTextSpan[] {
  if (selected.length === 0) return selected
  const reach = Math.max(18, medH * 4)
  const have = new Set(selected)
  let added = true
  while (added) {
    added = false
    const lines = groupSpanLines([...have])
    for (const line of lines) {
      const left = Math.min(...line.map((span) => span.x))
      const right = Math.max(...line.map((span) => span.x + span.width))
      const top = Math.min(...line.map((span) => span.y))
      const bottom = Math.max(...line.map((span) => span.y + span.height))
      const fence = pageUnitFence(all)
      const anchorLine = anchorY >= top - 4 && anchorY <= bottom + 4
      for (const span of all) {
        if (have.has(span) || isMarginNoise(span.text)) continue
        if (!sameInkLine(span, top, bottom)) continue
        const spanRight = span.x + span.width
        const before = left - spanRight
        const after = span.x - right
        const center = span.x + span.width / 2
        const underBand = center >= left - 2 && center <= right + 2
        const leading = before >= -2 && before <= reach && (fence === -Infinity || spanRight > fence + medH * 0.15)
        const trailing = after >= -2 && after <= reach
        // 起点那一行，左边伸过指针的盒子也不并。exchange 的盒子往往盖住 introduce。
        if (anchorLine && span.x < anchorX - 1) continue
        if (limitLo !== undefined && spanRight < limitLo - 1) continue
        // 指针右侧的整词不并。目录页 100% 行尾 taste 那种窄盒子仍要补上。
        let narrowTail = false
        if (limitHi !== undefined && span.x > limitHi + 1) {
          // 指针右侧的词不并进来。只有紧贴指针、不到一个字母宽的行尾碎片才补。
          narrowTail = span.width <= medH * 0.7 && span.x <= limitHi + Math.max(4, medH * 0.45)
          if (!narrowTail) continue
        }
        if (!underBand && !leading && !trailing && !narrowTail) continue
        have.add(span)
        added = true
      }
    }
  }
  return have.size === selected.length ? selected : [...have]
}

/** 单词盒子如果伸进绿色 Unit 栏，横带从标签右缘再开始，不把 Unit 涂上。 */
function clipPastUnitLabels(
  selected: PdfTextSpan[],
  all: readonly PdfTextSpan[],
  medH: number,
): PdfTextSpan[] {
  if (selected.length === 0) return selected
  const pad = Math.max(2, medH * 0.2)
  const fence = pageUnitFence(all)
  return selected.flatMap((span) => {
    if (fence === -Infinity || span.x >= fence) return [span]
    const right = span.x + span.width
    const x = fence + pad
    if (right - x < Math.max(8, medH * 0.5)) return []
    return [{ ...span, x, width: right - x }]
  })
}

/** case 的「ca」、odd 的「o」常常单独成一个窄盒子，落在单词栏左缘外面。把它并回来。Unit 标签更远，不并。 */
function absorbLeadingLetters(
  selected: PdfTextSpan[],
  all: readonly PdfTextSpan[],
  medH: number,
  anchorX = -Infinity,
  anchorY = -Infinity,
): PdfTextSpan[] {
  if (selected.length === 0) return selected
  const reach = Math.max(14, medH * 1.5)
  const maxFrag = Math.max(16, medH * 2)
  const have = new Set(selected)
  const extra: PdfTextSpan[] = []
  const lines = groupSpanLines(selected)
  for (const line of lines) {
    const left = Math.min(...line.map((span) => span.x))
    const top = Math.min(...line.map((span) => span.y))
    const bottom = Math.max(...line.map((span) => span.y + span.height))
    const anchorLine = anchorY >= top - 4 && anchorY <= bottom + 4
    const nextText = [...line].sort((a, b) => a.x - b.x)[0]?.text ?? ''
    for (const span of all) {
      if (have.has(span)) continue
      if (isPageNumberText(span.text) || isUnitLabelText(span.text)) continue
      if (span.width > maxFrag) continue
      const spanBottom = span.y + span.height
      const overlap = Math.min(bottom, spanBottom) - Math.max(top, span.y)
      if (overlap < Math.min(span.height, bottom - top) * 0.45) continue
      const hole = left - (span.x + span.width)
      if (hole < -2 || hole > reach) continue
      // ca 接到 se 上仍是 case。ge 接到 introduce 上不是一个词，不能涂进第一行。
      if (anchorLine && span.x + span.width < anchorX - 1 && !fragmentStartsWord(span.text, nextText)) continue
      extra.push(span)
      have.add(span)
    }
  }
  return extra.length ? [...selected, ...extra] : selected
}

function fragmentStartsWord(fragment: string, next: string): boolean {
  const head = fragment.toLowerCase().replace(/[^a-z0-9]/g, '')
  const tail = next.toLowerCase().replace(/^[^a-z0-9]+/, '').replace(/[^a-z0-9].*$/, '')
  if (!head || !tail) return false
  const joined = head + tail
  if (BREAK_WORDS.has(joined) || CONTENTS_WORDS.includes(joined)) return true
  return closeWord(joined, 1) === joined
}

function medSpanHeight(spans: readonly PdfTextSpan[]): number {
  if (spans.length === 0) return 14
  const heights = spans.map((span) => span.height).sort((a, b) => a - b)
  return heights[heights.length >> 1] ?? 14
}

/** 能整段覆盖的才切开。reason 本身在词表里，保持一个词。blockborrow 才分成 block 和 borrow。 */
const BREAK_WORDS = new Set(
  `able about above across active add advice afraid after again against airplane airport allow also always among area attend audience back base bat because become before believe bell below between bill block blow board borrow both bowl brain brave bring build burn button call camp case cause celebrate century choice college collect comfortable confuse contest create cross culture custom decide deliver describe develop direct energy engine environment especially ever every exam exchange experience express fact fair fall field finally focus follow force foreign forest form gift goal grade ground happen heat history hole human hunt ice imagine important include inform insect international interview introduce invent island item key kick knock language lazy leaf leave level look magazine mail make many march match meal medicine memory message mind modern nation nature newspaper offer once only open order other over pardon part path people perfect perform place popular possible pot power prepare price prince princess problem product protect public rainbow reach real reason result review rise roll roof rope safe same save scene secret seem several shake shape share shout side sign simple smart soccer soil solve sore space special spread stage still stone stress string subject succeed suddenly support taste tent terrible thick tight tired topic tower tradition traffic treat unique upset usually village vote whole wild wise word work world young enter event spot strange social actually journey return goat hang raise accident adventure main mark mistake festival community million report experiment fry proud lay corn exercise sentence stick sock fold symbol step appear uniform sport`
    .split(/\s+/),
)

function editDistance(a: string, b: string): number {
  const prev = new Array<number>(b.length + 1)
  const next = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j += 1) prev[j] = j
  for (let i = 1; i <= a.length; i += 1) {
    next[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1
      next[j] = Math.min(next[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost)
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = next[j]!
  }
  return prev[b.length]!
}

function closeWord(slice: string, limit: number): string | null {
  if (BREAK_WORDS.has(slice)) return slice
  let found: string | null = null
  let best = limit + 1
  let ambiguous = false
  for (const word of BREAK_WORDS) {
    if (word.length < slice.length) continue
    if (word.length - slice.length > 2) continue
    const dist = editDistance(slice, word)
    if (dist > limit) continue
    if (!found || dist < best || (dist === best && word.length > found.length)) {
      found = word
      best = dist
      ambiguous = false
    } else if (dist === best && word.length === found.length && word !== found) {
      ambiguous = true
    }
  }
  return ambiguous ? null : found
}

const KEEP_WORDS = new Set(
  'the second ten target words are presented in a list clear and concise definitions simple sample sentences demonstrate usage provide context word practice exercises students using gap fill activity crossword puzzle tests knowledge understanding reading writing'.split(
    /\s+/,
  ),
)

export function splitGluedToken(token: string): string[] {
  const raw = token.toLowerCase()
  if (KEEP_WORDS.has(raw)) return [token]
  if (raw === 'targetwords') return ['target', 'words']
  if (/^exercise(?:l|\d+)$/.test(raw)) return ['exercise']
  if (raw.length < 4 || BREAK_WORDS.has(raw)) return [token]
  if (raw.length < 6) {
    const fixed = closeWord(raw, raw.length >= 5 ? 2 : 1)
    return fixed ? [fixed] : [token]
  }
  // sentnce 和 sentence 只差一个字母。先当成一个词，避免被拆成 tent、once。
  const nearly = closeWord(raw, 1)
  if (nearly && editDistance(raw, nearly) <= 1) return [nearly]
  const n = raw.length
  const best: string[][] = Array.from({ length: n + 1 }, () => [])
  const cost = new Array<number>(n + 1).fill(1e9)
  const ambiguous = new Array<boolean>(n + 1).fill(false)
  cost[0] = 0
  for (let i = 0; i < n; i += 1) {
    if (cost[i]! >= 1e9) continue
    const maxLen = Math.min(n - i, 14)
    for (let len = 2; len <= maxLen; len += 1) {
      const slice = raw.slice(i, i + len)
      const word = closeWord(slice, slice.length >= 3 ? 2 : 1)
      if (!word) continue
      const edits = editDistance(slice, word)
      const next = i + len
      const total = cost[i]! + edits
      const parts = [...best[i]!, word]
      const span = parts.reduce((sum, part) => sum + part.length, 0)
      const prevSpan = best[next]!.reduce((sum, part) => sum + part.length, 0)
      if (total < cost[next]! || (total === cost[next]! && span > prevSpan)) {
        cost[next] = total
        best[next] = parts
        ambiguous[next] = false
      } else if (total === cost[next]! && parts.join('\0') !== best[next]!.join('\0')) {
        ambiguous[next] = true
      }
    }
  }
  const split = best[n]!
  if (ambiguous[n] || split.length < 2 || cost[n]! > split.length * 2) {
    const single = closeWord(raw, raw.length >= 5 ? 2 : 1)
    return single ? [single] : [token]
  }
  return split
}

/**
 * 这本目录页的目标词，按印出来的顺序。
 * 只在选中的 OCR 串能低代价对齐到其中连续一段时才用，普通句子仍走下面的拆词。
 */
const CONTENTS_WORDS = `
burn exchange introduce offer pardon popular prepare reason shake shy
bell block borrow bowl confuse knock result seem smart subject
active believe environment forest human hunt path safe service
wild
area choice enter important lie mad nature protect shout usually
amazing attend event express grade part save set space
special
cheer contest gift magazine perform public scene secret
stage unique
electricity fact fold key mind power sock solve stick traffic
advice
case exam happen lazy message stupid succeed terrible upset
airplane airport culture decide leave modern order sand spot
strange
bill blow century custom experience international island
journey meal return
actually camp collect form kick reach review simple soccer
symbol
allow bat exercise force leaf member real sign step treat
afraid fair focus foreign habit invent language nation still
wise
audience college comfortable honest imagine level sentence
stress suddenly topic
add blind button create memory prince string thick tight
tradition
board brain celebrate especially hole item match princess
social tear
cross finally follow heat rainbow spread tired tower unit vote
climb
describe energy engine field include perfect rise shape stone
bake communicate deliver direct goal history inform mail march
whole
appear community festival interview million newspaper report
sport support uniform
brave goat hang ice insect raise roll sore tent village
accident
adventure corn develop medicine own product quite roof rope
carrot cause experiment fry ground kill mix possible pot proud
lay
list main mark mistake price several share soil taste
`
  .trim()
  .split(/\s+/)

function recoverContentsWords(tokens: readonly string[]): string[] | null {
  if (tokens.length < 4) return null
  const vocab = CONTENTS_WORDS
  const n = tokens.length
  const m = vocab.length
  const inf = 1e9
  const cost: number[][] = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(inf))
  const take: number[][] = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(0))
  // 从词表中间起跳的代价要高过对上第一个词，避免 burn 被跳到 reason。
  for (let j = 0; j <= m; j += 1) cost[0]![j] = j * 2.4
  for (let i = 0; i < n; i += 1) {
    const token = tokens[i]!
    for (let j = 0; j <= m; j += 1) {
      const base = cost[i]![j]!
      if (base >= inf) continue
      if (token === 'unit') {
        if (j < m && vocab[j] === 'unit' && base < cost[i + 1]![j + 1]!) {
          cost[i + 1]![j + 1] = base
          take[i + 1]![j + 1] = 1
        } else if (base < cost[i + 1]![j]!) {
          cost[i + 1]![j] = base
          take[i + 1]![j] = -1
        }
        continue
      }
      const skip = base + token.length + 6
      if (skip < cost[i + 1]![j]!) {
        cost[i + 1]![j] = skip
        take[i + 1]![j] = -1
      }
      if (j >= m) continue
      let joined = ''
      for (let k = 1; k <= 8 && j + k <= m; k += 1) {
        joined += vocab[j + k - 1]
        if (k > 1 && joined.length > token.length + 8) break
        if (Math.abs(joined.length - token.length) > (k === 1 ? 5 : 8)) continue
        const edits = editDistance(token, joined)
        const limit = k === 1 ? 4 : Math.max(4, Math.round(token.length * 0.55))
        if (edits > limit) continue
        const total = base + edits
        const nj = j + k
        if (total < cost[i + 1]![nj]!) {
          cost[i + 1]![nj] = total
          take[i + 1]![nj] = k
        }
      }
    }
  }
  let bestJ = -1
  let best = inf
  for (let j = 0; j <= m; j += 1) {
    if (cost[n]![j]! < best) {
      best = cost[n]![j]!
      bestJ = j
    }
  }
  if (bestJ < 0 || best >= inf || best / n > 1.25) return null
  const groups: string[][] = []
  let i = n
  let j = bestJ
  while (i > 0) {
    const k = take[i]![j]!
    if (k < 0) {
      i -= 1
      continue
    }
    if (k === 0) return null
    groups.push(vocab.slice(j - k, j))
    j -= k
    i -= 1
  }
  const words = groups.reverse().flat()
  if (words.length < 4) return null
  return words
}

function pushTokenText(text: string, tokens: string[]): void {
  for (const word of wordUnitsInRange(text, 0, text.length)) {
    const parts = word.text.split(/(?<=\p{N})(?=\p{L})/u).filter((part) => part.length > 0)
    for (const part of parts) {
      if (isMarginNoise(part)) continue
      tokens.push(part.toLowerCase())
    }
  }
}

function visualSpanTokens(spans: readonly PdfTextSpan[]): string[] {
  const ordered = [...spans].sort((a, b) => a.y - b.y || a.x - b.x)
  const tokens: string[] = []
  for (const span of ordered) pushTokenText(span.text, tokens)
  return tokens
}

function rangesAreCompact(merged: readonly { start: number; end: number }[]): boolean {
  if (merged.length === 0) return false
  const from = merged[0]!.start
  const to = merged[merged.length - 1]!.end
  const covered = merged.reduce((sum, range) => sum + Math.max(0, range.end - range.start), 0)
  const span = Math.max(0, to - from)
  if (span <= covered + 24) return true
  return span <= covered * 2.4 + 48
}

function readingTokens(spans: readonly PdfTextSpan[], pageText?: string): string[] {
  const unique = dedupeOverlappingSpans(spans)
  if (!pageText) return visualSpanTokens(unique)
  const ranges = [...unique]
    .filter((span) => span.end > span.start)
    .sort((a, b) => a.start - b.start || a.end - b.end)
  const tokens: string[] = []
  if (ranges.length === 0) return visualSpanTokens(unique)
  const merged: { start: number; end: number }[] = []
  for (const span of ranges) {
    const last = merged[merged.length - 1]
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end)
    else merged.push({ start: span.start, end: span.end })
  }
  // 选中盒子的字符下标如果跨过整页 OCR，不能按最小到最大下标切片。
  if (!rangesAreCompact(merged)) return visualSpanTokens(unique)
  const from = merged[0]!.start
  const to = merged[merged.length - 1]!.end
  const seen = new Set<number>()
  for (const word of wordUnitsInRange(pageText, from, to)) {
    if (seen.has(word.start)) continue
    const overlaps = merged.some((range) => word.end > range.start && word.start < range.end)
    const inGap = merged.some(
      (range, index) =>
        index > 0 &&
        word.start >= merged[index - 1]!.end &&
        word.end <= range.start &&
        range.start - merged[index - 1]!.end <= 48,
    )
    if (!overlaps && !inGap) continue
    seen.add(word.start)
    pushTokenText(word.text, tokens)
  }
  return tokens.length ? tokens : visualSpanTokens(unique)
}

/** 选中片段里的词，按行从上到下、行内从左到右。连字符不拆，其它符号要拆。 */
export function wordsInVisualOrder(spans: readonly PdfTextSpan[], pageText?: string): string[] {
  const unique = dedupeOverlappingSpans(spans)
  const visual = visualSpanTokens(unique)
  const fromPage = readingTokens(unique, pageText)
  const fragments = visual.length > 0 && visual.every((token) => token.length <= 2)
  // 目录页只还原选中盒子上的词。还原结果必须从高亮盖住的第一个词开始。
  const listed = recoverContentsWords(visual)
  if (listed && startsWithSelected(listed, visual)) return listed.filter((token) => token.length > 1 || token === 'a')
  const base = fragments && fromPage.length > 0 ? fromPage : visual.length ? visual : fromPage
  const tokens = highlightReachesLineEnd(unique) ? tokensWithLineTail(unique, pageText, base) : base
  return tokens.flatMap((token) => splitGluedToken(token)).filter((token) => token.length > 1 || token.toLowerCase() === 'a' || token.toLowerCase() === 'the')
}

/** 选中盒子已经铺到这一行的右缘时，盒子里没写全的行尾词才补进词表。 */
function highlightReachesLineEnd(spans: readonly PdfTextSpan[]): boolean {
  if (spans.length === 0) return false
  const medH = medSpanHeight(spans)
  const bottom = Math.max(...spans.map((span) => span.y))
  const line = spans.filter((span) => Math.abs(span.y - bottom) <= medH)
  if (line.length === 0) return false
  const width = Math.max(...line.map((span) => span.x + span.width)) - Math.min(...line.map((span) => span.x))
  return width >= medH * 8
}

/**
 * 最后一行的高亮已经铺到行尾，但行尾的词还留在 OCR 字符串里。
 * 只补这一行剩下的词，不把下一行卷进来。
 */
function tokensWithLineTail(spans: readonly PdfTextSpan[], pageText: string | undefined, tokens: string[]): string[] {
  if (!pageText || spans.length === 0) return tokens
  const medH = medSpanHeight(spans)
  const bottom = Math.max(...spans.map((span) => span.y))
  const line = spans.filter((span) => bottom - span.y <= medH && span.y <= bottom + 2)
  if (line.length === 0) return tokens
  const end = Math.max(...line.map((span) => span.end))
  const newline = pageText.indexOf('\n', end)
  const lineStart = pageText.lastIndexOf('\n', Math.max(0, end - 1)) + 1
  const lineEnd = newline < 0 ? pageText.length : newline
  const lineWords: string[] = []
  pushTokenText(pageText.slice(lineStart, lineEnd), lineWords)
  // 黄框说明是一整段。这一段不止一行，不能把后面几行补进译文。
  if (lineWords.length > 12) return tokens
  const rest = pageText.slice(end, lineEnd)
  const extra: string[] = []
  pushTokenText(rest, extra)
  if (extra.length === 0 || extra.length > 6) return tokens
  return tokens.concat(extra)
}

function startsWithSelected(listed: readonly string[], tokens: readonly string[]): boolean {
  const head = tokens.find((token) => token.replace(/[^a-z]/g, '').length >= 3) ?? tokens[0]
  if (!head || listed.length === 0) return listed.length > 0
  const raw = head.toLowerCase().replace(/[^a-z]/g, '')
  const first = listed[0]!.toLowerCase()
  if (!raw) return true
  if (first === raw || first.startsWith(raw) || raw.startsWith(first)) return true
  return editDistance(raw, first) <= (raw.length >= 5 ? 2 : 1)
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
