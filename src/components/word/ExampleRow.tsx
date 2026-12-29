import { useState } from 'react'
import { FollowButtons } from './FollowButtons'
import { Volume2, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { tokenize } from '@/lib/masking'
import { stripWordPunct } from '@/lib/wordSense'
import { speakFocused, isSpeechSupported } from '@/lib/speech'
import { scoreRemark } from '@/lib/followScore'
import { useFollowMic } from '@/hooks/useFollowMic'
import { useAppStore } from '@/store/useAppStore'

/**
 * 一条例句（需求 11 / 12 + 本轮版式）
 * ------------------------------------------------------------------
 * 版式：
 *  - 句子在左、**完整展示不截断**（长句换行、超长单词可断行）；
 *  - 播放 / 录音按钮在**右侧**，与例句同行（原来是左侧下方）；
 *  - 不自带圆角边框卡片：由外层用淡灰横线分隔（需求 8：横线、无阴影）；
 *  - 按钮 44×44，符合触摸目标下限。
 * 交互：
 *  - 喇叭：播放这句英文（走 audioBus 抢占，正在听书时先让位；口音跟随设置）；
 *  - 麦克风：跟读评分，逻辑见 hooks/useFollowMic（识别不可用时录音回听）；
 *  - 句子里每个单词可点：交给父组件弹释义窗。
 */
export function ExampleRow({
  en,
  zh,
  source,
  index,
  score,
  realScore,
  onScore,
  onWordClick,
  activeWord,
}: {
  en: string
  zh?: string
  source?: string
  index: number
  score: number | null
  /** true = 真实识别分；false = 模拟分（UI 必须标注） */
  realScore: boolean
  onScore: (score: number, real: boolean) => void
  onWordClick: (token: string, rect: DOMRect) => void
  activeWord?: string | null
}) {
  const slow = useAppStore((s) => s.settings.speed === 'slow')
  const accent = useAppStore((s) => s.settings.accent)
  const mic = useFollowMic(onScore, en)
  const { phase, msg } = mic
  const [hint, setHint] = useState('')
  const [playing, setPlaying] = useState(false)

  const canSpeak = isSpeechSupported()

  return (
    <div className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-start gap-2">
        {/* 句子：完整展示，不截断 */}
        <div className="min-w-0 flex-1">
          <p className="text-[15px] leading-relaxed text-foreground [overflow-wrap:anywhere]">
            {tokenize(en, 'en').map((tk, i) => {
              if (!tk.word) return <span key={i}>{tk.t}</span>
              const raw = stripWordPunct(tk.t)
              if (!raw) return <span key={i}>{tk.t}</span>
              const active =
                activeWord !== null &&
                activeWord !== undefined &&
                raw.toLowerCase() === activeWord.toLowerCase()
              return (
                <button
                  key={i}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onWordClick(raw, e.currentTarget.getBoundingClientRect())
                  }}
                  className={cn(
                    'rounded px-0.5 transition-colors',
                    active ? 'bg-primary/15 text-primary' : 'hover:bg-primary/10 hover:text-primary',
                  )}
                >
                  {tk.t}
                </button>
              )
            })}
          </p>
          {zh ? (
            <p data-testid="example-zh" className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">
              {zh}
            </p>
          ) : null}
        </div>

        {/* 播放 / 录音：右侧、与例句同行（需求 11） */}
        <div className="flex max-w-[94px] shrink-0 flex-wrap items-center gap-1.5 pt-0.5 sm:max-w-none">
          <button
            type="button"
            onClick={async () => {
              setHint('')
              if (!canSpeak) { setHint('当前浏览器不支持朗读，请用系统浏览器打开'); return }
              setPlaying(true)
              const ok = await speakFocused(en, slow, undefined, accent).catch(() => false)
              setPlaying(false)
              if (!ok) setHint('请检查系统英语语音包和声音权限')
            }}
            disabled={phase !== 'idle' || playing} aria-busy={playing}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-secondary text-primary disabled:opacity-40"
            aria-label={`播放第 ${index + 1} 句英文`}
            title="播放这句英文"
          >
            {playing ? <Loader2 className="animate-spin" size={18}/> : <Volume2 size={18}/>}
          </button>
          <FollowButtons mic={mic} text={en} disabled={playing} onBegin={() => setHint('')} />
        </div>
      </div>

      {hint && <p role="status" className="text-xs text-muted-foreground">{hint}</p>}
      {source && <p className="mt-1 break-words text-[10px] text-muted-foreground">{source}</p>}
      {score !== null ? (
        <div className="mt-1 flex items-center gap-2">
          <span
            className={cn(
              'flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold',
              score >= 80
                ? 'bg-primary/12 text-primary'
                : score >= 60
                  ? 'bg-amber-500/12 text-amber-600'
                  : 'bg-destructive/12 text-destructive',
            )}
          >
            {score} 分
            {!realScore && <span className="font-normal opacity-70">·模拟</span>}
          </span>
          <span className="text-xs text-muted-foreground">{scoreRemark(score)}</span>
        </div>
      ) : null}

      {msg ? <p className="mt-1.5 text-xs text-muted-foreground">{msg}</p> : null}
      {phase === 'recording' ? (
        <p className="mt-1.5 text-xs text-destructive">正在录音…再点一次麦克风结束</p>
      ) : null}
      {phase === 'recognizing' ? (
        <p className="mt-1.5 text-xs text-primary">正在听你读…</p>
      ) : null}
      {phase === 'replaying' ? (
        <p className="mt-1.5 text-xs text-primary">正在回放你的录音…点击停止</p>
      ) : null}
    </div>
  )
}
