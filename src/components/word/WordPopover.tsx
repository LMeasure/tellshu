import { useMemo } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, Volume2 } from 'lucide-react'
import { IconForward } from '@/components/icons/shushu'
import { OnlineWordTranslation } from '@/components/word/OnlineWordTranslation'
import type { ContentWord } from '@/data/types'
import { GESTURE_SHIELD_ATTR } from '@/lib/gestureShield'
import { speakFocused, isSpeechSupported } from '@/lib/speech'
import { parseDefinitionZh } from '@/lib/wordSense'

/**
 * 例句里点某个单词后的小弹窗（需求 6 / 7）
 * ------------------------------------------------------------------
 *  - 显示该单词（查词库得到的）音标 + 中文释义；
 *  - 释义按词性分组展示（词性左斜体灰固定列 + 释义右），与学习卡/详情页同款样式；
 *  - 「查看详情」跳到该单词的详情页；
 *  - 词库没收录就如实说没收录，不猜释义（项目铁律）。
 *
 * 定位：以被点词的矩形为锚点，默认挂在下方；下方空间不够就翻到上方。
 * 用 fixed + viewport 坐标，Portal 到 body：不受父容器滚动 / transform 影响，
 * 也不会把「在弹层里拖动选字」冒泡成学习页切词。
 */

const WIDTH = 268
/** 弹窗内释义区高度不固定，用 auto + maxHeight 兜底 */
const EST_HEIGHT = 200

export function WordPopover({
  raw,
  matched,
  data,
  loading,
  rect,
  onClose,
  onDetail,
}: {
  /** 用户点的原词（可能是 books 这种屈折形式） */
  raw: string
  /** 实际在词库里查到的词形（可能已还原） */
  matched: string | null
  data: ContentWord | null
  loading: boolean
  rect: DOMRect
  onClose: () => void
  onDetail: (word: string) => void
}) {
  const vw = typeof window === 'undefined' ? 375 : window.innerWidth
  const vh = typeof window === 'undefined' ? 667 : window.innerHeight
  const left = Math.min(Math.max(8, rect.left + rect.width / 2 - WIDTH / 2), Math.max(8, vw - WIDTH - 8))
  const below = rect.bottom + 8
  const top = below + EST_HEIGHT > vh ? Math.max(8, rect.top - EST_HEIGHT - 8) : below

  const target = data?.word ?? null

  /**
   * 释义分组：与学习卡(WordCard) / 详情页(WordDetail) 同款纯函数 parseDefinitionZh。
   * 真实数据 definition_zh 是带词性前缀的一整串（如 "prep. ...；adv. ..."），
   * 直接整串塞会导致词性不分列、多义项挤一行；切分后按「词性左 + 释义右」分列展示。
   */
  const groups = useMemo(
    () => (data ? parseDefinitionZh(data.definition_zh ?? data.definition_en) : []),
    [data],
  )
  /** 词性列按本词最长词性留位（弹窗空间小，上限 8ch） */
  const posColWidth = useMemo(() => {
    const maxLen = groups.reduce((m, g) => Math.max(m, (g.pos || data?.pos || '释义').length), 0)
    return `${Math.min(Math.max(maxLen, 2), 8)}ch`
  }, [groups, data?.pos])

  const shield = { [GESTURE_SHIELD_ATTR]: '' }

  return createPortal(
    <>
      {/* 点空白处关闭；用 pointerdown 避免和单词自身的 click 打架。
          挡住事件，避免按下后拖动被下层切词 / 翻页接走。 */}
      <div
        className="fixed inset-0 z-40"
        {...shield}
        onPointerDown={(e) => {
          e.stopPropagation()
          e.preventDefault()
          onClose()
        }}
        onPointerMove={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onPointerCancel={(e) => e.stopPropagation()}
      />
      <div
        className="fixed z-50 select-text rounded-xl border border-border bg-card p-3 shadow-soft"
        style={{ left, top, width: WIDTH, touchAction: 'auto' }}
        data-testid="word-popover"
        {...shield}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerMove={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onPointerCancel={(e) => e.stopPropagation()}
      >
        <div className="flex items-baseline gap-2">
          <span className="text-lg font-semibold text-foreground">{raw}</span>
          {data?.ipa ? <span className="text-xs text-muted-foreground">/{data.ipa}/</span> : null}
          {target && isSpeechSupported() ? (
            <button
              type="button"
              onClick={() => void speakFocused(target, false)}
              className="ml-auto flex h-7 w-7 items-center justify-center rounded-full bg-secondary text-primary"
              aria-label="朗读这个单词"
              title="朗读"
            >
              <Volume2 className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        <div className="mt-1.5 min-h-[42px] text-sm leading-relaxed text-foreground">
          {loading ? (
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在查词…
            </span>
          ) : data?.definition_zh || data?.definition_en ? (
            /* 释义按词性分组展示，与学习卡/详情页同款样式（词性左斜体灰 + 释义右） */
            <div className="space-y-1">
              {groups.map((g, gi) => (
                <div key={`${g.pos}-${gi}`} className="flex items-start gap-1.5">
                  <span
                    className="shrink-0 text-[12px] italic leading-relaxed text-muted-foreground"
                    style={{ width: posColWidth }}
                  >
                    {g.pos || data?.pos || '释义'}
                  </span>
                  <p className="min-w-0 flex-1 break-words text-[13px] leading-relaxed text-foreground">
                    {g.senses.join('；')}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <span className="text-muted-foreground">词库未收录这个词，暂时没有释义</span>
          )}
          {!loading && data === null ? <OnlineWordTranslation text={raw} compact /> : null}
        </div>

        {matched && matched.toLowerCase() !== raw.toLowerCase() ? (
          <p className="mt-1 text-[11px] text-muted-foreground">按原形「{matched}」查到</p>
        ) : null}

        <button
          type="button"
          disabled={!target}
          onClick={() => target && onDetail(target)}
          className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg bg-primary py-2 text-sm font-medium text-primary-foreground disabled:opacity-40"
        >
          查看详情 <IconForward className="h-4 w-4" />
        </button>
      </div>
    </>,
    document.body,
  )
}
