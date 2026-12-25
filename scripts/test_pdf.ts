/**
 * PDF 只读标注层单测（fake-indexeddb 真实 Dexie 路径）
 * ------------------------------------------------------------------
 * 覆盖：
 *   1. 纯函数：矩阵变换 / 页文本与 span 偏移 / 搜索 / 翻译分块 / 选区矩形 / 选区区间
 *   2. 存储：PDF 原件 Blob 与逐页文本落库、零新增 version 的行内字段可读写
 *   3. 标注：source='pdf' 过滤、增删改、owner='guest'、删素材级联清理
 *   4. 路由分流：PDF 去 /pdf/:id，其余仍去 /reader/:id
 * 运行：npx tsx scripts/test_pdf.ts
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  advancesFor,
  buildPageText,
  chunkForTranslation,
  effectivePdfPages,
  normalizeRects,
  rectToCss,
  resolveSelectionRange,
  searchPages,
  spansInRange,
  transformMatrix,
  type PdfTextItem,
  type PdfTextSpan,
} from '../src/domain/pdf'
import {
  charWidthsForItems,
  composeMarkerSlices,
  glyphsFromShowTextArgs,
  mixMarkerRgb,
  offsetAtPoint,
  lineBandsForRanges,
  lineBandsForSpans,
  pickSpansForDrag,
  wordsInVisualOrder,
  paintMarkerLayers,
  rectsCoveringRanges,
  snapRangeToWords,
  wordUnitsInRange,
} from '../src/domain/pdfSelect'
import { storage } from '../src/services/storage'
import {
  deleteReading,
  getReading,
  getShelfBooks,
  saveReading,
  updatePdfOcrIndex,
  updatePdfTranslations,
} from '../src/domain/learning'
import { ocrFailureMessage, pendingOcrPages } from '../src/domain/pdfOcr'
import { alignOcrToVisual, findVisualLines, layoutOcrSpans, ocrBlockNeedsSplit } from '../src/domain/pdfOcrLayout'
import {
  addPdfAnnotation,
  deletePdfAnnotation,
  listPdfAnnotations,
  readingHref,
  updatePdfAnnotation,
} from '../src/domain/pdfAnnotations'

let failed = 0
function assert(cond: boolean, msg: string) {
  if (cond) console.log('  ✓', msg)
  else {
    console.error('  ✗', msg)
    failed++
  }
}
function eq(actual: unknown, expected: unknown, msg: string) {
  assert(actual === expected, `${msg}（实际 ${String(actual)}，期望 ${String(expected)}）`)
}

function item(str: string, x: number, y: number, width: number): PdfTextItem {
  return { str, transform: [10, 0, 0, 10, x, y], width }
}

console.log('PDF 纯函数')
const tx = transformMatrix([2, 0, 0, -2, 0, 800], [1, 0, 0, 1, 10, 20])
eq(String(tx), String([2, 0, 0, -2, 20, 760]), '矩阵变换按 pdf.js 同语义计算')

const page = buildPageText(
  [item('Hello', 10, 700, 40), item('world', 90, 700, 40), item('Next', 10, 670, 32)],
  [2, 0, 0, -2, 0, 1600],
)
eq(page.text, 'Hello worldNext', '相邻文本项按间隙补空格，换行不臆造')
eq(page.spans.length, 3, '三个文本项生成三个可选中片段')
eq(page.spans[0]!.start, 0, '首片段从 0 开始')
eq(page.spans[1]!.start, 6, '补空格后第二片段偏移正确')
eq(page.spans[1]!.end, 11, '片段结束偏移正确')
eq(page.spans[0]!.y, 1600 - 700 * 2 - 20, '片段 top 按 viewport 变换换算')
assert(page.spans.every((s) => s.width > 0 && s.height > 0), '片段有正宽高')
eq(buildPageText([], [1, 0, 0, -1, 0, 100]).text, '', '无文本层的页如实返回空串')

const hits = searchPages(['Alpha beta ALPHA', 'no match', 'alpha again'], 'ALPHA')
eq(hits.length, 3, '搜索大小写不敏感且跨页')
eq(hits[0]!.page, 1, '页码从 1 开始')
eq(hits[2]!.page, 3, '第三页命中页码正确')
eq(searchPages(['abc'], '  ').length, 0, '空查询不返回结果')
eq(searchPages(['abc'], 'z').length, 0, '未命中不返回假结果')
assert(hits[0]!.excerpt.includes('Alpha beta'), '命中带原文上下文')

eq(chunkForTranslation('', 10).length, 0, '空文本不分块')
eq(chunkForTranslation('short text', 100)[0], 'short text', '短文本原样返回')
const chunks = chunkForTranslation('A sentence. B sentence. C sentence.', 20)
assert(chunks.length >= 2 && chunks.every((c) => c.length <= 20), '长文本按句切且每块不超限')
const hard = chunkForTranslation('x'.repeat(45), 20)
eq(hard.length, 3, '超长无标点文本按上限硬切')
assert(hard.every((c) => c.length <= 20), '硬切每块不超限')

const rects = normalizeRects(
  [{ left: 110, top: 60, right: 150, bottom: 80 }, { left: 95, top: 40, right: 110, bottom: 60 }],
  { left: 100, top: 50, width: 100, height: 100 },
)
eq(rects.length, 2, '两个矩形都保留')
assert(Math.abs(rects[0]!.x - 0.1) < 1e-9 && Math.abs(rects[0]!.w - 0.4) < 1e-9, '矩形归一化正确')
eq(rects[1]!.x, 0, '越界矩形被 clamp 到页面内')
eq(normalizeRects([], { left: 0, top: 0, width: 0, height: 0 }).length, 0, '容器零尺寸不编造坐标')
eq(rectToCss(rects[0]!).left, '10%', '矩形可转成 CSS 百分比')

const range = resolveSelectionRange(
  page.spans,
  { spanIndex: 0, offset: 2 },
  { spanIndex: 1, offset: 3 },
)
eq(String([range?.start, range?.end]), String([2, 9]), '跨片段选区映射为有序字符区间')
const reversed = resolveSelectionRange(
  page.spans,
  { spanIndex: 1, offset: 3 },
  { spanIndex: 0, offset: 2 },
)
eq(String([reversed?.start, reversed?.end]), String([2, 9]), '反向拖动同样得到有序区间')
eq(resolveSelectionRange(page.spans, { spanIndex: 0, offset: 1 }, { spanIndex: 0, offset: 1 }), null, '零长度选区被忽略')
eq(resolveSelectionRange(page.spans, { spanIndex: 9, offset: 0 }, { spanIndex: 0, offset: 1 }), null, '无效片段下标返回空')
eq(String(spansInRange(page.spans, 4, 7)), String([0, 1]), '字符区间映射到覆盖片段')
eq(page.spans[0]!.advances.at(-1), 1, '缺省前进宽度铺满整段')
eq(page.spans[0]!.originY, 1, '未给 ascent 时基线仍在盒底，兼容旧坐标')

console.log('字形盒与按词选区')
const helloWidths = [722, 556, 222, 222, 556, 278, 667, 722, 611, 278, 722, 556, 333, 222, 556]
const glyphPage = buildPageText(
  [
    {
      str: 'Hello PDF world',
      transform: [24, 0, 0, 24, 72, 720],
      width: 173.352,
      ascent: 0.718,
      descent: -0.207,
      charWidths: helloWidths,
    },
  ],
  [1.3, 0, 0, -1.3, 0, 792 * 1.3],
)
const glyph = glyphPage.spans[0]!
const fontPx = 24 * 1.3
const baseline = (792 - 720) * 1.3
assert(Math.abs(glyph.y - (baseline - 0.718 * fontPx)) < 0.05, '字形盒顶边按 PDF ascent 对齐基线')
assert(Math.abs(glyph.height - (0.718 + 0.207) * fontPx) < 0.05, '字形盒高度是 ascent 到 descent，不是 CSS 行盒')
assert(Math.abs(glyph.width - 173.352 * 1.3) < 0.05, '字形盒宽度等于 PDF 前进宽度')
const pdfWord = rectsCoveringRanges(glyphPage.spans, [{ start: 6, end: 9 }], 612 * 1.3, 792 * 1.3)
const widthSum = helloWidths.reduce((a, b) => a + b, 0)
const before = helloWidths.slice(0, 6).reduce((a, b) => a + b, 0)
const pdfUnits = helloWidths.slice(6, 9).reduce((a, b) => a + b, 0)
assert(pdfWord.length === 1, '词内区间只生成一个矩形')
assert(
  Math.abs(pdfWord[0]!.x * 612 * 1.3 - (72 * 1.3 + (before / widthSum) * glyph.width)) < 0.2,
  '单词水平位置按字形前进宽度，而不是均分',
)
assert(
  Math.abs(pdfWord[0]!.w * 612 * 1.3 - (pdfUnits / widthSum) * glyph.width) < 0.2,
  '单词宽度等于其字形前进宽度之和',
)
assert(Math.abs(pdfWord[0]!.h * 792 * 1.3 - glyph.height) < 0.05, '单词高度与该行字形盒相同')

const joined = wordUnitsInRange('well-known, state-of-the-art!', 0, 40)
eq(joined.map((w) => w.text).join('|'), 'well-known|state-of-the-art', '连字符不拆词，逗号和感叹号要拆')
eq(
  wordUnitsInRange("don't stop", 0, 20)
    .map((w) => w.text)
    .join('|'),
  'don|t|stop',
  '撇号算分隔，左右各自成词',
)
const partialWord = snapRangeToWords('Hello PDF world', 1, 3)
eq(partialWord?.words.map((w) => w.text).join('|'), 'Hello', '选中词的一部分时扩成整词')
const several = snapRangeToWords('Hello, PDF!', 0, 11)
eq(several?.words.map((w) => w.text).join('|'), 'Hello|PDF', '多词选区把每个词都列出来')
eq(snapRangeToWords('---', 0, 3), null, '只有符号时不编造单词')
eq(wordUnitsInRange('COVID-19', 0, 8)[0]?.text, 'COVID-19', '字母与数字用连字符连在一起仍是一个词')

const hitSpan: PdfTextSpan = {
  start: 0,
  end: 2,
  text: 'Ab',
  x: 10,
  y: 20,
  width: 100,
  height: 10,
  angle: 0,
  advances: [0, 0.25, 1],
  originY: 1,
}
eq(offsetAtPoint([hitSpan], 20, 25), 0, '点在窄字形上命中第一个字符')
eq(offsetAtPoint([hitSpan], 70, 25), 1, '点在宽字形上命中第二个字符')
eq(offsetAtPoint([hitSpan], 20, 5), null, '点在字形盒外面不选中')

const widths = charWidthsForItems(
  [{ str: 'Hello PDF world' }],
  helloWidths.map((width, i) => ({ unicode: 'Hello PDF world'[i]!, width })),
)
eq(widths[0]?.length, 15, '字形宽度按字符回填')
eq(widths[0]?.[6], 667, 'P 的宽度来自 PDF 字形而不是均分')
eq(
  charWidthsForItems([{ str: 'AB' }], [{ unicode: 'A', width: 1 }])[0],
  null,
  '字形串对不上时不猜宽度',
)
const kerned = glyphsFromShowTextArgs([
  { unicode: 'A', width: 500 },
  -100,
  { unicode: 'B', width: 500 },
])
eq(kerned[0]?.width, 600, 'TJ 负数调整会拉开间距，加进前一个字形的前进宽度')
eq(kerned[1]?.width, 500, '后一个字形保持自身宽度')

console.log('红黄蓝叠色')
const yellow = mixMarkerRgb(0, 1, 0)!
const blue = mixMarkerRgb(0, 0, 1)!
const green = mixMarkerRgb(0, 1, 1)!
const yellowGreen = mixMarkerRgb(0, 2, 1)!
assert(yellow.r > 200 && yellow.g > 180 && yellow.b < 40, '单黄仍是黄')
assert(blue.b > blue.r && blue.b > blue.g, '单蓝仍是蓝')
assert(green.g > green.r + 40 && green.g > green.b + 40, '黄加蓝混成绿')
assert(yellowGreen.r > green.r, '在绿上再叠一笔黄，红色通道升高，偏向黄绿')
assert(yellowGreen.g > yellowGreen.b, '黄绿仍然不是蓝')
const again = mixMarkerRgb(0, 2, 0)!
eq(again.r, yellow.r, '同色叠两层不变成别的颜色')
eq(again.g, yellow.g, '同色叠两层饱和度不另造')

const slices = composeMarkerSlices([
  { id: 'y', start: 0, end: 10, color: 'yellow' },
  { id: 'b', start: 4, end: 10, color: 'blue' },
])
eq(slices.length, 2, '部分重叠切成两段')
eq(slices[0]!.yellow, 1, '未重叠的一段只有黄')
eq(slices[0]!.blue, 0, '未重叠的一段没有蓝')
eq(slices[1]!.yellow, 1, '重叠段记一笔黄')
eq(slices[1]!.blue, 1, '重叠段记一笔蓝')
const stacked = composeMarkerSlices([
  { id: 'y1', start: 0, end: 4, color: 'yellow' },
  { id: 'b1', start: 0, end: 4, color: 'blue' },
  { id: 'y2', start: 0, end: 4, color: 'yellow' },
])
eq(stacked[0]!.yellow, 2, '同一段两笔黄记数而不是互相覆盖')
eq(stacked[0]!.blue, 1, '蓝的层数单独保留')

const painted = paintMarkerLayers(
  [{ id: 'm', start: 0, end: 11, color: 'yellow' }],
  glyphPage.spans.map((span) => ({ ...span, text: 'Hello, PDF', end: 10 })),
  612 * 1.3,
  792 * 1.3,
)
assert(painted.length >= 1, '标亮按词铺开')
assert(painted.every((mark) => !mark.background.includes('underline')), '罩色样式里没有下划线')
assert(painted[0]!.background.startsWith('rgba('), '标亮是半透明罩色')

console.log('逐字母选区收成行带')
function letterSpan(ch: string, start: number, x: number, y: number): PdfTextSpan {
  return {
    start,
    end: start + 1,
    text: ch,
    x,
    y,
    width: 12,
    height: 28,
    angle: 0,
    advances: [0, 1],
    originY: 0.8,
  }
}
// 每个字母单独一个文本项，项与项之间留空。旧画法会得到一条条竖条。
const letters: PdfTextSpan[] = [
  letterSpan('H', 0, 10, 40),
  letterSpan('e', 2, 28, 40),
  letterSpan('l', 4, 46, 40),
  letterSpan('l', 6, 64, 41),
  letterSpan('o', 8, 82, 40),
  letterSpan('W', 10, 10, 90),
  letterSpan('o', 12, 30, 90),
]
const pageW = 200
const pageH = 200
const strips = rectsCoveringRanges(
  letters,
  letters.map((span) => ({ start: span.start, end: span.end })),
  pageW,
  pageH,
)
eq(strips.length, 7, '不合并时每个字母各一块竖条')
const bands = lineBandsForRanges(letters, [{ start: 0, end: 13 }], pageW, pageH)
eq(bands.length, 2, '两行选区各一条横带')
assert(Math.abs(bands[0]!.x * pageW - 10) < 0.2, '第一行横带从第一个字母开始')
assert(Math.abs(bands[0]!.w * pageW - 84) < 0.2, '第一行横带铺到最后一个字母，中间空隙补上')
assert(Math.abs(bands[0]!.h * pageH - 28) < 0.2, '横带高度仍是字形盒')
assert(Math.abs(bands[0]!.y * pageH - 40) < 0.2, '横带顶边对齐该行字形盒')
assert(Math.abs(bands[1]!.x * pageW - 10) < 0.2, '第二行横带单独从行首开始')
assert(Math.abs(bands[1]!.w * pageW - 32) < 0.2, '第二行横带只覆盖这一行')
assert(Math.abs(bands[1]!.y * pageH - 90) < 0.2, '第二行没有并进第一行')
const partialLine = lineBandsForRanges(letters, [{ start: 0, end: 5 }], pageW, pageH)
eq(partialLine.length, 1, '只选中一行的前半仍是一条')
assert(Math.abs(partialLine[0]!.w * pageW - 48) < 0.2, '半行横带停在选区末尾的字母')
const letterPaint = paintMarkerLayers(
  [{ id: 'm', start: 0, end: 13, color: 'yellow' }],
  letters,
  pageW,
  pageH,
)
eq(letterPaint.length, 2, '保存的标亮也是每行一条，不是逐字母竖条')
eq(
  wordUnitsInRange('H e l l o', 0, 9)
    .map((word) => word.text)
    .join('|'),
  'H|e|l|l|o',
  '字母被空格隔开时翻译仍按词，不并成一个词',
)

console.log('竖向文本矩阵不再撑成整页竖条')
// 横向 14、竖向 600：pdf.js 会给出约一词宽、一页高的文本项。
// 旧算法把每一行画成竖条，再因为容差跟着变高，几行合成一条穿过各行的竖带。
const stretched = buildPageText(
  [
    { str: 'UNIT ONE BURN', transform: [14, 0, 0, 600, 80, 700], width: 110.4 },
    { str: 'UNIT TWO ACTIVE', transform: [14, 0, 0, 600, 80, 660], width: 123.7 },
    { str: 'UNIT THREE AMAZING', transform: [14, 0, 0, 600, 80, 620], width: 151.7 },
  ],
  [1.3, 0, 0, -1.3, 0, 792 * 1.3],
)
eq(stretched.spans.length, 3, '三行仍是三个片段')
for (const span of stretched.spans) {
  assert(span.height < 40, `片段高度跟横向字号，不是 600（实际 ${span.height.toFixed(1)}）`)
  assert(span.width > 100, `片段宽度仍是词宽（实际 ${span.width.toFixed(1)}）`)
}
const stretchedBands = lineBandsForRanges(
  stretched.spans,
  [{ start: 0, end: stretched.text.length }],
  612 * 1.3,
  792 * 1.3,
)
eq(stretchedBands.length, 3, '三行各一条横带，不合成一条竖带')
for (const band of stretchedBands) {
  assert(band.h * 792 * 1.3 < 40, `横带高度小于一行（实际 ${(band.h * 792 * 1.3).toFixed(1)}）`)
  assert(band.w * 612 * 1.3 > 100, '横带宽度盖住这一行的词')
}
assert(
  Math.abs(stretchedBands[0]!.y * 792 * 1.3 - stretchedBands[1]!.y * 792 * 1.3) > 30,
  '相邻两行的横带上下分开',
)

console.log('扫描页 OCR 块按视觉行拆开，字符偏移仍落在原字符串上')
assert(!ocrBlockNeedsSplit({ text: 'TABLE OF CONTENTS', height: 0.056 }), '单行标题不拆')
assert(ocrBlockNeedsSplit({ text: '3.Reading and Writing Practice', height: 0.066 }), '多行说明段要拆成横带')
assert(ocrBlockNeedsSplit({ text: 'Unit 1\nUnit 2', height: 0.04 }), '带换行的目录块要拆')
assert(ocrBlockNeedsSplit({ text: 'a paragraph without newlines', height: 0.2 }), '比一行更高的块要拆')

const twoRows: { words: { x: number; y: number; w: number; h: number }[] }[] = [
  { words: [{ x: 10, y: 20, w: 40, h: 12 }] },
  { words: [{ x: 10, y: 48, w: 40, h: 12 }] },
]
const splitLines = alignOcrToVisual('ab\ncd', twoRows)
assert(splitLines !== null && splitLines.length === 2, '两行 OCR 对上两条视觉行')
eq(splitLines?.[0]?.text, 'ab', '第一行仍是 ab')
eq(splitLines?.[0]?.start, 0, '第一行偏移从 0 开始')
eq(splitLines?.[1]?.text, 'cd', '第二行仍是 cd')
eq(splitLines?.[1]?.start, 3, '换行没有被删掉，cd 仍从原下标 3 开始')
assert(
  splitLines!.every((piece) => 'ab\ncd'.slice(piece.start, piece.end) === piece.text),
  '每一段都是原字符串的切片',
)
const oneLine = alignOcrToVisual('abcdef', twoRows)
eq(oneLine?.map((piece) => piece.text).join(''), 'abcdef', '一行 OCR 按宽度分到多条视觉行，不改字')
eq(oneLine?.[0]?.start, 0, '这一行的第一段仍从 0 开始')
eq(oneLine?.[1]?.start, 3, '下一段紧接着，不另起一套下标')
const crowded = alignOcrToVisual('ab\ncd', [{ words: [{ x: 0, y: 0, w: 40, h: 10 }, { x: 50, y: 0, w: 40, h: 10 }] }])
assert(
  crowded !== null && crowded.every((piece) => 'ab\ncd'.slice(piece.start, piece.end) === piece.text),
  '视觉行比 OCR 行少时也不改写原文',
)
assert(crowded!.some((piece) => piece.start === 3 && piece.text.includes('cd')), 'cd 的原下标还在')

function paintWords(width: number, height: number, glyphs: { x: number; y: number; w: number; h: number }[]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4)
  data.fill(255)
  for (const glyph of glyphs) {
    for (let y = glyph.y; y < glyph.y + glyph.h; y += 1) {
      for (let x = glyph.x; x < glyph.x + glyph.w; x += 1) {
        const i = (y * width + x) * 4
        data[i] = 0
        data[i + 1] = 0
        data[i + 2] = 0
        data[i + 3] = 255
      }
    }
  }
  return data
}
const glyphs: { x: number; y: number; w: number; h: number }[] = []
for (const rowY of [80, 140]) {
  for (const wordX of [40, 130, 220]) {
    for (let letter = 0; letter < 3; letter += 1) {
      glyphs.push({ x: wordX + letter * 8, y: rowY, w: 5, h: 9 })
    }
  }
}
const inkW = 480
const inkH = 900
const inkPage = paintWords(inkW, inkH, glyphs)
const visual = findVisualLines(inkPage, inkW, inkH)
eq(visual.length, 2, '两行墨迹分成两条视觉行')
assert(
  visual.length === 2 &&
    visual.every((line) => line.words.length === 3 && line.words.every((word) => word.w > word.h && word.h < 30)),
  '每一行切成三个横词，不是竖条',
)
assert(
  visual.length === 2 && Math.abs(visual[0]!.words[0]!.y - visual[1]!.words[0]!.y) > 20,
  '上下两行没有并成一块',
)
const ocrPage = layoutOcrSpans(
  inkPage,
  inkW,
  inkH,
  [
    { text: 'TABLE', x: 0.05, y: 0.01, width: 0.2, height: 0.04 },
    { text: 'one two three\nfour five six', x: 0.02, y: 0.06, width: 0.9, height: 0.2 },
  ],
  inkW,
  inkH,
)
eq(ocrPage[0]?.text, 'TABLE', '单行标题保持整块')
eq(ocrPage[0]?.height, inkH * 0.04, '标题高度仍是原来的 OCR 框')
const body = ocrPage.slice(1)
assert(body.length > 1, '高块拆成多个词盒子')
assert(body.every((span) => span.height < 40), '拆开后的盒子是一行高，不是整页高')
assert(body.every((span) => span.width < 120), '拆开后的盒子是词宽，不是整栏宽')
const bodySource = 'one two three\nfour five six'
const secondBlockStart = 'TABLE'.length + 1
assert(
  body.every((span) => bodySource.slice(span.start - secondBlockStart, span.end - secondBlockStart) === span.text),
  '词盒子的文本是原 OCR 的切片',
)
assert(body.every((span) => span.start >= secondBlockStart), '第二块的偏移接在第一块和间隔之后')
const clicked = body.find((span) => span.y < 160)
assert(clicked !== undefined, '第一视觉行上有词')
const clickBand = lineBandsForRanges(ocrPage, [{ start: clicked!.start, end: clicked!.end }], inkW, inkH)
eq(clickBand.length, 1, '点一个词只有一条选区')
assert(clickBand[0]!.h * inkH < 40 && clickBand[0]!.w * inkW < 120, '这个词的选区是横的小盒子')

const splitGlyphs: { x: number; y: number; w: number; h: number }[] = []
for (const rowY of [80, 140]) {
  for (const wordX of [40, 110, 300, 370]) {
    for (let letter = 0; letter < 3; letter += 1) {
      splitGlyphs.push({ x: wordX + letter * 8, y: rowY, w: 5, h: 9 })
    }
  }
}
const splitPage = paintWords(480, 900, splitGlyphs)
const splitLaid = layoutOcrSpans(
  splitPage,
  480,
  900,
  [
    { text: 'lefta leftb\nleftc leftd', x: 0.04, y: 0.06, width: 0.4, height: 0.16 },
    { text: 'righta rightb\nrightc rightd', x: 0.55, y: 0.06, width: 0.4, height: 0.16 },
  ],
  480,
  900,
)
const splitBoxes = new Set(splitLaid.map((span) => `${span.x.toFixed(1)}:${span.y.toFixed(1)}:${span.width.toFixed(1)}`))
assert(splitLaid.length > 2, '两栏高块拆成词盒子')
eq(splitBoxes.size, splitLaid.length, '左右两栏重叠识别时，同一个词盒子只铺一次')
assert(
  splitLaid.some((span) => /left/.test(span.text)) && splitLaid.some((span) => /right/.test(span.text)),
  '左栏和右栏各自用自己的识别文字',
)
assert(
  splitLaid.filter((span) => /left/.test(span.text)).every((span) => span.x < 240) &&
    splitLaid.filter((span) => /right/.test(span.text)).every((span) => span.x > 240),
  '左栏文字落在左边盒子，右栏文字落在右边盒子',
)

console.log('拖动停在单词栏，不把页码和空档画进去')
function placedSpan(text: string, start: number, x: number, y: number, w: number): PdfTextSpan {
  return {
    text,
    start,
    end: start + text.length,
    x,
    y,
    width: w,
    height: 16,
    angle: 0,
    advances: advancesFor(text),
    originY: 1,
  }
}
const tableSpans = [
  placedSpan('burn', 0, 210, 100, 70),
  placedSpan('introduce', 10, 300, 100, 70),
  placedSpan('offer', 20, 380, 100, 40),
  placedSpan('6', 30, 700, 100, 18),
  placedSpan('active', 40, 210, 140, 50),
  placedSpan('believe', 50, 270, 140, 60),
  placedSpan('12', 60, 700, 140, 22),
]
const dragged = pickSpansForDrag(tableSpans, 320, 108, 340, 148, 900)
const draggedText = wordsInVisualOrder(dragged)
assert(draggedText.includes('introduce') && !draggedText.includes('offer'), '第一行停在指针附近，不吸到行尾')
assert(draggedText.includes('active') && draggedText.includes('believe'), '中间行选中这一栏的词')
assert(!draggedText.includes('6') && !draggedText.includes('12'), '页码不在单词栏的拖动里')
const dragBands = lineBandsForSpans(dragged, 900, 400)
assert(dragBands.every((band) => band.x * 900 + band.w * 900 < 650), '横带停在单词栏，不穿过页码前的空档')
eq(dragBands.length, 2, '两行各一条横带')
eq(
  wordsInVisualOrder([placedSpan('Unit1burn, echaneit, 12', 0, 200, 140, 120)]).join('|'),
  'burn|echaneit',
  '译文去掉 Unit 标签和纯页码，保留单词',
)
const pageChip = placedSpan('12', 80, 700, 100, 18)
const unitChip = placedSpan('Unit1', 90, 40, 100, 50)
const wordOnly = pickSpansForDrag([...tableSpans, pageChip, unitChip], 320, 108, 340, 148, 900)
assert(
  wordOnly.every((span) => span.text !== '12' && span.text !== 'Unit1' && span.text !== '6'),
  '竖拖不选中页码片段和 Unit 标签',
)
const wordBand = lineBandsForSpans(
  wordOnly.filter((span) => span.y < 120),
  900,
  400,
)
assert(wordBand.every((band) => (band.x + band.w) * 900 < 650), '画出的横带不含页码盒子')
const gapped = lineBandsForSpans(
  [placedSpan('sock', 0, 100, 40, 36), placedSpan('stick', 4, 220, 44, 40)],
  900,
  200,
)
eq(gapped.length, 1, '一行中间缺了盒子仍然连成一条横带')
const sliverBands = lineBandsForSpans(
  [placedSpan('believe', 0, 200, 100, 70), placedSpan('i', 8, 230, 78, 2), placedSpan('sq', 10, 190, 128, 4)],
  900,
  400,
)
eq(sliverBands.length, 1, '行外的细条和小方块不单独画出来')
const below = lineBandsForSpans(
  [placedSpan('list taste', 0, 200, 100, 280), placedSpan('dot', 10, 188, 126, 12)],
  900,
  400,
)
eq(below.length, 1, '130% 时最后一行下面的小方块不画出来')
assert(below[0]!.y * 400 < 120, '小方块没有把横带拉到文字下面')
const wideStub = lineBandsForSpans(
  [placedSpan('list taste', 0, 200, 100, 280), placedSpan('stub', 10, 188, 124, 48)],
  900,
  400,
)
eq(wideStub.length, 1, '行下比一个字母宽的方块也不画')
const overlapStub = lineBandsForSpans(
  [placedSpan('list main mark taste', 0, 200, 100, 420), placedSpan('dot', 20, 188, 114, 36)],
  900,
  400,
)
eq(overlapStub.length, 1, '顶边压进最后一行、中心在行下的方块不画')
assert(overlapStub[0]!.y * 400 < 110, '压进的方块没有把横带拉低')
const gapFrag = lineBandsForSpans(
  [
    placedSpan('shy bell', 0, 200, 40, 180),
    placedSpan('speck', 8, 360, 64, 36),
    placedSpan('active believe', 14, 200, 96, 180),
    placedSpan('case exam', 28, 200, 150, 180),
  ],
  900,
  400,
)
eq(gapFrag.length, 3, '行距里的碎块不画成横带')
assert(
  gapFrag.every((band) => {
    const y = band.y * 400
    return y < 55 || (y > 85 && y < 110) || y > 140
  }),
  'active 和 electricity 上方的空隙不再铺一条蓝带',
)
const stuck = lineBandsForSpans(
  [
    placedSpan('shy bell block borrow', 0, 200, 20, 420),
    placedSpan('ghost', 24, 200, 52, 188),
    placedSpan('active believe environment', 30, 200, 70, 420),
    placedSpan('case exam happen lazy', 60, 200, 120, 420),
  ],
  900,
  400,
)
eq(stuck.length, 3, '贴在下一行上面的空带不画')
assert(
  stuck.every((band) => {
    const y = band.y * 400
    return y < 30 || (y > 60 && y < 90) || y > 110
  }),
  'active 上方那一块不在行距里',
)
const shortLine = lineBandsForSpans(
  [
    placedSpan('special cheer contest', 0, 200, 20, 420),
    placedSpan('stage unique', 24, 200, 52, 150),
    placedSpan('electricity fact fold', 40, 200, 100, 420),
  ],
  900,
  400,
)
eq(shortLine.length, 3, '行距正常的短行 stage, unique 仍要画')
const hovering = lineBandsForSpans(
  [
    placedSpan('stage unique', 0, 200, 40, 160),
    placedSpan('ghost', 14, 200, 70, 180),
    placedSpan('electricity fact fold key', 20, 200, 93, 420),
    placedSpan('case exam happen', 48, 200, 130, 420),
  ],
  900,
  400,
)
eq(hovering.length, 3, 'electricity 上方空带不画')
assert(
  hovering.every((band) => Math.abs(band.y * 400 - 70) > 8),
  '空带不留在虚线和 electricity 之间',
)
const stressLine = lineBandsForSpans(
  [
    placedSpan('wise audience college', 0, 200, 40, 420),
    placedSpan('stress suddenly topic', 24, 200, 64, 180),
    placedSpan('add blind button create', 48, 200, 91, 420),
  ],
  900,
  400,
)
eq(stressLine.length, 3, '130% 的短行 stress, suddenly, topic 仍要画')
const aligned = lineBandsForSpans(
  [
    placedSpan('burn', 0, 200, 40, 160),
    placedSpan('airport', 6, 280, 80, 80),
    placedSpan('case', 14, 200, 120, 80),
  ],
  900,
  400,
)
const airportBand = aligned.find((band) => Math.abs(band.y * 400 - 80) < 8)
assert(airportBand !== undefined && airportBand.x * 900 <= 200, '100% 时这一行从单词栏左缘画起，盖住 airplane')
const partialTop = lineBandsForSpans(
  [
    placedSpan('introduce', 0, 300, 40, 80),
    placedSpan('active', 10, 200, 80, 80),
    placedSpan('case', 16, 200, 120, 80),
  ],
  900,
  400,
)
const topBand = partialTop.find((band) => Math.abs(band.y * 400 - 40) < 8)
assert(topBand !== undefined && Math.abs(topBand.x * 900 - 300) < 1, '拖动起点那一行不向左补出未选的词')
const introSpans = [
  placedSpan('burn', 0, 200, 40, 70),
  placedSpan('nge', 4, 278, 40, 42),
  placedSpan('introduce', 8, 330, 40, 90),
  placedSpan('offer', 18, 430, 40, 50),
  placedSpan('active', 24, 200, 90, 80),
  placedSpan('case', 30, 200, 140, 80),
]
const introPick = pickSpansForDrag(introSpans, 360, 48, 360, 150, 900)
assert(introPick.some((span) => span.text === 'introduce'), '从 introduce 起拖要选中 introduce')
assert(!introPick.some((span) => span.text === 'nge' || span.text === 'burn'), '起点前面的 exchange 和 burn 不进选区')
const introBand = lineBandsForSpans(
  introPick.filter((span) => span.y < 70),
  900,
  400,
)
assert(introBand.length === 1 && introBand[0]!.x * 900 >= 329, '第一行高亮从 introduce 开始，不涂到 exchange')
const gluedText = 'nge, introduce, offer'
const glued = placedSpan(gluedText, 0, 278, 40, 210)
const gluedPick = pickSpansForDrag(
  [glued, placedSpan('active', 40, 200, 90, 80), placedSpan('case', 50, 200, 140, 80)],
  363,
  48,
  363,
  150,
  900,
)
const gluedTop = gluedPick.find((span) => span.y < 70)
assert(gluedTop !== undefined && gluedTop.x >= 327, '同一个盒子吃进 exchange 时，横带仍从 introduce 起笔')
assert(gluedTop !== undefined && gluedTop.text.startsWith('introduce'), '盒子左缘的 nge 不留在词里')
const geLine = [
  placedSpan('ge', 0, 250, 40, 28),
  placedSpan('introduce', 2, 290, 40, 90),
  placedSpan('offer', 12, 390, 40, 50),
  placedSpan('active', 20, 200, 90, 80),
]
const gePick = pickSpansForDrag(geLine, 320, 48, 320, 140, 900)
assert(!gePick.some((span) => span.text === 'ge'), 'exchange 末尾的 ge 不并进 introduce 那一行')
const geBand = lineBandsForSpans(
  gePick.filter((span) => span.y < 70),
  900,
  400,
)
assert(geBand.length === 1 && geBand[0]!.x * 900 >= 289, '第一行左缘停在 introduce，不从 ge 开始')
const page3 = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/toc-page3-spans.json'), 'utf8'),
) as {
  zoom130: { canvas: { width: number; height: number }; spans: { text: string; page: { left: number; top: number; width: number; height: number } }[] }
  zoom100: { canvas: { width: number; height: number }; spans: { text: string; page: { left: number; top: number; width: number; height: number } }[] }
}
function page3Spans(zoom: 'zoom130' | 'zoom100'): PdfTextSpan[] {
  let cursor = 0
  return page3[zoom].spans.map((item) => {
    const text = item.text || ''
    const span: PdfTextSpan = {
      text,
      start: cursor,
      end: cursor + text.length,
      x: item.page.left,
      y: item.page.top,
      width: item.page.width,
      height: item.page.height,
      angle: 0,
      advances: advancesFor(text),
      originY: 1,
    }
    cursor += text.length + 1
    return span
  })
}
function page3Bands(zoom: 'zoom130' | 'zoom100', ax: number, ay: number, bx: number, by: number) {
  const page = page3[zoom]
  const picked = pickSpansForDrag(page3Spans(zoom), ax, ay, bx, by, page.canvas.width)
  return lineBandsForSpans(picked, page.canvas.width, page.canvas.height).map((rect) => ({
    x: rect.x * page.canvas.width,
    y: rect.y * page.canvas.height,
    w: rect.w * page.canvas.width,
    h: rect.h * page.canvas.height,
  }))
}
const intro130 = page3Bands('zoom130', 249.6, 182.14, 283.92, 632.67)
const introFirst = intro130.find((band) => Math.abs(band.y - 176.07) < 1)
assert(introFirst !== undefined && introFirst.x > 217 && introFirst.x < 221, '130% 第一行从 introduce 的 i 起笔，不留在 exchange 的 ge 上')
const burn100 = page3Bands('zoom100', 120, 140.11, 432, 669.36)
assert(!burn100.some((band) => Math.abs(band.y - 243) < 1), '100% electricity 上方那条空隙横带不画')
assert(burn100.some((band) => Math.abs(band.y - 232) < 1), '100% 的 stage, unique 短行仍画')
assert(burn100.some((band) => Math.abs(band.y - 252) < 1), '100% electricity 行仍画')
assert(burn100.some((band) => Math.abs(band.y - 425) < 1), '100% 的 social, tear 短行要画出来')
const burn130 = page3Bands('zoom130', 156, 182.14, 561.6, 748.67)
const burnFirst = burn130.find((band) => Math.abs(band.y - 176.07) < 1)
assert(burnFirst !== undefined && Math.abs(burnFirst.x - 147.04) < 1, '130% 从 burn 起拖，第一行仍从 burn 的盒子开始')
const airSpans = [
  placedSpan('Unit5', 0, 30, 80, 46),
  placedSpan('burn', 6, 220, 40, 200),
  placedSpan('airplane', 12, 140, 80, 70),
  placedSpan('airport', 21, 230, 80, 55),
  placedSpan('culture', 29, 300, 80, 50),
]
const airPick = pickSpansForDrag(airSpans, 260, 48, 280, 88, 900)
assert(airPick.some((span) => span.text === 'airplane'), '行首 airplane 和 airport 只隔一个小缝，要画进横带')
assert(!airPick.some((span) => span.text === 'Unit2'), '更远的 Unit 标签不因为补行首词被选中')
assert((gapped[0]!.x + gapped[0]!.w) * 900 - gapped[0]!.x * 900 > 140, '横带补上 solve 和 stick 之间的空洞')
const burnSlices = [placedSpan('bu', 0, 10, 10, 16), placedSpan('rn', 2, 30, 10, 16)]
eq(wordsInVisualOrder(burnSlices, 'burn').join('|'), 'burn', '跨在两个盒子上的 burn 仍是一个词，不拆成字母')
eq(wordsInVisualOrder([placedSpan('blockborrow', 0, 0, 0, 80)]).join('|'), 'block|borrow', '粘在一起的 blockborrow 拆成两个词')
eq(wordsInVisualOrder([placedSpan('reason', 0, 0, 0, 40)]).join('|'), 'reason', '本来就是一个词的 reason 不拆开')
eq(
  wordsInVisualOrder([placedSpan('echaneitroduceofeardonopular', 0, 0, 0, 120)]).join('|'),
  'exchange|introduce|offer|pardon|popular',
  '缺了字母但能对上词库的粘连串按印出的词拆开',
)
eq(wordsInVisualOrder([placedSpan('rpare', 0, 0, 0, 40)]).join('|'), 'prepare', 'rpare 补成 prepare')
eq(wordsInVisualOrder([placedSpan('keymid', 0, 0, 0, 40)]).join('|'), 'key|mind', 'keymid 拆成印出来的 key 和 mind')
eq(wordsInVisualOrder([placedSpan('ak', 0, 0, 0, 20)]).join('|'), 'ak', '单独一个太短的碎片不猜成别的词')
const gapText = 'burn,bowlconfuse,knock'
eq(
  wordsInVisualOrder(
    [placedSpan('burn', 0, 210, 100, 40), placedSpan('knock', 'burn,bowlconfuse,'.length, 210, 140, 40)],
    gapText,
  ).join('|'),
  'burn|knock',
  '词表只列高亮盖住的词，不把没选中的 bowl、confuse 补进来',
)
const tailText = 'list,mistake,price,several,share,soil,taste\nAPPENDIX'
const tailSpan = placedSpan('list,mistake', 0, 200, 400, 220)
eq(
  wordsInVisualOrder([tailSpan], tailText).slice(-6).join('|'),
  'mistake|price|several|share|soil|taste',
  '行尾高亮已经铺到 taste 时，词表不停在 mistake',
)
eq(
  wordsInVisualOrder([tailSpan, placedSpan('APPENDIX', tailText.indexOf('APPENDIX'), 80, 440, 80)], tailText).includes('appendix'),
  false,
  '行下面的 APPENDIX 不进词表',
)
const contentsOcr = `Unit1burn,echaneitroduceofeardonopular,rpare,reason,ak shy;bell,blockborrow,bowlconfuse,kock,resul,em,mart,sujct 6
Unit2active, believe,environment,forest, human, hunt, path, safe, service,wild; area, choice, enter,important, lie,mad, nature, protect, shout, usually 12
amazing, attend, event, express, grade, part, save, set, space,
Unit3special; cheer, contest, gift, magazine, perform, public, scene, secret,18
stage, unique
Unit4electricity,fact,old,keymid,ower,ock,olve,tick,trafic;advice,case, exam, happen, lazy, message, stupid, succeed,terrible, upset 24
airplane, airportculture,decide,leave,modern,order, sand,spot,
Unit5strange;bill,blow,century,custom,experienceinternational,slad 30
journey, meal, return
Unit6actually, camp,collect,form, kick, reach, review,simple, soccer,symbol; allowba,eerci,forceleaf,member,al,sintp,at 36
afraid,fair,ocus,forein,habit,inventlanguagenation,l,
Unit7wise; audience,college,comfortable,honest, imagine,level, sentnce,42
stress, suddenly, topic
add,blind, buton,create, memory, prince, string,thick,tight,
Unit8tradition; board, brain,celebrate, especially, hole, item,match,princess,48
social, tear
Unit9cross, finally,follow, heat,rainbow,spread,tired,tower, unit,vote;climb,describe,energy,engine,field,include,perfect, rise, shape, soe 54
bake, communicate,deliver,direct, goal, history,inform,mail, march,
Unit 10whole; appearcommunitystivalinterviwillionwspaper,or,60
sport, support, uniform
Unit 11brave, goat,hang,ice,insect,raise,roll,sore,tent,village; accident,66
adventure,corn,develop,medicine, own, product, quite, roof, rope
Unit12carrot,cause,eximntrygroundil,ix,ossibleot,roud;l 72
list, main, mark,mistake,price,several, share, soil,taste`
const contentsSpans = contentsOcr.split('\n').map((line, index) => placedSpan(line, 0, 220, 280 + index * 20, 500))
const contentsWords = wordsInVisualOrder(contentsSpans)
const contentsExpected = `burn exchange introduce offer pardon popular prepare reason shake shy bell block borrow bowl confuse knock result seem smart subject active believe environment forest human hunt path safe service wild area choice enter important lie mad nature protect shout usually amazing attend event express grade part save set space special cheer contest gift magazine perform public scene secret stage unique electricity fact fold key mind power sock solve stick traffic advice case exam happen lazy message stupid succeed terrible upset airplane airport culture decide leave modern order sand spot strange bill blow century custom experience international island journey meal return actually camp collect form kick reach review simple soccer symbol allow bat exercise force leaf member real sign step treat afraid fair focus foreign habit invent language nation still wise audience college comfortable honest imagine level sentence stress suddenly topic add blind button create memory prince string thick tight tradition board brain celebrate especially hole item match princess social tear cross finally follow heat rainbow spread tired tower unit vote climb describe energy engine field include perfect rise shape stone bake communicate deliver direct goal history inform mail march whole appear community festival interview million newspaper report sport support uniform brave goat hang ice insect raise roll sore tent village accident adventure corn develop medicine own product quite roof rope carrot cause experiment fry ground kill mix possible pot proud lay list main mark mistake price several share soil taste`.split(' ')
eq(contentsWords.join(' '), contentsExpected.join(' '), '目录页 OCR 按印出的词表还原，unit 保留，keymid 是 key mind')
eq(
  wordsInVisualOrder([placedSpan('the reason is simple today', 0, 0, 0, 200)]).join('|'),
  'the|reason|is|simple|today',
  '普通句子不对齐到目录词表',
)
const caseLine = [
  placedSpan('ca', 0, 195, 100, 18),
  placedSpan('se, exam', 2, 233, 100, 80),
  placedSpan('5', 20, 150, 100, 22),
]
const casePick = pickSpansForDrag(caseLine, 250, 108, 260, 108, 900)
assert(casePick.some((span) => span.text === 'ca'), '行首被切开的 ca 并回 case')
assert(!casePick.some((span) => span.text === '5'), '更远的 Unit 数字不并进单词栏')
const caseBand = lineBandsForSpans(casePick, 900, 200)
assert(caseBand.length === 1 && caseBand[0]!.x * 900 <= 195, '横带从 ca 开始，不靠凭空左移')
const packed = alignOcrToVisual('burn,introduce', [
  {
    words: [
      { x: 10, y: 10, w: 40, h: 14 },
      { x: 70, y: 10, w: 80, h: 14 },
    ],
  },
])
eq(packed?.[0]?.text, 'burn', 'burn 落在行首的盒子上')
eq(packed?.[1]?.text, 'introduce', 'introduce 落在下一个盒子上')
const introduceOnly = packed?.[1]
  ? [
      placedSpan(packed[1].text, packed[1].start, packed[1].x, packed[1].y, packed[1].w),
    ]
  : []
eq(
  wordsInVisualOrder(introduceOnly, 'burn,introduce').join('|'),
  'introduce',
  '高亮从 introduce 开始时，词表不带前面的 burn',
)

const page5 = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/page5-220-spans.json'), 'utf8'),
) as { pageWidth: number; pageHeight: number; spans: { text: string; x: number; y: number; w: number; h: number }[] }
function page5Spans(): PdfTextSpan[] {
  let cursor = 0
  return page5.spans.map((item) => {
    const text = item.text || ''
    const span: PdfTextSpan = {
      text,
      start: cursor,
      end: cursor + text.length,
      x: item.x,
      y: item.y,
      width: item.w,
      height: item.h,
      angle: 0,
      advances: advancesFor(text || ' '),
      originY: 1,
    }
    cursor += Math.max(text.length, 1) + 1
    return span
  })
}
const p5 = page5Spans()
const leftEdge = pickSpansForDrag(p5, 441, 281, 470, 281, page5.pageWidth)
assert(leftEdge.length > 0, '第 5 页从行首左侧一点起拖仍有选区')
const leftBand = lineBandsForSpans(leftEdge, page5.pageWidth, page5.pageHeight)
assert(leftBand.length === 1 && Math.abs(leftBand[0]!.x * page5.pageWidth - 446.3) < 1.5, '左缘起拖的横带从这一行第一个词开始')
const midNear = pickSpansForDrag(p5, 520, 281, 545, 281, page5.pageWidth)
const midFar = pickSpansForDrag(p5, 520, 281, 560, 281, page5.pageWidth)
const midNearBand = lineBandsForSpans(midNear, page5.pageWidth, page5.pageHeight)[0]
const midFarBand = lineBandsForSpans(midFar, page5.pageWidth, page5.pageHeight)[0]
assert(
  midNearBand !== undefined && midFarBand !== undefined && midFarBand.w > midNearBand.w + 0.01,
  '行内拖到更右侧时横带跟着变宽',
)
const linePick = pickSpansForDrag(p5, 444, 281, 688, 281, page5.pageWidth)
const lineWords = wordsInVisualOrder(linePick)
assert(lineWords.length <= 8, '拖完黄框这一行，词表不再扩成整页 OCR')
assert(lineWords.includes('provide') && lineWords.includes('context'), '这一行的词按选中盒子列出，provide 和 context 保持原词')
const downPick = pickSpansForDrag(p5, 450, 281, 470, 303, page5.pageWidth)
const downBands = lineBandsForSpans(downPick, page5.pageWidth, page5.pageHeight)
eq(downBands.length, 2, '只拖到下一行时两行各一条横带')
assert(downBands[1]!.w * page5.pageWidth < 80, '下一行横带停在指针附近，不铺到行尾')
eq(wordsInVisualOrder([placedSpan('provide', 0, 0, 0, 60), placedSpan('context', 8, 70, 0, 50)]).join('|'), 'provide|context', '普通词 provide、context 不拆成目录词')

console.log('PDF 原件与标注持久化')
const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'application/pdf' })
const doc = await saveReading({
  title: 'Sample',
  type: 'pdf',
  content: 'Alpha beta\n\nNext',
  blob,
  media_type: 'application/pdf',
  ext: 'pdf',
  pdf_pages: ['Alpha beta', 'Next'],
  pdf_page_count: 2,
  pdf_text_available: true,
})
const reread = await getReading(doc.id)
eq(reread?.type, 'pdf', 'PDF 类型落库可读回')
eq(reread?.pdf_page_count, 2, '页数行内字段保留')
eq(String(reread?.pdf_pages), String(['Alpha beta', 'Next']), '逐页文本行内字段保留')
eq(reread?.pdf_text_available, true, '文本可用性标记保留')
assert(reread?.blob instanceof Blob && reread.blob.size === 3, '原始 Blob 原样保存（未被改写）')
eq(readingHref(reread!), '/pdf/' + doc.id, 'PDF 走独立阅读页')
eq(readingHref({ id: 'x', type: 'book' }), '/reader/x', '非 PDF 仍走原阅读器')

const ann = await addPdfAnnotation({
  doc_id: doc.id,
  page: 1,
  start: 0,
  end: 5,
  text: 'Alpha',
  kind: 'underline',
  style: 'highlight',
  color: 'yellow',
  pdf_rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }],
  pdf_quote: 'Alpha',
})
const listed = await listPdfAnnotations(doc.id)
eq(listed.length, 1, 'PDF 标注写入 annotations 表并可查询')
eq(listed[0]!.source, 'pdf', '写入 source 标记以区分阅读器批注')
eq(listed[0]!.owner, 'guest', '无账号体系时新写入行带 owner=guest')
eq(listed[0]!.para, 0, 'PDF 标注保留 para 字段兼容既有类型')
eq(String(listed[0]!.pdf_rects), String([{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }]), '归一化矩形落库可读回')

// 阅读器批注不应混进 PDF 列表
await storage.table('annotations').put({
  id: 'an_reader_test',
  doc_id: doc.id,
  page: 1,
  para: 0,
  start: 0,
  end: 2,
  text: 'other',
  kind: 'underline',
  created_at: Date.now(),
  updated_at: Date.now(),
})
eq((await listPdfAnnotations(doc.id)).length, 1, 'PDF 列表不混入其它来源批注')

await updatePdfAnnotation(ann.id, { thought: '记住这个词', color: 'blue' })
const updated = (await listPdfAnnotations(doc.id)).find((a) => a.id === ann.id)
eq(updated?.thought, '记住这个词', '笔记正文可更新')
eq(updated?.color, 'blue', '划线颜色可更新')

await deletePdfAnnotation(ann.id)
eq((await listPdfAnnotations(doc.id)).length, 0, '标注可删除')
await deleteReading(doc.id)
eq(await getReading(doc.id), undefined, 'PDF 素材可删除')
eq((await listPdfAnnotations(doc.id)).length, 0, '删除素材级联清理 PDF 标注')

console.log('OCR 回退索引与书架')
const merged = effectivePdfPages(['', 'Real text'], ['OCR text', 'ignored'])
eq(String(merged.texts), String(['OCR text', 'Real text']), '空页用 OCR 补位，有提取文本的页不被覆盖')
eq(merged.source, 'mixed', '来源如实标记为混合')
eq(effectivePdfPages(['', 'x'], []).source, 'extracted', '没有 OCR 结果时不谎称混合')
eq(effectivePdfPages(['', ''], ['a', 'b']).source, 'ocr', '全书 OCR 来源正确')
eq(searchPages(merged.texts, 'ocr')[0]?.page, 1, 'OCR 文本可被搜索命中')
eq(
  ocrFailureMessage('paddle_submit_failed'),
  'OCR 服务未接入（后端未配置 PaddleOCR 令牌）',
  'OCR 未接入如实提示',
)
eq(
  ocrFailureMessage('backend_unreachable'),
  '本地后端服务未连接：请确认 shutree 后端已启动（默认 127.0.0.1:8787）',
  '后端未启动如实提示',
)
eq(ocrFailureMessage('识别超时'), '识别超时', '普通失败原因原样保留')
assert(
  ocrFailureMessage('请求过于频繁，请在 60 秒后重试').includes('已完成页会自动跳过'),
  '限流提示说明断点续识别',
)
eq(String(pendingOcrPages(['', '', ''], 3)), String([1, 2, 3]), '全部未识别时重试所有页')
eq(String(pendingOcrPages(['有字', '', '有字'], 3)), String([2]), '重试只补未识别页，已成功页跳过')
eq(String(pendingOcrPages(['a', 'b'], 5)), String([3, 4, 5]), '已有文本少于页数时补齐剩余页')

const shelfPdf = await saveReading({
  title: 'Shelf PDF',
  type: 'pdf',
  content: 'x',
  blob: new Blob(['x']),
  pdf_pages: ['x'],
  pdf_page_count: 1,
  on_shelf: true,
})
const shelfBook = await saveReading({ title: 'Shelf Book', type: 'book', content: 'y', on_shelf: true })
const shelfIds = (await getShelfBooks()).map((b) => b.id)
assert(shelfIds.includes(shelfPdf.id), 'PDF 出现在书架')
assert(shelfIds.includes(shelfBook.id), '原书籍仍在书架')
await updatePdfOcrIndex(shelfPdf.id, ['OCR only'], 'OCR only', 'ocr')
const updatedDoc = await getReading(shelfPdf.id)
eq(updatedDoc?.pdf_text_source, 'ocr', 'OCR 来源落库可读回')
eq(String(updatedDoc?.pdf_ocr_pages), String(['OCR only']), 'OCR 文本另存为索引字段')
assert(updatedDoc?.blob instanceof Blob && updatedDoc.blob.size === 1, '写 OCR 索引不碰原件 Blob')

const scanDoc = await saveReading({
  title: 'Scan PDF',
  type: 'pdf',
  content: '',
  blob: new Blob(['s']),
  pdf_pages: [''],
  pdf_page_count: 1,
  pdf_text_available: false,
  pdf_ocr_pages: ['自动识别文字'],
  pdf_text_source: 'ocr',
  pdf_ocr_status: 'done',
  pdf_ocr_message: '已自动 OCR 识别 1 / 1 页',
})
const scanRead = await getReading(scanDoc.id)
eq(scanRead?.pdf_ocr_status, 'done', '自动 OCR 状态落库可读回')
eq(scanRead?.pdf_ocr_message, '已自动 OCR 识别 1 / 1 页', '自动 OCR 提示落库可读回')
await updatePdfOcrIndex(scanDoc.id, [], '', 'extracted', 'unavailable', '自动 OCR 未成功：未接入')
eq((await getReading(scanDoc.id))?.pdf_ocr_status, 'unavailable', 'OCR 失败状态可更新')

console.log('译文保存与管理')
const trDoc = await saveReading({
  title: 'Translation PDF',
  type: 'pdf',
  content: 'Hello',
  blob: new Blob(['t']),
  pdf_translations: [
    { id: 'tr_1', page: 1, source: 'Hello', translated: '你好', created_at: 1000 },
  ],
})
const trRead = await getReading(trDoc.id)
eq(trRead?.pdf_translations?.length, 1, '译文历史落库可读回')
eq(trRead?.pdf_translations?.[0]?.translated, '你好', '译文内容保留')
await updatePdfTranslations(trDoc.id, [])
eq((await getReading(trDoc.id))?.pdf_translations?.length, 0, '译文可删除且不编造残留')

await storage.clearAll()
if (failed > 0) {
  console.error(`${failed} 项失败`)
  process.exit(1)
}
console.log('PDF 单测全部通过 ✓')
