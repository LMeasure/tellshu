import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translateText, type TranslateResult } from '@/data/dictClient'
import {
  dictionaryMissWord,
  inferTranslatePair,
  isTranslateUnavailable,
  translateSourceLabel,
} from '@/lib/onlineTranslate'
import { cn } from '@/lib/utils'

/**
 * 词库没有这个词时，让用户自己点一次在线翻译。
 * 结果只画在当前界面上，不写入词库、扫描库或生词本释义。
 * 未接入或失败就说明原因，不补一条假释义。
 */
export function OnlineWordTranslation({
  text,
  compact = false,
}: {
  text: string
  compact?: boolean
}) {
  const word = dictionaryMissWord(text)
  const [phase, setPhase] = useState<'idle' | 'loading' | 'done' | 'unavailable' | 'failed'>('idle')
  const [result, setResult] = useState<TranslateResult | null>(null)
  const [message, setMessage] = useState('')
  const seq = useRef(0)
  const seenWord = useRef(word)

  useEffect(() => {
    if (seenWord.current === word) return
    seenWord.current = word
    seq.current += 1
    setPhase('idle')
    setResult(null)
    setMessage('')
  }, [word])

  if (word === null) return null
  const query = word

  const run = async (): Promise<void> => {
    const ticket = ++seq.current
    const pair = inferTranslatePair(query)
    setPhase('loading')
    setResult(null)
    setMessage('')
    try {
      const translated = await translateText(query, pair.source, pair.target)
      if (ticket !== seq.current) return
      if (translated.translatedText.trim() === '') {
        setPhase('failed')
        setMessage('翻译服务没有返回译文')
        return
      }
      setResult(translated)
      setPhase('done')
    } catch (error) {
      if (ticket !== seq.current) return
      const detail = error instanceof Error ? error.message : '翻译失败'
      if (isTranslateUnavailable(error)) {
        setPhase('unavailable')
        setMessage(detail)
        return
      }
      setPhase('failed')
      setMessage(detail)
    }
  }

  return (
    <div className={cn('text-left', compact ? 'mt-2 space-y-1.5' : 'mx-auto mt-3 max-w-sm space-y-2')}>
      {phase === 'idle' || phase === 'loading' ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={compact ? 'h-8 w-full px-2 text-xs' : 'w-full'}
          disabled={phase === 'loading'}
          onClick={() => void run()}
          aria-label={`在线翻译「${query}」`}
          title="调用在线翻译。结果只在这里显示，不会写入词库。"
        >
          {phase === 'loading' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          {phase === 'loading' ? '正在在线翻译…' : '在线翻译'}
        </Button>
      ) : null}

      {phase === 'done' && result !== null ? (
        <div className="rounded-lg bg-secondary/60 px-3 py-2">
          <p className="text-[11px] text-muted-foreground">
            {translateSourceLabel(result.provider)} · 在线翻译，不是词库释义
          </p>
          <p className={cn('mt-1 leading-relaxed text-foreground', compact ? 'text-xs' : 'text-sm')}>
            {result.translatedText}
          </p>
        </div>
      ) : null}

      {phase === 'unavailable' ? (
        <div className="rounded-lg bg-secondary/60 px-3 py-2">
          <p className="text-[11px] font-medium text-foreground">服务未接入</p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            {message}。未接入时不返回译文，也不会编造释义。
          </p>
        </div>
      ) : null}

      {phase === 'failed' ? (
        <div className="rounded-lg bg-secondary/60 px-3 py-2">
          <p className="text-[11px] font-medium text-foreground">在线翻译失败</p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            {message}。没有得到译文，也不会编造释义。
          </p>
          <button
            type="button"
            className="mt-1 text-[11px] text-primary"
            onClick={() => {
              setPhase('idle')
              setMessage('')
            }}
          >
            重试
          </button>
        </div>
      ) : null}
    </div>
  )
}
