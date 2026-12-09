/**
 * PDF 平台适配层（浏览器侧唯一接触 pdf.js / canvas 的地方）。
 *
 * 红线遵守：
 * - 页面不直接 import pdf.js、不直接 getContext('2d')；只调用本层公开 API。
 * - worker 走本地打包资源（?url），不请求外部 CDN，离线可用。
 * - 原始 Blob 只读：本层从不写回文件，只做 open / render / extract。
 */
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { buildPageText, type PdfPageText, type PdfTextItem } from '@/domain/pdf'
import { charWidthsForItems, glyphsFromShowTextArgs, type PdfGlyphWidth } from '@/domain/pdfSelect'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const SHOW_TEXT_OPS = new Set<number>([
  pdfjs.OPS.showText,
  pdfjs.OPS.showSpacedText,
  pdfjs.OPS.nextLineShowText,
  pdfjs.OPS.nextLineSetSpacingShowText,
])

/** 从已求值的操作符列表取出按阅读顺序排列的字形宽度。 */
function glyphsFromOperators(fnArray: readonly number[], argsArray: readonly unknown[]): PdfGlyphWidth[] {
  const out: PdfGlyphWidth[] = []
  for (let i = 0; i < fnArray.length; i += 1) {
    if (!SHOW_TEXT_OPS.has(fnArray[i]!)) continue
    const args = argsArray[i]
    const glyphs = Array.isArray(args) ? args[0] : null
    if (!Array.isArray(glyphs)) continue
    out.push(...glyphsFromShowTextArgs(glyphs))
  }
  return out
}

export interface PdfPageInfo {
  pageNumber: number
  /** CSS 像素下的页面尺寸（scale=1） */
  width: number
  height: number
}

export interface PdfPageHandle extends PdfPageInfo {
  /** 把该页原样绘制到 canvas；同一页重复绘制会先取消上一次任务 */
  render(canvas: HTMLCanvasElement, scale: number): Promise<void>
  /** 提取该页文本 + 可定位片段（不绘制） */
  text(scale: number): Promise<PdfPageText>
  cancelRender(): void
}

export interface PdfDocumentHandle {
  numPages: number
  page(index: number): Promise<PdfPageHandle>
  dispose(): Promise<void>
}

export async function openPdfDocument(blob: Blob): Promise<PdfDocumentHandle> {
  // 大文件（实测 150MB 全集）绝不能先 arrayBuffer() 再 Uint8Array：
  // 那会在主线程同时持有 Blob + ArrayBuffer + 视图 + pdf.js 副本，直接 OOM。
  // 用 blob: URL 让 worker 按 Range 流式读取，内存占用与页数无关。
  const url = URL.createObjectURL(blob)
  let doc: Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>
  try {
    const task = pdfjs.getDocument({ url, rangeChunkSize: 64 * 1024 })
    doc = await task.promise
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }

  return {
    numPages: doc.numPages,
    async page(index: number) {
      const page = await doc.getPage(index + 1)
      const base = page.getViewport({ scale: 1 })
      let renderTask: pdfjs.RenderTask | null = null

      return {
        pageNumber: index + 1,
        width: base.width,
        height: base.height,
        cancelRender() {
          renderTask?.cancel()
          renderTask = null
        },
        async render(canvas: HTMLCanvasElement, scale: number) {
          renderTask?.cancel()
          const viewport = page.getViewport({ scale })
          canvas.width = Math.max(1, Math.floor(viewport.width))
          canvas.height = Math.max(1, Math.floor(viewport.height))
          const ctx = canvas.getContext('2d')
          if (!ctx) throw new Error('浏览器未提供 canvas 2D 上下文')
          renderTask = page.render({ canvasContext: ctx, viewport })
          try {
            await renderTask.promise
          } finally {
            renderTask = null
          }
        },
        async text(scale: number): Promise<PdfPageText> {
          const viewport = page.getViewport({ scale })
          const content = await page.getTextContent()
          // 字形宽度在操作符列表里，不在 TextItem 上。对不上时均分，不猜坐标。
          let glyphs: PdfGlyphWidth[] = []
          try {
            const operators = await page.getOperatorList()
            glyphs = glyphsFromOperators(operators.fnArray, operators.argsArray)
          } catch {
            glyphs = []
          }
          const items: PdfTextItem[] = []
          for (const item of content.items) {
            if (!('str' in item)) continue
            const style = content.styles[item.fontName]
            items.push({
              str: item.str,
              transform: [
                item.transform[0],
                item.transform[1],
                item.transform[2],
                item.transform[3],
                item.transform[4],
                item.transform[5],
              ],
              width: item.width,
              hasEOL: item.hasEOL,
              ascent: typeof style?.ascent === 'number' ? style.ascent : undefined,
              descent: typeof style?.descent === 'number' ? style.descent : undefined,
            })
          }
          const widths = charWidthsForItems(items, glyphs)
          for (let i = 0; i < items.length; i += 1) {
            const row = widths[i]
            if (row) items[i]!.charWidths = row
          }
          return buildPageText(items, viewport.transform)
        },
      }
    },
    async dispose() {
      await doc.destroy()
      URL.revokeObjectURL(url)
    },
  }
}

/**
 * 把一页渲染成 JPEG Blob，供扫描版 PDF 走既有 PaddleOCR 链路。
 * canvas 2D 仍只在本服务层出现；原件只读，不写回。
 */
export async function renderPageImage(page: PdfPageHandle, maxEdge = 1600): Promise<Blob> {
  const scale = Math.min(2.5, Math.max(0.5, maxEdge / Math.max(page.width, page.height)))
  const canvas = document.createElement('canvas')
  await page.render(canvas, scale)
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('PDF 页面转图片失败'))),
      'image/jpeg',
      0.85,
    )
  })
}

/** 导入时逐页提取文本；原件不做任何改动。空文本的页如实返回空串。 */
export async function extractPdfText(
  blob: Blob,
  onProgress?: (done: number, total: number) => void,
): Promise<{ pages: string[]; text: string }> {
  const doc = await openPdfDocument(blob)
  const pages: string[] = []
  try {
    for (let i = 0; i < doc.numPages; i += 1) {
      const page = await doc.page(i)
      const extracted = await page.text(1)
      pages.push(extracted.text)
      onProgress?.(i + 1, doc.numPages)
    }
  } finally {
    await doc.dispose()
  }
  return { pages, text: pages.join('\n\n') }
}
