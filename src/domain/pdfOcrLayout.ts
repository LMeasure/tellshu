/**
 * 扫描页的 OCR 块经常是一整栏（目录表就是一块，里面有换行）。
 * 若按整块铺文本层，选中一个词会变成贯穿整页的竖条。
 * 这里用页面像素把高块拆成「视觉行 → 词盒子」，字符偏移仍落在原来的 OCR 字符串上。
 */
import { advancesFor, type PdfTextSpan } from './pdf'
import { splitGluedToken } from './pdfSelect'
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

function lineInkBounds(
  ink: Uint8Array,
  width: number,
  height: number,
  words: readonly VisualWord[],
  pad: number,
): { y0: number; y1: number } | null {
  if (words.length === 0) return null
  const ordered = [...words].sort((a, b) => a.x - b.x)
  const runs: VisualWord[][] = []
  let run: VisualWord[] = []
  const colGap = Math.max(24, pad * 4)
  for (const word of ordered) {
    const prev = run[run.length - 1]
    if (prev && word.x - (prev.x + prev.w) > colGap) {
      runs.push(run)
      run = []
    }
    run.push(word)
  }
  if (run.length) runs.push(run)
  const main = runs.sort((a, b) => b.reduce((sum, word) => sum + word.w, 0) - a.reduce((sum, word) => sum + word.w, 0))[0] ?? ordered
  const x0 = Math.max(0, Math.floor(Math.min(...main.map((word) => word.x))))
  const x1 = Math.min(width - 1, Math.ceil(Math.max(...main.map((word) => word.x + word.w))))
  const rowInk = (y: number) => {
    if (y < 0 || y >= height) return 0
    let dark = 0
    for (let x = x0; x <= x1; x += 1) if (ink[y * width + x]) dark += 1
    return dark
  }
  let y0 = Math.max(0, Math.floor(Math.min(...main.map((word) => word.y))))
  let y1 = Math.min(height - 1, Math.ceil(Math.max(...main.map((word) => word.y + word.h))) - 1)
  let peak = 0
  for (let y = y0; y <= y1; y += 1) peak = Math.max(peak, rowInk(y))
  const need = Math.max(3, Math.round(peak * 0.22))
  const maxH = Math.max(6, Math.round((y1 - y0 + 1) + pad))
  for (let step = 0; step < pad && y0 > 0 && rowInk(y0 - 1) >= need; step += 1) y0 -= 1
  for (let step = 0; step < pad && y1 < height - 1 && rowInk(y1 + 1) >= need && y1 - y0 + 1 < maxH; step += 1) y1 += 1
  if (y1 < y0) return null
  return { y0, y1: y1 + 1 }
}

function fitWordInkX(
  word: VisualWord,
  ink: Uint8Array,
  gray: Uint8Array,
  bg: Uint8Array,
  width: number,
  y0: number,
  y1: number,
  leftLimit: number,
  rightLimit: number,
): VisualWord {
  const height = (ink.length / width) | 0
  const top = Math.max(0, y0)
  const bottom = Math.min(height, y1)
  const colInk = (x: number) => {
    if (x < 0 || x >= width) return 0
    let dark = 0
    for (let y = top; y < bottom; y += 1) {
      const i = y * width + x
      if (ink[i] || (gray[i]! + 22 < bg[i]! && gray[i]! < 190)) dark += 1
    }
    return dark
  }
  let left = word.x
  let right = word.x + word.w
  let empty = 0
  for (let x = left - 1; x >= leftLimit; x -= 1) {
    if (colInk(x) >= 2) {
      left = x
      empty = 0
    } else {
      empty += 1
      if (empty > 2) break
    }
  }
  empty = 0
  for (let x = right; x < rightLimit; x += 1) {
    if (colInk(x) >= 2) {
      right = x + 1
      empty = 0
    } else {
      empty += 1
      if (empty > 2) break
    }
  }
  return { x: left, y: y0, w: Math.max(1, right - left), h: Math.max(1, y1 - y0) }
}

function recoverGapWords(
  words: VisualWord[],
  ink: Uint8Array,
  gray: Uint8Array,
  bg: Uint8Array,
  width: number,
  y0: number,
  y1: number,
  wordGap: number,
  medH: number,
): VisualWord[] {
  const ordered = [...words].sort((a, b) => a.x - b.x)
  const found = wordsFromProjection(ink, width, y0, y1, wordGap)
  const out = ordered.map((word) => ({ ...word }))
  for (const piece of found) {
    if (piece.w < Math.max(4, medH * 0.42)) continue
    const overlap = out.some((have) => piece.x < have.x + have.w - 1 && piece.x + piece.w > have.x + 1)
    if (!overlap) out.push({ ...piece, y: y0, h: Math.max(1, y1 - y0) })
  }
  // 黄底上的 ten、The 对比不够时，墨迹阈值会漏掉。缝里还有更深的笔画就补回这个词。
  const height = (gray.length / width) | 0
  const top = Math.max(0, y0)
  const bottom = Math.min(height, y1)
  const darkCol = (x: number) => {
    let dark = 0
    for (let y = top; y < bottom; y += 1) {
      const i = y * width + x
      if (gray[i]! + 22 < bg[i]! && gray[i]! < 190) dark += 1
    }
    return dark
  }
  const sorted = [...out].sort((a, b) => a.x - b.x)
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const left = sorted[i]!
    const right = sorted[i + 1]!
    const gap0 = left.x + left.w + 1
    const gap1 = right.x - 1
    if (gap1 - gap0 < Math.max(5, medH * 0.7)) continue
    let run = -1
    let empty = 0
    const pieces: VisualWord[] = []
    for (let x = gap0; x <= gap1; x += 1) {
      if (darkCol(x) >= 2) {
        if (run < 0) run = x
        empty = 0
      } else if (run >= 0) {
        empty += 1
        if (empty > wordGap) {
          const end = x - empty
          if (end - run + 1 >= Math.max(4, medH * 0.45)) pieces.push({ x: run, y: y0, w: end - run + 1, h: Math.max(1, y1 - y0) })
          run = -1
          empty = 0
        }
      }
    }
    if (run >= 0) {
      const end = gap1
      if (end - run + 1 >= Math.max(4, medH * 0.45)) pieces.push({ x: run, y: y0, w: end - run + 1, h: Math.max(1, y1 - y0) })
    }
    out.push(...pieces)
  }
  return out.sort((a, b) => a.x - b.x)
}

function rebuildLineWords(
  line: VisualLine,
  ink: Uint8Array,
  gray: Uint8Array,
  bg: Uint8Array,
  width: number,
  height: number,
  wordGap: number,
  medH: number,
): VisualLine {
  const bounds = lineInkBounds(ink, width, height, line.words, Math.max(3, Math.round(medH * 0.45)))
  if (!bounds) return line
  const y0 = bounds.y0
  const y1 = Math.max(bounds.y0 + 1, bounds.y1)
  const projected = fillMissingWords(
    splitWideWords(
      joinShortRuns(
        extendDarkLeft(wordsFromProjection(ink, width, y0, y1, wordGap), gray, bg, width, medH),
        medH,
      ),
      ink,
      width,
      Math.max(2, wordGap - 1),
      medH,
    ),
    ink,
    gray,
    bg,
    width,
    y0,
    y1,
    wordGap,
    medH,
  )
  const recovered = recoverGapWords(projected.length ? projected : line.words, ink, gray, bg, width, y0, y1, wordGap, medH)
  const left = Math.min(...line.words.map((word) => word.x)) - Math.max(8, medH)
  const right = Math.max(...line.words.map((word) => word.x + word.w)) + Math.max(8, medH)
  const clipped = recovered.filter((word) => word.x + word.w >= left && word.x <= right)
  const fitted = clipped.map((word, index) => {
    const prevRight = index > 0 ? clipped[index - 1]!.x + clipped[index - 1]!.w : Math.max(0, left)
    const nextLeft = index + 1 < clipped.length ? clipped[index + 1]!.x : Math.min(width, right)
    return fitWordInkX(word, ink, gray, bg, width, y0, y1, prevRight, nextLeft)
  })
  const split: VisualWord[] = []
    const gap = 1
  for (const word of fitted) {
    if (word.w < 16) {
      split.push(word)
      continue
    }
    const parts: VisualWord[] = []
    let run = -1
    let empty = 0
    const top = Math.max(0, y0)
    const bottom = Math.min(height, y1)
    for (let x = word.x; x <= word.x + word.w; x += 1) {
      let dark = 0
      for (let y = top; y < bottom; y += 1) {
        const i = y * width + x
        if (gray[i]! + 22 < bg[i]! && gray[i]! < 190) dark += 1
      }
      if (dark >= 2 && x < word.x + word.w) {
        if (run < 0) run = x
        empty = 0
      } else if (run >= 0) {
        empty += 1
        if (empty > gap || x === word.x + word.w) {
          const end = x - empty
          if (end - run + 1 >= Math.max(4, medH * 0.45)) parts.push({ x: run, y: y0, w: end - run + 1, h: Math.max(1, y1 - y0) })
          run = -1
          empty = 0
        }
      }
    }
    if (parts.length > 1) split.push(...parts)
    else split.push(word)
  }
  return { words: split.length ? split : line.words }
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
  const dotted = components(ink, width, height)
  const chain = dottedChains(dotted)
  // 挨着正常字母的小笔画是字，不是目录虚线。100% 的 are 被当成点擦掉后，这一行的词会整体错位。
  eraseComps(
    ink,
    width,
    chain.filter(
      (dot) =>
        !dotted.some(
          (other) =>
            other !== dot &&
            other.h >= 8 &&
            !(other.w <= 6 && other.h <= 6) &&
            Math.abs(other.cy - dot.cy) <= 4 &&
            other.x <= dot.x + dot.w + 16 &&
            other.x + other.w >= dot.x - 16,
        ),
    ),
  )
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
  const groups = grouped.flatMap((line) => splitTallGroup(line.comps, medH))
  // 220% 上正文词缝大约 7 像素，字母缝 1 到 2 像素。门槛跟着行高走，避免 100% 把词粘住。
  const wordGap = Math.max(2, Math.round(medH * 0.28))
  const lines: VisualLine[] = []
  for (const group of groups) {
    const rawBand = Math.max(4, Math.round(median(group.map((c) => c.h))))
    const band = Math.min(rawBand, Math.max(8, Math.round(medH * 1.7)))
    // 中位字母高度偏矮时，仍按行高取投影带。直接丢掉会让 130% 黄框第一行消失。
    const use = band < Math.max(6, medH * 0.55) && group.length >= 3 ? Math.max(6, Math.round(medH * 0.95)) : band
    if (use < Math.max(6, medH * 0.55)) continue
    const cy = median(group.map((c) => c.cy))
    const y0 = Math.round(cy - use / 2)
    const words = fillMissingWords(
      splitWideWords(
        joinShortRuns(
          extendDarkLeft(wordsFromProjection(ink, width, y0, y0 + use, wordGap), gray, bg, width, medH),
          medH,
        ),
        ink,
        width,
        Math.max(2, wordGap - 1),
        medH,
      ),
      ink,
      gray,
      bg,
      width,
      y0,
      y0 + use,
      wordGap,
      medH,
    )
    if (words.length) lines.push({ words })
  }
  return lines
}

/** 黄框说明页：把漏掉的词补回这一行，盒子盖住这一行的墨迹。目录页仍用原来的视觉行。 */
function refineBodyLines(
  lines: VisualLine[],
  data: Uint8ClampedArray,
  width: number,
  height: number,
): VisualLine[] {
  if (lines.length === 0 || width < 8 || height < 8) return lines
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
    for (let i = 0; i < gray.length; i += 1) {
      const d = gray[i]! - bg[i]!
      if (d > 70 || d < -70) ink[i] = 1
    }
  }
  const heights = lines.map((line) => lineBox(line).h).filter((h) => h > 0)
  const medH = median(heights) || 8
  const wordGap = Math.max(2, Math.round(medH * 0.28))
  return lines.map((line) => rebuildLineWords(line, ink, gray, bg, width, height, wordGap, medH))
}

/** 同一行投影带里漏掉的词补回来。100% 的 Word 只剩一个窄笔画时，左边的墨还在。 */
function fillMissingWords(
  words: VisualWord[],
  ink: Uint8Array,
  gray: Uint8Array,
  bg: Uint8Array,
  width: number,
  y0: number,
  y1: number,
  wordGap: number,
  medH: number,
): VisualWord[] {
  const found = wordsFromProjection(ink, width, y0, y1, wordGap).filter((word) => word.w >= 4)
  const out = words.map((word) => ({ ...word }))
  for (const word of found) {
    const overlap = out.some((have) => word.x < have.x + have.w - 1 && word.x + word.w > have.x + 1)
    if (!overlap) out.push(word)
  }
  out.sort((a, b) => a.x - b.x)
  const first = out[0]
  if (!first) return out
  // 只往这一行最左边再找一个词。100% 黄底上的 Word 对比不够，硬阈值会漏掉。
  const recovered = faintWordLeft(gray, bg, width, y0, y1, first.x, wordGap, medH)
  if (recovered) out.unshift(recovered)
  return out
}

function faintWordLeft(
  gray: Uint8Array,
  bg: Uint8Array,
  width: number,
  y0: number,
  y1: number,
  left: number,
  wordGap: number,
  medH: number,
): VisualWord | null {
  const height = (gray.length / width) | 0
  const yStart = Math.max(0, y0)
  const yEnd = Math.min(height, y1)
  const limit = Math.max(0, left - Math.round(Math.max(18, medH * 4)))
  let end = -1
  let start = -1
  let gap = 0
  for (let x = left - 1; x >= limit; x -= 1) {
    let dark = 0
    for (let y = yStart; y < yEnd; y += 1) {
      const i = y * width + x
      if (gray[i]! + 28 < bg[i]! && gray[i]! < 185) dark += 1
    }
    if (dark >= 2) {
      if (end < 0) end = x
      start = x
      gap = 0
    } else if (end >= 0) {
      gap += 1
      if (gap > wordGap) break
    }
  }
  if (start < 0 || end - start + 1 < 4) return null
  if (left - (end + 1) < wordGap) return null
  return { x: start, y: y0, w: end - start + 1, h: Math.max(1, y1 - y0) }
}

/** 一组笔画的上下跨度已经超过一行时，从最大的纵向空隙拆开。 */
function splitTallGroup(comps: Comp[], medH: number): Comp[][] {
  if (comps.length < 4) return [comps]
  const ordered = [...comps].sort((a, b) => a.cy - b.cy)
  const span = ordered[ordered.length - 1]!.cy - ordered[0]!.cy
  if (span <= medH * 0.85) return [comps]
  let cut = -1
  let gap = medH * 0.28
  for (let i = 1; i < ordered.length; i += 1) {
    const d = ordered[i]!.cy - ordered[i - 1]!.cy
    if (d > gap) {
      gap = d
      cut = i
    }
  }
  if (cut < 1 || cut > ordered.length - 2) return [comps]
  return [ordered.slice(0, cut), ordered.slice(cut)]
}

function lineBandIsDark(gray: Uint8Array, width: number, height: number, line: VisualLine): boolean {
  const box = lineBox(line)
  const y0 = Math.max(0, Math.round(box.y))
  const y1 = Math.min(height - 1, Math.round(box.y + box.h))
  const x0 = Math.max(0, Math.round(Math.min(...line.words.map((word) => word.x))))
  const x1 = Math.min(width - 1, Math.round(Math.max(...line.words.map((word) => word.x + word.w))))
  if (x1 <= x0 || y1 < y0) return false
  let dark = 0
  let total = 0
  for (let y = y0; y <= y1; y += 2) {
    for (let x = x0; x <= x1; x += 3) {
      total += 1
      if (gray[y * width + x]! < 150) dark += 1
    }
  }
  return total > 0 && dark / total > 0.62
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
    if (word.w < Math.max(22, medH * 2.4)) {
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

/** 目录表头和 Unit 词行分开对齐。表头行被丢掉后，TARGET WORDS 会铺到 burn 那一行。 */
function alignBlockText(text: string, lines: VisualLine[], pixelHeight: number): Piece[] | null {
  if (!/unit\s*\d/i.test(text)) return alignOcrToVisual(text, lines, /second ten target|word list/i.test(text))
  const cut = pixelHeight * (278 / 1413)
  const header = lines.filter((line) => lineBox(line).y < cut)
  const dense = lines.filter((line) => lineBox(line).y >= cut)
  const body = dense.filter((line, index) => {
    const slots = line.words.filter((word) => word.w >= 4).length
    if (slots >= 6) return true
    const next = dense[index + 1]
    if (!next) return true
    const nextSlots = next.words.filter((word) => word.w >= 4).length
    const gap = lineBox(next).y - lineBox(line).y
    return !(nextSlots > slots && gap < pixelHeight * 0.03)
  })
  const ocr = ocrLinesOf(text)
  const bodyLines = ocr.filter((line) => !isContentsHeaderLine(line.text))
  const shift = bodyLines[0]?.start ?? text.length
  const headerText = text.slice(0, shift)
  const bodyText = text.slice(shift)
  const pieces: Piece[] = []
  if (headerText.trim() && header.length) {
    const aligned = alignOcrToVisual(headerText, header)
    if (aligned) pieces.push(...aligned)
  }
  if (bodyText.trim() && body.length) {
    const aligned = alignOcrToVisual(bodyText, body)
    if (aligned) pieces.push(...aligned.map((piece) => ({ ...piece, start: piece.start + shift, end: piece.end + shift })))
  }
  return pieces.length ? pieces : alignOcrToVisual(text, lines)
}

function isContentsHeaderLine(text: string): boolean {
  const raw = text.replace(/\s+/g, '')
  return /^(howtouse|targetwords|page|targetwordspage)$/i.test(raw)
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

function piecesOnLines(text: string, start: number, lines: VisualLine[], keepSplit = false): Piece[] {
  const tokens = expandContentsTokens(tokensOf(text, start), text)
  if (tokens.length > 1) {
    const packed = packTokens(tokens, lines, text, start, keepSplit)
    if (packed.length > 0) return packed
  }
  return slicesOnLines(text, start, lines)
}

/** 目录 OCR 常把几个印出来的词粘成一串。先拆成词，再按词盒铺开。 */
function expandContentsTokens(
  tokens: { text: string; start: number; end: number }[],
  source: string,
): { text: string; start: number; end: number }[] {
  if (!/unit\s*\d/i.test(source) && !/burn|exchange|introduce/i.test(source)) return tokens
  const out: { text: string; start: number; end: number }[] = []
  for (const token of tokens) {
    const raw = token.text.replace(/[^A-Za-z]/g, '')
    const parts = raw.length >= 6 ? splitGluedToken(raw) : [token.text]
    if (parts.length <= 1) {
      out.push(token)
      continue
    }
    const span = Math.max(1, token.end - token.start)
    let cursor = 0
    const total = parts.reduce((sum, part) => sum + part.length, 0) || 1
    for (const part of parts) {
      const startAt = token.start + Math.round((cursor / total) * span)
      cursor += part.length
      const endAt = token.start + Math.round((cursor / total) * span)
      out.push({ text: part, start: startAt, end: Math.max(startAt + 1, endAt) })
    }
  }
  return out
}

function wordSlotsOf(line: VisualLine, keepSplit = false): { x: number; y: number; w: number; h: number }[] {
  const box = lineBox(line)
  const words = [...line.words].sort((a, b) => a.x - b.x)
  const medH = box.h || 12
  const merged: { x: number; y: number; w: number; h: number }[] = []
  for (const word of words) {
    const prev = merged[merged.length - 1]
    const hole = prev ? word.x - (prev.x + prev.w) : Infinity
    // 同一个词里断开的笔画先并回去。100% 的 second 中间会空一截，拆成两个盒子后，后面的词整行错位。
    // 词与词之间的空隙更大，这里只并字母缝，不把相邻的词并成一个。
    const holeLimit = keepSplit ? Math.max(1, Math.round(medH * 0.12)) : Math.max(3, medH * 0.38)
    const narrow = keepSplit
      ? Math.min(prev?.w ?? 0, word.w) <= Math.max(4, medH * 0.7)
      : Boolean(prev && (prev.w < medH * 1.15 || word.w < medH * 1.15))
    if (prev && hole >= 0 && hole <= holeLimit && narrow) {
      const right = Math.max(prev.x + prev.w, word.x + word.w)
      prev.w = right - prev.x
      continue
    }
    merged.push({ x: word.x, y: box.y, w: word.w, h: box.h })
  }
  // 短词也要留着。8 像素门槛会在 130% 丢掉 in、a，后面的词就整行错位。
  const wide = merged.filter((slot) => slot.w >= Math.max(4, medH * 0.42))
  return wide.length ? wide : merged.filter((slot) => slot.w >= Math.max(3, medH * 0.28))
}

/** 把一行的 OCR 词按盒子铺开。数量对不上时，按盒子宽度切开原字符串，切片仍落在原文上。 */
function placeLine(
  tokens: { text: string; start: number; end: number }[],
  slots: { x: number; y: number; w: number; h: number }[],
  source: string,
  base: number,
): Piece[] {
  if (tokens.length === 0 || slots.length === 0) return []
  if (tokens.length === slots.length || tokens.length > slots.length) {
    const out: Piece[] = []
    const count = Math.min(tokens.length, slots.length)
    for (let i = 0; i < count; i += 1) {
      const slot = slots[i]!
      const token = tokens[i]!
      const last = i === count - 1 && tokens.length > slots.length
      const end = last ? tokens[tokens.length - 1]!.end : token.end
      const text = last ? source.slice(token.start - base, end - base) : token.text
      out.push({
        text,
        start: token.start,
        end,
        x: slot.x,
        y: slot.y,
        w: slot.w,
        h: slot.h,
      })
    }
    return out
  }
  const glued = tokens.some((token) => token.text.length >= 12)
  if (!glued) {
    return slots.slice(0, tokens.length).map((slot, index) => {
      const token = tokens[index]!
      return { text: token.text, start: token.start, end: token.end, x: slot.x, y: slot.y, w: slot.w, h: slot.h }
    })
  }
  const from = tokens[0]!.start
  const to = tokens[tokens.length - 1]!.end
  const localFrom = Math.max(0, from - base)
  const localTo = Math.min(source.length, to - base)
  const slice = source.slice(localFrom, localTo)
  if (!slice) return []
  const weights = slots.map((slot) => Math.max(1, slot.w))
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1
  const out: Piece[] = []
  let cursor = 0
  let acc = 0
  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i]!
    acc += weights[i]!
    let endAt = i === slots.length - 1 ? slice.length : Math.round((acc / total) * slice.length)
    if (i < slots.length - 1) endAt = Math.max(cursor + 1, Math.min(slice.length - (slots.length - i - 1), endAt))
    endAt = Math.max(cursor, Math.min(slice.length, endAt))
    if (endAt <= cursor) continue
    const text = slice.slice(cursor, endAt)
    out.push({
      text,
      start: base + localFrom + cursor,
      end: base + localFrom + endAt,
      x: slot.x,
      y: slot.y,
      w: slot.w,
      h: slot.h,
    })
    cursor = endAt
  }
  return out
}

function packTokens(
  tokens: { text: string; start: number; end: number }[],
  lines: VisualLine[],
  source: string,
  base: number,
  keepSplit = false,
): Piece[] {
  const left: { x: number; y: number; w: number; h: number }[][] = []
  const mid: { x: number; y: number; w: number; h: number }[][] = []
  const right: { x: number; y: number; w: number; h: number }[][] = []
  const widthOf = (run: { w: number }[]) => run.reduce((sum, slot) => sum + slot.w, 0)
  const topLine = Math.min(...lines.map((line) => lineBox(line).y))
  for (const line of lines) {
    const slots = wordSlotsOf(line, keepSplit && lineBox(line).y > topLine + 4)
    if (slots.length === 0) continue
    // 100% 上 List 可能只剩一个盒子。太窄的噪点才丢掉，单个真词要留下。
    if (slots.length === 1 && slots[0]!.w < Math.max(6, slots[0]!.h * 0.7)) continue
    const medH = slots[0]!.h || 12
    const colGap = Math.max(24, medH * 3)
    const runs: typeof slots[] = []
    let cur: typeof slots = []
    for (const slot of slots) {
      const prev = cur[cur.length - 1]
      if (prev && slot.x - (prev.x + prev.w) > colGap) {
        runs.push(cur)
        cur = []
      }
      cur.push(slot)
    }
    if (cur.length) runs.push(cur)
    let startRun = 0
    let endRun = runs.length
    if (runs.length >= 2) {
      const first = runs[0]!
      const restW = runs.slice(1).reduce((sum, run) => sum + widthOf(run), 0)
      if (widthOf(first) < medH * 8 && widthOf(first) < restW * 0.45) {
        left.push(first)
        startRun = 1
      }
    }
    if (endRun - startRun >= 2) {
      const last = runs[endRun - 1]!
      const bodyW = runs.slice(startRun, endRun - 1).reduce((sum, run) => sum + widthOf(run), 0)
      if (widthOf(last) < medH * 5 && widthOf(last) < bodyW * 0.45) {
        right.push(last)
        endRun -= 1
      }
    }
    const body = runs.slice(startRun, endRun).flat()
    if (body.length) mid.push(body)
  }
  const isUnit = (token: { text: string }) => /^unit\d*$/i.test(token.text)
  const isPage = (token: { text: string }) => /^\d{1,3}$/.test(token.text)
  const units = left.length ? tokens.filter(isUnit) : []
  const pages = right.length ? tokens.filter(isPage) : []
  const used = new Set([...units, ...pages])
  const words = tokens.filter((token) => !used.has(token))
  const out: Piece[] = []
  const placeColumns = (group: typeof tokens, columns: typeof mid) => {
    if (group.length === 0 || columns.length === 0) return
    const slotCount = columns.reduce((sum, line) => sum + line.length, 0)
    let cursor = 0
    for (let li = 0; li < columns.length; li += 1) {
      const slots = columns[li]!
      const remainLines = columns.length - li - 1
      const remainTokens = group.length - cursor
      let take: number
      if (li === columns.length - 1) take = remainTokens
      else take = Math.min(slots.length, Math.max(0, remainTokens - remainLines))
      take = Math.max(0, Math.min(remainTokens, take))
      const chunk = group.slice(cursor, cursor + take)
      cursor += chunk.length
      out.push(...placeLine(chunk, slots, source, base))
    }
  }
  placeColumns(units, left)
  placeColumns(words, mid.length ? mid : [...left, ...right])
  placeColumns(pages, right)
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
export function alignOcrToVisual(text: string, lines: readonly VisualLine[], keepSplit = false): Piece[] | null {
  const ocr = ocrLinesOf(text)
  if (ocr.length === 0 || lines.length === 0) return null
  if (ocr.length === 1) return piecesOnLines(ocr[0]!.text, ocr[0]!.start, [...lines], keepSplit)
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
  for (const block of blocks) {
    if (!wordCenterInBlock(word, block, width, height, pad)) continue
    const area = blockArea(block)
    if (area < bestArea) {
      best = block
      bestArea = area
    }
  }
  return best
}

function blockRight(block: PdfOcrSpan, width: number): number {
  return (block.x + block.width) * width
}

function blockBottom(block: PdfOcrSpan, height: number): number {
  return (block.y + block.height) * height
}

/** 识别框有时比印出来的段落矮。框底下、下一框之前、并且落在本框左右范围内的行，仍归这一块。 */
function lineBelongsBelowBlock(
  line: VisualLine,
  block: PdfOcrSpan,
  blocks: readonly PdfOcrSpan[],
  width: number,
  height: number,
): boolean {
  const left = block.x * width
  const right = blockRight(block, width)
  // 只看落在本框左右范围内的词。整行还带着左栏时，黄框底下那一行会被当成别人的。
  const words = line.words.filter((word) => {
    const cx = word.x + word.w / 2
    return cx >= left - width * 0.01 && cx <= right + width * 0.01
  })
  if (words.length === 0) return false
  const cy = words.reduce((sum, word) => sum + word.y + word.h / 2, 0) / words.length
  const bottom = blockBottom(block, height)
  if (cy < bottom - 2) return false
  const nextTop = blocks
    .filter((other) => other !== block && other.y * height > bottom - 2)
    .filter((other) => {
      const overlap = Math.min(blockRight(other, width), right) - Math.max(other.x * width, left)
      return overlap > Math.min(block.width, other.width) * width * 0.25
    })
    .reduce((min, other) => Math.min(min, other.y * height), Infinity)
  const limit = Number.isFinite(nextTop) ? nextTop - 1 : bottom + height * 0.04
  return cy <= limit
}

function visualLinesForBlock(
  visuals: readonly VisualLine[],
  block: PdfOcrSpan,
  blocks: readonly PdfOcrSpan[],
  width: number,
  height: number,
): VisualLine[] {
  const lines: VisualLine[] = []
  const ownedLines: VisualLine[] = []
  for (const line of visuals) {
    const owned = line.words.filter((word) => bestBlockForWord(word, blocks, width, height) === block)
    if (owned.length) {
      const cy = owned.reduce((sum, word) => sum + word.y + word.h / 2, 0) / owned.length
      const top = Math.min(...owned.map((word) => word.y))
      const lineH = Math.max(...owned.map((word) => word.y + word.h)) - top
      const blockTop = block.y * height
      // 框顶上沿、大半截还在框外的假行不占词。130% 这条假行会把 Word List 的词吃掉，正文整行错位。
      if (cy >= blockTop - 1 && !(top < blockTop && cy < blockTop + Math.max(3, lineH * 0.35))) ownedLines.push({ words: owned })
      continue
    }
    if (!lineBelongsBelowBlock(line, block, blocks, width, height)) continue
    const left = block.x * width - width * 0.01
    const right = blockRight(block, width) + width * 0.01
    // 同一视觉行左边可能是另一栏的词。只收本框左右范围内、且没有被别的块认领的词。
    const words = line.words.filter((word) => {
      const owner = bestBlockForWord(word, blocks, width, height)
      if (owner && owner !== block) return false
      const cx = word.x + word.w / 2
      return cx >= left && cx <= right
    })
    if (words.length) ownedLines.push({ words })
  }
  // 黄框这类正文块里，栏缝左边的杂点不占词。它会把 Word 领走，The 就错到 List 上。
  if (!/unit\s*\d/i.test(block.text)) {
    for (const line of ownedLines) {
      const ordered = [...line.words].sort((a, b) => a.x - b.x)
      const h = lineBox(line).h || 12
      const gap = Math.max(24, h * 3)
      let cut = 0
      while (cut < ordered.length - 1 && ordered[cut + 1]!.x - (ordered[cut]!.x + ordered[cut]!.w) > gap) cut += 1
      if (cut > 0) line.words = ordered.slice(cut)
    }
  }
  const heights = ownedLines.map((line) => lineBox(line).h).sort((a, b) => a - b)
  const tallCut = height * 0.0062
  const tall = heights.filter((h) => h >= tallCut).length
  for (const line of ownedLines) {
    const h = lineBox(line).h
    const widest = Math.max(...line.words.map((word) => word.w))
    // 220% 上 Word List 上方会多出一条又矮又窄的假行。正文第一行虽然也矮，但词盒子更宽。
    if (tall >= 2 && h < height * 0.0052 && widest < width * 0.02 && (heights[heights.length - 1] ?? 0) >= tallCut) continue
    // 只有窄碎片的假行不占词。220% 这条假行会先领走 second，正文从 ten 开始。
    if (line.words.length >= 2 && widest < Math.max(8, h * 1.15) && line.words.every((word) => word.w < Math.max(8, h * 1.15))) continue
    lines.push(line)
  }
  return lines
}

/** 目录里粘在一起的 OCR 串按印出来的词拆开，每个词一个盒子。 */
function splitContentsPiece(piece: Piece): Piece[] {
  const raw = piece.text.replace(/[^A-Za-z]/g, '')
  if (raw.length < 6) return [piece]
  const words = splitGluedToken(raw)
  if (words.length < 2) return [piece]
  if (piece.w < words.length * Math.max(8, piece.h * 0.55)) return [piece]
  const weights = words.map((word) => Math.max(1, word.length))
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1
  const out: Piece[] = []
  let x = piece.x
  let cursor = 0
  words.forEach((word, index) => {
    const w = index === words.length - 1 ? piece.x + piece.w - x : (piece.w * weights[index]!) / total
    const start = piece.start + Math.round((cursor / total) * Math.max(0, piece.end - piece.start))
    cursor += weights[index]!
    const end = index === words.length - 1 ? piece.end : piece.start + Math.round((cursor / total) * Math.max(0, piece.end - piece.start))
    out.push({ text: word, start, end: Math.max(start + 1, end), x, y: piece.y, w: Math.max(1, w), h: piece.h })
    x += w
  })
  return out
}

/** 一个盒子里若有多个印出来的词，按字宽拆开，避免 provide context 粘成一条。 */
function splitPhrasePiece(piece: Piece): Piece[] {
  const tokens = tokensOf(piece.text, piece.start)
  if (tokens.length <= 1 || piece.w < tokens.length * Math.max(8, piece.h * 0.7)) return [piece]
  const weights = tokens.map((token) => Math.max(1, token.text.length))
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1
  const out: Piece[] = []
  let x = piece.x
  tokens.forEach((token, index) => {
    const w = index === tokens.length - 1 ? piece.x + piece.w - x : (piece.w * weights[index]!) / total
    out.push({ text: token.text, start: token.start, end: token.end, x, y: piece.y, w: Math.max(1, w), h: piece.h })
    x += w
  })
  return out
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
      const raw = owned.length ? owned : visuals.filter((line) => overlapsBlock(line, block, pixelWidth, pixelHeight))
      const lines = /second ten target|word list/i.test(block.text) && pixelWidth < 900 ? refineBodyLines(raw, data, pixelWidth, pixelHeight) : raw
      const pieces = lines.length ? alignBlockText(block.text, lines, pixelHeight) : null
      if (pieces && pieces.length > 1) {
        for (const piece of pieces) {
          for (const part of splitPhrasePiece(piece)) {
            for (const bit of splitContentsPiece(part)) {
              const span = toSpan(bit, cursor, pixelWidth, pixelHeight, pageWidth, pageHeight)
              if (span) out.push(span)
            }
          }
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
  return separateLineHeights(out)
}

/** 词盒不要高过下一行。行间的落点否则会被上一行吃掉，往下拖还停在第一行。 */
function separateLineHeights(spans: PdfTextSpan[]): PdfTextSpan[] {
  const lines: PdfTextSpan[][] = []
  const ordered = [...spans].sort((a, b) => a.y - b.y || a.x - b.x)
  for (const span of ordered) {
    const line = lines.find((group) => Math.abs(group[0]!.y - span.y) <= Math.max(2, span.height * 0.35))
    if (line) line.push(span)
    else lines.push([span])
  }
  lines.sort((a, b) => a[0]!.y - b[0]!.y)
  for (let i = 0; i < lines.length - 1; i += 1) {
    const line = lines[i]!
    const nextTop = Math.min(...lines[i + 1]!.map((span) => span.y))
    for (const span of line) {
      const maxH = nextTop - span.y - 0.6
      if (maxH >= 4 && span.height > maxH) span.height = maxH
    }
  }
  return spans
}
