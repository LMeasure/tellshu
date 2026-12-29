/**
 * PDF 标注层（写独立行到 annotations 表，绝不修改原始 PDF 文件）。
 *
 * 与阅读器批注共用一张表和 doc_id 索引，用 `source:'pdf'` 区分；
 * 全部新增字段都是行内可选字段，零新增 Dexie version / 零改 stores()。
 * 删除原素材时 learning.deleteReading 已级联清理 annotations，无需额外钩子。
 */
import { storage } from '@/services/storage'
import { uuid } from '@/lib/uuid'
import { getCurrentOwner, rowOwnedBy, rowsOwnedBy } from './owner'
import type { PdfRect } from './pdf'
import type { AnnotationColor, AnnotationStyle, ReadingAnnotation } from './types'

const annotations = storage.table('annotations')

export interface AddPdfAnnotationInput {
  doc_id: string
  page: number
  start: number
  end: number
  text: string
  kind: ReadingAnnotation['kind']
  style?: AnnotationStyle
  color?: AnnotationColor
  thought?: string
  pdf_rects: PdfRect[]
  pdf_quote?: string
}

/** 只列出 PDF 标注层，不混入同一 doc 的其它来源批注 */
export async function listPdfAnnotations(docId: string): Promise<ReadingAnnotation[]> {
  const owner = await getCurrentOwner()
  const rows = rowsOwnedBy(await annotations.whereIndex('doc_id', docId), owner)
  return rows
    .filter((row) => (row as ReadingAnnotation).source === 'pdf')
    .sort((a, b) => a.created_at - b.created_at || a.page - b.page)
}

export async function addPdfAnnotation(input: AddPdfAnnotationInput): Promise<ReadingAnnotation> {
  const now = Date.now()
  const row: ReadingAnnotation = {
    ...input,
    // 阅读器批注的 para 语义不适用 PDF；保留 0 兼容既有类型，定位以 pdf_rects 为准
    para: 0,
    id: `an_${now}_${uuid()}`,
    owner: await getCurrentOwner(),
    source: 'pdf',
    created_at: now,
    updated_at: now,
  }
  await annotations.put(row)
  return row
}

export async function updatePdfAnnotation(
  id: string,
  patch: Partial<Pick<ReadingAnnotation, 'style' | 'color' | 'thought'>>,
): Promise<void> {
  const owner = await getCurrentOwner()
  const row = await annotations.get(id)
  if (!row || !rowOwnedBy(row, owner) || (row as ReadingAnnotation).source !== 'pdf') return
  await annotations.put({ ...row, ...patch, updated_at: Date.now() })
}

export async function deletePdfAnnotation(id: string): Promise<void> {
  const owner = await getCurrentOwner()
  const row = await annotations.get(id)
  if (!row || !rowOwnedBy(row, owner)) return
  await annotations.delete(id)
}

/** 素材跳转路径：PDF 原件走独立只读阅读页，其余走原阅读器。 */
export function readingHref(doc: { id: string; type: string; is_series?: boolean }): string {
  if (doc.is_series) return `/series/${doc.id}`
  return doc.type === 'pdf' ? `/pdf/${doc.id}` : `/reader/${doc.id}`
}
