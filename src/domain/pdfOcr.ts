/**
 * 扫描版 PDF 的 OCR 回退编排。
 *
 * 红线：
 * - 只把 PDF 页面渲染成图片交给既有 PaddleOCR 链路，**不修改原件**。
 * - OCR 文本只作为独立检索索引写入行内字段 `pdf_ocr_pages`，
 *   界面必须标明来源；绝不冒充原件内嵌文字。
 * - OCR 服务未接入 / 识别失败时如实返回原因，不编造文本。
 */
import type { PdfDocumentHandle } from '@/services/pdf'
import type { PdfOcrSpan } from '@/domain/types'

/** 与后端 SERVER_MAX_BATCH_FILES 一致（PaddleOCR 上游单批最多 100 张） */
const BATCH_SIZE = 100

export interface PdfOcrPageResult {
  page: number
  text: string
  /** 归一化文本框，供扫描页生成透明文本层 */
  blocks: PdfOcrSpan[]
}

export interface PdfOcrFailure {
  page: number
  message: string
}

export interface PdfOcrOutcome {
  pages: PdfOcrPageResult[]
  failures: PdfOcrFailure[]
  /** 按页码索引（1 起）的文本框；没识别出的页为空数组 */
  blocks: PdfOcrSpan[][]
}

/** PaddleOCR 返回的是上传图片像素坐标，按渲染图片尺寸归一化到 0..1 */
export function normalizeOcrBlocks(
  blocks: Array<{ text: string; bbox: [number, number, number, number] }> | null,
  imageWidth: number,
  imageHeight: number,
): PdfOcrSpan[] {
  if (!blocks || imageWidth <= 0 || imageHeight <= 0) return []
  const out: PdfOcrSpan[] = []
  for (const block of blocks) {
    const [x0, y0, x1, y1] = block.bbox
    if (!block.text.trim() || x1 <= x0 || y1 <= y0) continue
    out.push({
      text: block.text,
      x: x0 / imageWidth,
      y: y0 / imageHeight,
      width: (x1 - x0) / imageWidth,
      height: (y1 - y0) / imageHeight,
    })
  }
  return out
}

/** 后端令牌未配置时如实提示，不用空文本或规则替换冒充 OCR 结果 */
export function ocrFailureMessage(raw: string): string {
  if (/backend_unreachable|本地后端服务未连接/i.test(raw)) {
    return '本地后端服务未连接：请确认 shutree 后端已启动（默认 127.0.0.1:8787）'
  }
  if (/未配置|未接入|paddle_submit_failed|PaddleOCR|service_unavailable/i.test(raw)) {
    return 'OCR 服务未接入（后端未配置 PaddleOCR 令牌）'
  }
  if (/请求过于频繁|rate_limited|429/i.test(raw)) {
    return `${raw}（已完成页会自动跳过，稍后点「重新识别」即可继续）`
  }
  return raw || 'OCR 识别失败'
}

/**
 * 断点续识别：返回还没拿到文本的页码（从 1 开始）。
 * 已识别页直接跳过，避免重试时整本重来、撞后端 10 次/小时限流（每批 20 页）。
 */
export function pendingOcrPages(existing: string[], numPages: number): number[] {
  const done = new Set<number>()
  existing.forEach((text, i) => {
    if (text?.trim()) done.add(i + 1)
  })
  return Array.from({ length: numPages }, (_, i) => i + 1).filter((p) => !done.has(p))
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 逐页渲染 → 批量提交 OCR → 并行轮询。
 * pageNumbers 从 1 开始，与用户看到的页码一致。
 */
export async function recognizePdfPages(input: {
  blob: Blob
  pageNumbers: number[]
  sourceBook?: string
  pollIntervalMs?: number
  maxPolls?: number
  onProgress?: (done: number, total: number, phase: string) => void
}): Promise<PdfOcrOutcome> {
  const pages = [...new Set(input.pageNumbers.filter((n) => Number.isInteger(n) && n > 0))]
  if (pages.length === 0) return { pages: [], failures: [], blocks: [] }

  // 按需加载：不点 OCR 就不付出这段包体与网络成本
  const [pdfService, dictClient] = await Promise.all([
    import('@/services/pdf'),
    import('@/data/dictClient'),
  ])
  const pollInterval = input.pollIntervalMs ?? 2000
  const maxPolls = input.maxPolls ?? 30
  const outcome: PdfOcrOutcome = { pages: [], failures: [], blocks: [] }
  let rendered = 0
  /** 每页渲染图片的实际像素尺寸，用于把 OCR bbox 归一化 */
  const imageSizes = new Map<number, { width: number; height: number }>()

  const doc: PdfDocumentHandle = await pdfService.openPdfDocument(input.blob)
  try {
    for (let i = 0; i < pages.length; i += BATCH_SIZE) {
      const batch = pages.slice(i, i + BATCH_SIZE)
      const images: Array<{ blob: Blob; name: string }> = []
      for (const pageNo of batch) {
        const page = await doc.page(pageNo - 1)
        const image = await pdfService.renderPageImage(page)
        // 与 renderPageImage 内部同一套尺寸算法（maxEdge=1600，scale 夹在 0.5~2.5）
        const scale = Math.min(2.5, Math.max(0.5, 1600 / Math.max(page.width, page.height)))
        imageSizes.set(pageNo, {
          width: page.width * scale,
          height: page.height * scale,
        })
        images.push({ blob: image, name: `pdf-page-${pageNo}.jpg` })
        rendered += 1
        input.onProgress?.(rendered, pages.length, '正在把页面转成图片')
      }

      const submitted = await dictClient.submitMaterialScans(images, input.sourceBook ?? '')
      input.onProgress?.(rendered, pages.length, '正在识别文字')

      type ScanResult = { page: number; text?: string; blocks?: PdfOcrSpan[]; error?: string }
      const batchResults: ScanResult[] = await Promise.all(
        submitted.scans.map(async (scan, index): Promise<ScanResult> => {
          // 后端 scans 与提交图片同序；越界时给 0（空文本会被丢弃，不编造页码）
          const pageNo = batch[index] ?? 0
          for (let poll = 0; poll < maxPolls; poll += 1) {
            const job = await dictClient.fetchScanJob(scan.scanId)
            if (job.status === 'done') {
              const size = imageSizes.get(pageNo)
              return {
                page: pageNo,
                text: job.text ?? '',
                blocks: normalizeOcrBlocks(
                  job.blocks,
                  size?.width ?? 0,
                  size?.height ?? 0,
                ),
              }
            }
            if (job.status === 'failed') {
              return { page: pageNo, error: ocrFailureMessage(job.error?.message ?? '识别失败') }
            }
            await wait(pollInterval)
          }
          return { page: pageNo, error: 'OCR 识别超时，请稍后重试' }
        }),
      )

      for (const result of batchResults) {
        if (result.error) {
          outcome.failures.push({ page: result.page, message: result.error })
        } else if (result.text) {
          outcome.pages.push({ page: result.page, text: result.text, blocks: result.blocks ?? [] })
        }
        // 按页码索引存文本框，未识别的页保持空数组
        const pageIndex = result.page - 1
        if (pageIndex >= 0 && result.blocks?.length) {
          outcome.blocks[pageIndex] = result.blocks
        }
      }
    }
  } finally {
    await doc.dispose()
  }
  return outcome
}
