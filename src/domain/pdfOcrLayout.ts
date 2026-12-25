/**
 * 扫描页的 OCR 块经常是一整栏（目录表就是一块，里面有换行）。
 * 若按整块铺文本层，选中一个词会变成贯穿整页的竖条。
 * 这里用页面像素把高块拆成「视觉行 → 词盒子」，字符偏移仍落在原来的 OCR 字符串上。
 */
import { advancesFor, type PdfTextSpan } from './pdf'
import type { PdfOcrSpan } from './types'

/** 比单行标题更高，或文本里有换行，才拆。TABLE OF CONTENTS 这种单行标题保持原样。 */
export function ocrBlockNeedsSplit(block: { text: string; height: number }): boolean {
  if (block.text.includes('\n')) return true
  // TABLE OF CONTENTS 这类标题大约 0.056 高，保持整块。0.066 的说明段有好几行，要拆成横带。
  return block.height > 0.06
}

export interface VisualWord {
  x: number
  y: number
  w: number
  h: number
}

export interface VisualLine {
  words: VisualWord[]
}

interface Comp {
  x: number
  y: number
  w: number
  h: number
  area: number
  cx: number
  cy: number
}

function grayAt(data: Uint8ClampedArray, i: number): number {
  return (data[i]! * 54 + data[i + 1]! * 183 + data[i + 2]! * 19) >> 8
}

/** 半分辨率中值背景，再放大。整图中值太慢，半图足够把字和底色分开。 */
function background(gray: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const hw = Math.max(1, width >> 1)
  const hh = Math.max(1, height >> 1)
  const small = new Uint8Array(hw * hh)
  for (let y = 0; y < hh; y += 1) {
    const sy = Math.min(height - 1, y * 2)
    for (let x = 0; x < hw; x += 1) {
      const sx = Math.min(width - 1, x * 2)
      small[y * hw + x] = gray[sy * width + sx]!
    }
  }
  const rad = Math.max(2, Math.round(radius / 2))
  const filtered = medianFilter(small, hw, hh, rad)
  const out = new Uint8Array(width * height)
  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(hh - 1, y >> 1)
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(hw - 1, x >> 1)
      out[y * width + x] = filtered[sy * hw + sx]!
    }
  }
  return out
}

function medianFilter(src: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const out = new Uint8Array(width * height)
  const hist = new Uint16Array(256)
  for (let y = 0; y < height; y += 1) {
    hist.fill(0)
    const y0 = Math.max(0, y - radius)
    const y1 = Math.min(height - 1, y + radius)
    const x0 = 0
    const x1 = Math.min(width - 1, radius)
    let count = 0
    for (let yy = y0; yy <= y1; yy += 1) {
      const row = yy * width
      for (let xx = x0; xx <= x1; xx += 1) {
        hist[src[row + xx]!]! += 1
        count += 1
      }
    }
    const half = (count >> 1) + 1
    out[y * width] = medianOf(hist, half)
    for (let x = 1; x < width; x += 1) {
      const remove = x - radius - 1
      const add = x + radius
      if (remove >= 0) {
        for (let yy = y0; yy <= y1; yy += 1) {
          hist[src[yy * width + remove]!]! -= 1
          count -= 1
        }
      }
      if (add < width) {
        for (let yy = y0; yy <= y1; yy += 1) {
          hist[src[yy * width + add]!]! += 1
          count += 1
        }
      }
      out[y * width + x] = medianOf(hist, (count >> 1) + 1)
    }
  }
  return out
}

function medianOf(hist: Uint16Array, half: number): number {
  let acc = 0
  for (let i = 0; i < 256; i += 1) {
    acc += hist[i]!
    if (acc >= half) return i
  }
  return 255
}

function clearStraightRules(ink: Uint8Array, width: number, height: number): void {
  const minRun = Math.max(28, Math.round(width * 0.08))
  for (let y = 0; y < height; y += 1) {
    const row = y * width
    let x = 0
    while (x < width) {
      while (x < width && !ink[row + x]) x += 1
      const start = x
      while (x < width && ink[row + x]) x += 1
      if (x - start >= minRun) ink.fill(0, row + start, row + x)
    }
  }
  const minCol = Math.max(28, Math.round(height * 0.08))
  for (let x = 0; x < width; x += 1) {
    let y = 0
    while (y < height) {
      while (y < height && !ink[y * width + x]) y += 1
      const start = y
      while (y < height && ink[y * width + x]) y += 1
      if (y - start >= minCol) {
        for (let yy = start; yy < y; yy += 1) ink[yy * width + x] = 0
      }
    }
  }
}

function components(ink: Uint8Array, width: number, height: number): Comp[] {
  const seen = new Uint8Array(width * height)
  const out: Comp[] = []
  const stack: number[] = []
  for (let i = 0; i < ink.length; i += 1) {
    if (!ink[i] || seen[i]) continue
    let minX = width
    let minY = height
    let maxX = 0
    let maxY = 0
    let area = 0
    stack.push(i)
    seen[i] = 1
    while (stack.length) {
      const cur = stack.pop()!
      const x = cur % width
      const y = (cur / width) | 0
      area += 1
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (x > 0 && ink[cur - 1] && !seen[cur - 1]) {
        seen[cur - 1] = 1
        stack.push(cur - 1)
      }
      if (x + 1 < width && ink[cur + 1] && !seen[cur + 1]) {
        seen[cur + 1] = 1
        stack.push(cur + 1)
      }
      if (y > 0 && ink[cur - width] && !seen[cur - width]) {
        seen[cur - width] = 1
        stack.push(cur - width)
      }
      if (y + 1 < height && ink[cur + width] && !seen[cur + width]) {
        seen[cur + width] = 1
        stack.push(cur + width)
      }
    }
    const w = maxX - minX + 1
    const h = maxY - minY + 1
    out.push({ x: minX, y: minY, w, h, area, cx: minX + w / 2, cy: minY + h / 2 })
  }
  return out
}

function dottedChains(comps: Comp[]): Comp[] {
  const small = comps.filter((c) => c.w <= 6 && c.h <= 6 && c.area <= 28)
  const drop: Comp[] = []
  const buckets = new Map<number, Comp[]>()
  for (const c of small) {
    const key = Math.round(c.cy / 3)
    const list = buckets.get(key)
    if (list) list.push(c)
    else buckets.set(key, [c])
  }
  for (const list of buckets.values()) {
    if (list.length < 6) continue
    list.sort((a, b) => a.x - b.x)
    const span = list[list.length - 1]!.x - list[0]!.x
    if (span < 36) continue
    drop.push(...list)
  }
  return drop
}

function eraseComps(ink: Uint8Array, width: number, comps: Comp[]): void {
  for (const c of comps) {
    for (let y = c.y; y < c.y + c.h; y += 1) {
      const row = y * width
      ink.fill(0, row + c.x, row + c.x + c.w)
    }
  }
}

function dropRules(comps: Comp[], width: number, height: number): Comp[] {
  const drop = new Set(dottedChains(comps))
  return comps.filter((c) => {
    if (drop.has(c)) return false
    if (c.h > height * 0.12 && c.w <= 4) return false
    if (c.w > width * 0.35 && c.h <= 6) return false
    if (c.area < 10 || c.w < 2 || c.h < 2) return false
    return true
  })
}

function median(nums: number[]): number {
  if (nums.length === 0) return 0
  const s = [...nums].sort((a, b) => a - b)
  return s[s.length >> 1]!
}

/** 墨迹 → 自上而下的视觉行，每行里的词从左到右。 */
export function findVisualLines(data: Uint8ClampedArray, width: number, height: number): VisualLine[] {
  if (width < 8 || height < 8) return []
  const gray = new Uint8Array(width * height)
  for (let p = 0, i = 0; p < data.length; p += 4, i += 1) gray[i] = grayAt(data, p)
  const radius = Math.max(3, Math.round(height * 0.012))
  const bg = background(gray, width, height, radius)
  const ink = new Uint8Array(width * height)
  let inkCount = 0
  for (let i = 0; i < gray.length; i += 1) {
    const d = gray[i]! - bg[i]!
    if (d > 48 || d < -48) {
      ink[i] = 1
      inkCount += 1
    }
  }
  if (inkCount > width * height * 0.25) {
    ink.fill(0)
    inkCount = 0
    for (let i = 0; i < gray.length; i += 1) {
      const d = gray[i]! - bg[i]!
      if (d > 70 || d < -70) {
        ink[i] = 1
        inkCount += 1
      }
    }
  }
  clearStraightRules(ink, width, height)
  eraseComps(ink, width, dottedChains(components(ink, width, height)))
  // 向右、向下扩 1 像素，把同一个词里的字母连起来；词间空隙仍然断开。
  const grown = new Uint8Array(ink)
  for (let i = 0; i < ink.length; i += 1) {
    if (!ink[i]) continue
    const x = i % width
    const y = (i / width) | 0
    if (x + 1 < width) grown[i + 1] = 1
    if (y + 1 < height) grown[i + width] = 1
  }
  const comps = dropRules(components(grown, width, height), width, height)
  if (comps.length === 0) return []
  const heights = comps.map((c) => c.h).filter((h) => h < height * 0.04)
  const medH = median(heights.length ? heights : comps.map((c) => c.h)) || 8
  const grouped: { cy: number; comps: Comp[] }[] = []
  const join = Math.max(6, medH * 0.8)
  for (const c of comps) {
    let best = -1
    let bestD = join
    for (let i = 0; i < grouped.length; i += 1) {
      const dist = Math.abs(c.cy - grouped[i]!.cy)
      if (dist <= bestD) {
        bestD = dist
        best = i
      }
    }
    if (best >= 0) {
      const line = grouped[best]!
      line.comps.push(c)
      line.cy = median(line.comps.map((item) => item.cy))
    } else grouped.push({ cy: c.cy, comps: [c] })
  }
  grouped.sort((a, b) => a.cy - b.cy)
  const groups = grouped.map((line) => line.comps)
  // 220% 上正文词缝大约 7 像素，字母缝 1 到 2 像素。门槛跟着行高走，避免 100% 把词粘住。
  const wordGap = Math.max(2, Math.round(medH * 0.28))
  const lines: VisualLine[] = []
  for (const group of groups) {
    const rawBand = Math.max(4, Math.round(median(group.map((c) => c.h))))
    const band = Math.min(rawBand, Math.max(8, Math.round(medH * 1.7)))
    if (band < Math.max(6, medH * 0.55)) continue
    const cy = median(group.map((c) => c.cy))
    const y0 = Math.round(cy - band / 2)
    const words = splitWideWords(
      joinShortRuns(
        extendDarkLeft(wordsFromProjection(ink, width, y0, y0 + band, wordGap), gray, bg, width, medH),
        medH,
      ),
      ink,
      width,
      wordGap,
      medH,
    )
    if (words.length) lines.push({ words })
  }
  return lines
}

/** 在一行的纵带里按空隙切词。连通域会被下划线粘住，投影仍能看见词间空白。 */
function wordsFromProjection(
  ink: Uint8Array,
  width: number,
  y0: number,
  y1: number,
  wordGap: number,
): VisualWord[] {
  const cols = new Uint16Array(width)
  const yStart = Math.max(0, y0)
  const yEnd = Math.min((ink.length / width) | 0, y1)
  for (let y = yStart; y < yEnd; y += 1) {
    const row = y * width
    for (let x = 0; x < width; x += 1) if (ink[row + x]) cols[x]! += 1
  }
  const words: VisualWord[] = []
  let x = 0
  while (x < width) {
    while (x < width && cols[x] === 0) x += 1
    if (x >= width) break
    let end = x
    let gap = 0
    while (end < width) {
      if (cols[end] === 0) {
        gap += 1
        if (gap > wordGap) break
      } else gap = 0
      end += 1
    }
    const right = end - gap
    if (right - x >= 2) words.push({ x, y: y0, w: right - x, h: Math.max(1, y1 - y0) })
    x = end
  }
  return words
}

/**
 * 盒子如果从第二个字母开始，向左吃进更黑的笔画。
 * 只认比底色更暗的像素，白字绿底的 Unit 标签不会被吃进来。
 * 字母间的小缝可以跨过，词与词之间的空白就停下。
 */
function extendDarkLeft(
  words: VisualWord[],
  gray: Uint8Array,
  bg: Uint8Array,
  width: number,
  medH: number,
): VisualWord[] {
  const height = (gray.length / width) | 0
  const reach = Math.round(Math.max(12, medH * 2.6))
  const maxEmpty = 2
  return words.map((word, index) => {
    const prevRight = index > 0 ? words[index - 1]!.x + words[index - 1]!.w : 0
    const y0 = Math.max(0, Math.round(word.y) - 1)
    const y1 = Math.min(height, Math.round(word.y + word.h) + 1)
    const limit = Math.max(0, word.x - reach, prevRight)
    let x = word.x
    let empty = 0
    for (let col = word.x - 1; col >= limit; col -= 1) {
      let dark = 0
      for (let y = y0; y < y1; y += 1) {
        const i = y * width + col
        const g = gray[i]!
        const b = bg[i]!
        if (g + 28 < b && g < 170) dark += 1
      }
      if (dark >= 2) {
        x = col
        empty = 0
      } else {
        empty += 1
        if (empty > maxEmpty) break
      }
    }
    if (x === word.x) return word
    return { ...word, x, w: word.w + (word.x - x) }
  })
}

/** 一行被收成一个宽盒子时，按这一行自己的空隙再切开。 */
function splitWideWords(
  words: VisualWord[],
  ink: Uint8Array,
  width: number,
  wordGap: number,
  medH: number,
): VisualWord[] {
  const out: VisualWord[] = []
  for (const word of words) {
    if (word.w < Math.max(36, medH * 6.5)) {
      out.push(word)
      continue
    }
    const parts = wordsFromProjection(ink, width, Math.round(word.y), Math.round(word.y + word.h), Math.max(2, wordGap - 1)).filter(
      (part) => part.x >= word.x - 1 && part.x + part.w <= word.x + word.w + 2 && part.w >= 4,
    )
    if (parts.length > 1) out.push(...parts)
    else out.push(word)
  }
  return out
}

/** 词首被切下来的一两字母（case 的 ca、odd 的 o）并回后面的词。长条底纹不并。 */
function joinShortRuns(words: VisualWord[], medH: number): VisualWord[] {
  const maxFrag = Math.max(10, medH * 1.2)
  const maxHole = Math.max(2, Math.round(medH * 0.3))
  const out: VisualWord[] = []
  for (const word of words) {
    const prev = out[out.length - 1]
    const hole = prev ? word.x - (prev.x + prev.w) : Infinity
    if (prev && hole >= 0 && hole <= maxHole && prev.w <= maxFrag && word.w >= prev.w * 0.8) {
      prev.w = word.x + word.w - prev.x
      continue
    }
    out.push({ ...word })
  }
  return out
}

interface OcrLine {
  text: string
  start: number
  end: number
}

function ocrLinesOf(text: string): OcrLine[] {
  const out: OcrLine[] = []
  let at = 0
  for (const line of text.split('\n')) {
    const start = at
    const end = at + line.length
    if (line.trim()) out.push({ text: line, start, end })
    at = end + 1
  }
  return out
}

function lineWidth(line: VisualLine): number {
  return line.words.reduce((sum, word) => sum + word.w, 0)
}

interface Piece {
  text: string
  start: number
  end: number
  x: number
  y: number
  w: number
  h: number
}

function lineBox(line: VisualLine): { y: number; h: number } {
  const ys = line.words.map((word) => word.y).sort((a, b) => a - b)
  const hs = line.words.map((word) => word.h).sort((a, b) => a - b)
  return { y: ys[ys.length >> 1] ?? 0, h: Math.max(1, hs[hs.length >> 1] ?? 1) }
}

function tokensOf(text: string, base: number): { text: string; start: number; end: number }[] {
  const out: { text: string; start: number; end: number }[] = []
  for (const match of text.matchAll(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu)) {
    const raw = match[0]
    const at = (match.index ?? 0) + base
    let last = 0
    for (const part of raw.split(/(?<=\p{N})(?=\p{L})/u)) {
      if (!part) continue
      out.push({ text: part, start: at + last, end: at + last + part.length })
      last += part.length
    }
  }
  return out
}

function piecesOnLines(text: string, start: number, lines: VisualLine[]): Piece[] {
  const tokens = tokensOf(text, start)
  if (tokens.length > 1) {
    const packed = packTokens(tokens, lines)
    if (packed.length > 0) return packed
  }
  return slicesOnLines(text, start, lines)
}

/** 每行从第一个够宽的词开始放 OCR 词，行首落在 Unit 栏里的碎片不占词。 */
function dropGutterSlots(
  slots: { x: number; y: number; w: number; h: number }[],
  medH: number,
): { x: number; y: number; w: number; h: number }[] {
  const minW = Math.max(8, medH * 1.05)
  const out: { x: number; y: number; w: number; h: number }[] = []
  let i = 0
  while (i < slots.length) {
    const y = slots[i]!.y
    const line: { x: number; y: number; w: number; h: number }[] = []
    while (i < slots.length && Math.abs(slots[i]!.y - y) < 4) line.push(slots[i++]!)
    const wide = line.find((slot) => slot.w >= minW)
    const start = wide ? wide.x - medH * 0.35 : 0
    out.push(...line.filter((slot) => slot.x + slot.w >= start))
  }
  return out
}

/** 只把一行开头的窄碎片并进后面的词，避免整行被收成一个盒子。 */
function mergeLeadingNarrow(
  slots: { x: number; y: number; w: number; h: number }[],
  medH: number,
): { x: number; y: number; w: number; h: number }[] {
  const minW = Math.max(8, medH * 0.85)
  const out: { x: number; y: number; w: number; h: number }[] = []
  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i]!
    const next = slots[i + 1]
    const leading =
      next &&
      slot.w < minW &&
      Math.abs(slot.y - next.y) < 4 &&
      next.x - (slot.x + slot.w) <= medH * 1.6 &&
      next.w >= slot.w
    if (leading && next) {
      const x = Math.min(slot.x, next.x)
      const y = Math.min(slot.y, next.y)
      const right = Math.max(slot.x + slot.w, next.x + next.w)
      const bottom = Math.max(slot.y + slot.h, next.y + next.h)
      out.push({ x, y, w: right - x, h: bottom - y })
      i += 1
      continue
    }
    out.push(slot)
  }
  return out
}

function packTokens(
  tokens: { text: string; start: number; end: number }[],
  lines: VisualLine[],
): Piece[] {
  const left: { x: number; y: number; w: number; h: number }[] = []
  const mid: { x: number; y: number; w: number; h: number }[] = []
  const right: { x: number; y: number; w: number; h: number }[] = []
  const widthOf = (run: { w: number }[]) => run.reduce((sum, slot) => sum + slot.w, 0)
  for (const line of lines) {
    const box = lineBox(line)
    const words = [...line.words].sort((a, b) => a.x - b.x)
    if (words.length === 0) continue
    const medH = box.h || 12
    const colGap = Math.max(24, medH * 3)
    const runs: typeof words[] = []
    let cur: typeof words = []
    for (const word of words) {
      const prev = cur[cur.length - 1]
      if (prev && word.x - (prev.x + prev.w) > colGap) {
        runs.push(cur)
        cur = []
      }
      cur.push(word)
    }
    if (cur.length) runs.push(cur)
    const asSlot = (run: typeof words) => run.map((word) => ({ x: word.x, y: box.y, w: word.w, h: box.h }))
    let startRun = 0
    let endRun = runs.length
    if (runs.length >= 2) {
      const first = runs[0]!
      const restW = runs.slice(1).reduce((sum, run) => sum + widthOf(run), 0)
      if (widthOf(first) < medH * 8 && widthOf(first) < restW * 0.45) {
        left.push(...asSlot(first))
        startRun = 1
      }
    }
    if (endRun - startRun >= 2) {
      const last = runs[endRun - 1]!
      const bodyW = runs.slice(startRun, endRun - 1).reduce((sum, run) => sum + widthOf(run), 0)
      if (widthOf(last) < medH * 5 && widthOf(last) < bodyW * 0.45) {
        right.push(...asSlot(last))
        endRun -= 1
      }
    }
    for (const run of runs.slice(startRun, endRun)) mid.push(...asSlot(run))
  }
  const slots = [...left, ...mid, ...right]
  if (slots.length === 0) return []
  const isUnit = (token: { text: string }) => /^unit\d*$/i.test(token.text)
  const isPage = (token: { text: string }) => /^\d{1,3}$/.test(token.text)
  const units = left.length ? tokens.filter(isUnit) : []
  const pages = right.length ? tokens.filter(isPage) : []
  const used = new Set([...units, ...pages])
  const words = tokens.filter((token) => !used.has(token))
  const out: Piece[] = []
  const place = (group: typeof tokens, targets: typeof slots) => {
    const lineWidth = targets.reduce((sum, slot) => sum + slot.w, 0)
    const crowded = targets.some((slot) => slot.w > Math.max(slot.h * 6, lineWidth * 0.42))
    if (crowded && group.length > targets.length && targets.length > 0) {
      // 盒子明显少于词时，按行把宽盒子切开。词和盒子数量接近时仍按原来的一对一放。
      const lines: (typeof targets)[] = []
      for (const slot of targets) {
        const line = lines.find((items) => Math.abs(items[0]!.y - slot.y) < 4)
        if (line) line.push(slot)
        else lines.push([slot])
      }
      let cursor = 0
      const totalW = targets.reduce((sum, slot) => sum + slot.w, 0) || 1
      for (let li = 0; li < lines.length; li += 1) {
        const line = lines[li]!
        const lineW = line.reduce((sum, slot) => sum + slot.w, 0)
        const remainLines = lines.length - li
        const remainTokens = group.length - cursor
        const take = li === lines.length - 1 ? remainTokens : Math.max(1, Math.min(remainTokens - (remainLines - 1), Math.round((remainTokens * lineW) / totalW)))
        const chunk = group.slice(cursor, cursor + take)
        cursor += chunk.length
        const left = Math.min(...line.map((slot) => slot.x))
        const right = Math.max(...line.map((slot) => slot.x + slot.w))
        const weights = chunk.map((token) => Math.max(1, token.text.length))
        const total = weights.reduce((sum, weight) => sum + weight, 0) || 1
        let x = left
        chunk.forEach((token, index) => {
          const w = index === chunk.length - 1 ? Math.max(2, right - x) : Math.max(2, ((right - left) * weights[index]!) / total)
          out.push({ text: token.text, start: token.start, end: token.end, x, y: line[0]!.y, w, h: line[0]!.h })
          x += w
        })
      }
      return
    }
    const lines: (typeof targets)[] = []
    for (const slot of targets) {
      const line = lines.find((items) => Math.abs(items[0]!.y - slot.y) < 4)
      if (line) line.push(slot)
      else lines.push([slot])
    }
    const wordish = (slot: { w: number; h: number }) => slot.w >= Math.max(8, slot.h * 0.7)
    let cursor = 0
    for (let li = 0; li < lines.length; li += 1) {
      const line = lines[li]!
      const slots = line.filter(wordish)
      const remainLines = lines.length - li - 1
      const remainTokens = group.length - cursor
      const take = li === lines.length - 1 ? remainTokens : Math.min(remainTokens - remainLines, Math.max(slots.length, 0))
      const chunk = group.slice(cursor, cursor + Math.max(0, take))
      cursor += chunk.length
      let tokenAt = 0
      for (const slot of line) {
        if (wordish(slot) && tokenAt < chunk.length) {
          const token = chunk[tokenAt]!
          tokenAt += 1
          out.push({ text: token.text, start: token.start, end: token.end, x: slot.x, y: slot.y, w: slot.w, h: slot.h })
        } else {
          const anchor = chunk[Math.max(0, tokenAt - 1)]?.end ?? group[0]?.start ?? 0
          out.push({ text: '', start: anchor, end: anchor, x: slot.x, y: slot.y, w: slot.w, h: slot.h })
        }
      }
      // 这一行盒子比词少时，剩下的词先留给后面的行，避免整页错开。
      if (tokenAt < chunk.length) cursor -= chunk.length - tokenAt
    }
  }
  const wordSlots = mid.length ? mid : slots
  const slotH = wordSlots.map((slot) => slot.h).sort((a, b) => a - b)
  const med = slotH[slotH.length >> 1] || 12
  place(units, left)
  place(words, mergeLeadingNarrow(dropGutterSlots(wordSlots, med), med))
  place(pages, right)
  return out
}

function slicesOnLines(text: string, start: number, lines: VisualLine[]): Piece[] {
  const out: Piece[] = []
  const cuts = cutsFor(text.length, lines.map(lineWidth))
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const a = cuts[i] ?? 0
    const b = cuts[i + 1] ?? text.length
    if (b <= a) continue
    const sliceText = text.slice(a, b)
    const box = lineBox(line)
    const wordCuts = cutsFor(sliceText.length, line.words.map((word) => word.w))
    for (let w = 0; w < line.words.length; w += 1) {
      const wa = wordCuts[w] ?? 0
      const wb = wordCuts[w + 1] ?? sliceText.length
      const part = sliceText.slice(wa, wb)
      if (!part.trim()) continue
      const word = line.words[w]!
      out.push({
        text: part,
        start: start + a + wa,
        end: start + a + wb,
        x: word.x,
        y: box.y,
        w: word.w,
        h: box.h,
      })
    }
  }
  return out
}

function cutsFor(length: number, weights: number[]): number[] {
  const cuts = [0]
  const sum = weights.reduce((acc, w) => acc + Math.max(w, 0), 0) || weights.length || 1
  let acc = 0
  for (let i = 0; i < weights.length; i += 1) {
    acc += Math.max(weights[i], 0)
    const cut = i === weights.length - 1 ? length : Math.min(length, Math.round((acc / sum) * length))
    cuts.push(Math.max(cuts[cuts.length - 1]!, cut))
  }
  return cuts
}

/**
 * OCR 行对齐到视觉行。一行 OCR 可以盖住连续的多条视觉行（目录里 Unit 和两行单词常被认成一行）。
 * 对不上时返回 null，调用方退回整块。
 */
export function alignOcrToVisual(text: string, lines: readonly VisualLine[]): Piece[] | null {
  const ocr = ocrLinesOf(text)
  if (ocr.length === 0 || lines.length === 0) return null
  if (ocr.length === 1) return piecesOnLines(ocr[0]!.text, ocr[0]!.start, [...lines])
  if (ocr.length > lines.length) {
    return piecesOnLines(text, 0, [...lines])
  }
  const totalChars = ocr.reduce((sum, line) => sum + line.text.length, 0) || 1
  const totalWidth = lines.reduce((sum, line) => sum + lineWidth(line), 0) || 1
  const charW = totalWidth / totalChars
  const n = ocr.length
  const m = lines.length
  const inf = 1e15
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(inf))
  const take: number[][] = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(0))
  dp[0]![0] = 0
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < m; j += 1) {
      const base = dp[i]![j]!
      if (base >= inf) continue
      let width = 0
      const maxK = Math.min(6, m - j)
      for (let k = 1; k <= maxK; k += 1) {
        width += lineWidth(lines[j + k - 1]!)
        const expect = ocr[i]!.text.length * charW
        const cost = base + Math.abs(expect - width) / charW + (k - 1) * 0.35
        const ni = i + 1
        const nj = j + k
        if (cost < dp[ni]![nj]!) {
          dp[ni]![nj] = cost
          take[ni]![nj] = k
        }
      }
    }
  }
  if (dp[n]![m]! >= inf) return piecesOnLines(text, 0, [...lines])
  const spans: { line: OcrLine; from: number; to: number }[] = []
  let i = n
  let j = m
  while (i > 0) {
    const k = take[i]![j]!
    if (k <= 0) return piecesOnLines(text, 0, [...lines])
    spans.push({ line: ocr[i - 1]!, from: j - k, to: j })
    j -= k
    i -= 1
  }
  spans.reverse()
  const pieces: Piece[] = []
  for (const span of spans) {
    pieces.push(...piecesOnLines(span.line.text, span.line.start, lines.slice(span.from, span.to)))
  }
  return pieces.length ? pieces : null
}

function overlapsBlock(line: VisualLine, block: PdfOcrSpan, width: number, height: number): boolean {
  const top = block.y * height - height * 0.01
  const bottom = (block.y + block.height) * height + height * 0.01
  const left = block.x * width - width * 0.01
  const right = (block.x + block.width) * width + width * 0.01
  return line.words.some((word) => word.y + word.h >= top && word.y <= bottom && word.x <= right && word.x + word.w >= left)
}

function blockArea(block: PdfOcrSpan): number {
  return Math.max(0, block.width) * Math.max(0, block.height)
}

function wordCenterInBlock(word: VisualWord, block: PdfOcrSpan, width: number, height: number, pad: number): boolean {
  const cx = word.x + word.w / 2
  const cy = word.y + word.h / 2
  return (
    cx >= block.x * width - pad &&
    cx <= (block.x + block.width) * width + pad &&
    cy >= block.y * height - pad &&
    cy <= (block.y + block.height) * height + pad
  )
}

function wordOverlapArea(word: VisualWord, block: PdfOcrSpan, width: number, height: number): number {
  const left = Math.max(word.x, block.x * width)
  const right = Math.min(word.x + word.w, (block.x + block.width) * width)
  const top = Math.max(word.y, block.y * height)
  const bottom = Math.min(word.y + word.h, (block.y + block.height) * height)
  return Math.max(0, right - left) * Math.max(0, bottom - top)
}

/** 每个视觉词只归一个 OCR 块。重叠时取面积更小的块，避免左栏和黄框铺出两套盒子。 */
function bestBlockForWord(
  word: VisualWord,
  blocks: readonly PdfOcrSpan[],
  width: number,
  height: number,
): PdfOcrSpan | null {
  const pad = Math.max(2, Math.min(width, height) * 0.006)
  let best: PdfOcrSpan | null = null
  let bestArea = Infinity
  let bestOverlap = 0
  for (const block of blocks) {
    if (wordCenterInBlock(word, block, width, height, pad)) {
      const area = blockArea(block)
      if (area < bestArea) {
        best = block
        bestArea = area
      }
      continue
    }
    if (best && bestArea < Infinity) continue
    const overlap = wordOverlapArea(word, block, width, height)
    if (overlap > bestOverlap) {
      bestOverlap = overlap
      best = block
    }
  }
  return best
}

function visualLinesForBlock(
  visuals: readonly VisualLine[],
  block: PdfOcrSpan,
  blocks: readonly PdfOcrSpan[],
  width: number,
  height: number,
): VisualLine[] {
  const lines: VisualLine[] = []
  for (const line of visuals) {
    const words = line.words.filter((word) => bestBlockForWord(word, blocks, width, height) === block)
    if (words.length) lines.push({ words })
  }
  return lines
}

function toSpan(piece: Piece, base: number, pixelW: number, pixelH: number, pageW: number, pageH: number): PdfTextSpan | null {
  if (piece.text == null || piece.w <= 0 || piece.h <= 0) return null
  return {
    text: piece.text,
    start: base + piece.start,
    end: base + piece.end,
    x: (piece.x / pixelW) * pageW,
    y: (piece.y / pixelH) * pageH,
    width: (piece.w / pixelW) * pageW,
    height: (piece.h / pixelH) * pageH,
    angle: 0,
    advances: advancesFor(piece.text),
    originY: 1,
  }
}

/**
 * 原生文本层为空时，把 OCR 块铺成可选中片段。
 * 不需要拆的块保持一块；拆失败时也退回整块，避免选区消失。
 */
export function layoutOcrSpans(
  data: Uint8ClampedArray,
  pixelWidth: number,
  pixelHeight: number,
  blocks: readonly PdfOcrSpan[],
  pageWidth: number,
  pageHeight: number,
): PdfTextSpan[] {
  const needs = blocks.some((block) => ocrBlockNeedsSplit(block))
  const visuals = needs ? findVisualLines(data, pixelWidth, pixelHeight) : []
  const out: PdfTextSpan[] = []
  let cursor = 0
  for (const block of blocks) {
    let placed = false
    if (ocrBlockNeedsSplit(block) && visuals.length > 0) {
      const owned = visualLinesForBlock(visuals, block, blocks, pixelWidth, pixelHeight)
      const lines = owned.length ? owned : visuals.filter((line) => overlapsBlock(line, block, pixelWidth, pixelHeight))
      const pieces = lines.length ? alignOcrToVisual(block.text, lines) : null
      if (pieces && pieces.length > 1) {
        for (const piece of pieces) {
          const span = toSpan(piece, cursor, pixelWidth, pixelHeight, pageWidth, pageHeight)
          if (span) out.push(span)
        }
        placed = true
      }
    }
    if (!placed) {
      out.push({
        text: block.text,
        start: cursor,
        end: cursor + block.text.length,
        x: block.x * pageWidth,
        y: block.y * pageHeight,
        width: block.width * pageWidth,
        height: block.height * pageHeight,
        angle: 0,
        advances: advancesFor(block.text),
        originY: 1,
      })
    }
    cursor += block.text.length + 1
  }
  return out
}
