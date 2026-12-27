import { PracticeTools } from '@/components/word/PracticeTools'
import { useMemo } from 'react'
import { createPortal } from 'react-dom'
import { Loader2 } from 'lucide-react'
import type { ContentWord } from '@/data/types'
import { GESTURE_SHIELD_ATTR } from '@/lib/gestureShield'
import { parseDefinitionZh } from '@/lib/wordSense'

export interface PdfWordTranslation {
  word: string
  status: 'loading' | 'found' | 'missing' | 'error'
  entry: ContentWord | null
}

/**
 * 选区译文小窗：贴着选中文字，不进侧栏。
 * 每个词一行，释义按词性分组（与 WordPopover 同一套切分）。
 * 根节点带手势隔离，在弹窗里拖动不会把页面一起拖走。
 */
export function PdfTranslatePopup({
  anchor,
  items,
  onClose,
}: {
  anchor: { left: number; top: number; right: number; bottom: number }
  items: PdfWordTranslation[]
  onClose: () => void
}) {
  const vw = typeof window === 'undefined' ? 375 : window.innerWidth
  const vh = typeof window === 'undefined' ? 667 : window.innerHeight
  const width = Math.min(300, vw - 16)
  const left = Math.min(Math.max(8, (anchor.left + anchor.right) / 2 - width / 2), Math.max(8, vw - width - 8))
  const estimated = Math.min(280, 56 + items.length * 72)
  const below = anchor.bottom + 8
  const top = below + estimated > vh - 8 ? Math.max(8, anchor.top - estimated - 8) : below

  const shield = { [GESTURE_SHIELD_ATTR]: '' }

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-40"
        {...shield}
        onPointerDown={(e) => {
          e.stopPropagation()
          e.preventDefault()
          onClose()
        }}
      />
      <div
        className="fixed z-50 max-h-72 overflow-auto rounded-xl border border-border bg-card p-3 shadow-soft"
        style={{ left, top, width, touchAction: 'auto' }}
        data-testid="pdf-translate-popup"
        role="dialog"
        aria-label="选中单词的词库译文"
        {...shield}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerMove={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onPointerCancel={(e) => e.stopPropagation()}
      >
        <div className="mb-1 text-[11px] text-muted-foreground">词库译文 · {items.length} 个词</div>
        {items.length > 1 && <PracticeTools text={items.map(item => item.word).join(" ")} />}
        <ul className="space-y-2">
          {items.map((item, index) => (
            <li key={`${item.word}-${index}`}>
              <WordLine item={item} />
            </li>
          ))}
        </ul>
      </div>
    </>,
    document.body,
  )
}

function WordLine({ item }: { item: PdfWordTranslation }) {
  const groups = useMemo(
    () => (item.entry ? parseDefinitionZh(item.entry.definition_zh ?? item.entry.definition_en) : []),
    [item.entry],
  )
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-foreground">{item.word}</span>
        <PracticeTools text={item.word} />
        {item.entry?.ipa ? <span className="text-[11px] text-muted-foreground">/{item.entry.ipa}/</span> : null}
      </div>
      {item.status === 'loading' ? (
        <div className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" /> 正在查词库…
        </div>
      ) : item.status === 'error' ? (
        <div className="mt-0.5 text-xs text-destructive">查询失败</div>
      ) : item.status === 'missing' || groups.length === 0 ? (
        <div className="mt-0.5 text-xs text-muted-foreground">未收录</div>
      ) : (
        <div className="mt-0.5 space-y-0.5">
          {groups.map((group) => (
            <div key={`${item.word}-${group.pos}`} className="flex gap-2 text-xs leading-relaxed">
              <span className="w-[4.5ch] shrink-0 italic text-muted-foreground">{group.pos || '释义'}</span>
              <span className="text-foreground">{group.senses.join('；')}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
