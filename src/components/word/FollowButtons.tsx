import { useEffect, useState } from 'react'
import { AudioLines, Loader2, Mic, RotateCcw, Square } from 'lucide-react'
import type { useFollowMic } from '@/hooks/useFollowMic'

type MicState = ReturnType<typeof useFollowMic>

function RecordingTime() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const id = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => window.clearInterval(id)
  }, [])
  return <span className="text-[10px] tabular-nums leading-3">{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</span>
}

export function FollowButtons({ mic, text, disabled, onBegin }: {
  mic: MicState
  text: string
  disabled?: boolean
  onBegin?: () => void
}) {
  const {phase, toggle, hasRecording, canScore, replayLastRecording} = mic
  const pending = phase === 'starting' || phase === 'stopping'
  const idle = phase === 'idle'
  const label = {
    idle: '录音跟读', starting: '正在打开麦克风', recording: '停止录音并回听',
    stopping: '正在处理录音', recognizing: '停止识别', replaying: '停止回听',
  }[phase]
  const base = 'inline-flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-full transition-colors disabled:opacity-60'
  const normal = base + ' bg-secondary text-primary'
  return <>
    <button type="button" aria-label={label} title={label} aria-busy={pending}
      disabled={pending || (idle && disabled)} data-mic-phase={phase}
      className={idle ? normal : base + (phase === 'recording' ? ' bg-rose-600 text-white motion-safe:animate-pulse' : ' bg-primary text-primary-foreground')}
      onClick={() => { if (idle) onBegin?.(); void toggle(text, true) }}>
      {pending ? <Loader2 className="animate-spin" size={18} /> : idle ? <Mic size={18} /> :
        <><Square size={14} fill="currentColor" />{phase === 'recording' ? <RecordingTime /> :
          <span className="text-[10px]">{phase === 'recognizing' ? '识别中' : '回听中'}</span>}</>}
    </button>
    {hasRecording && idle && <button type="button" title="再次回听" aria-label="再次回听" disabled={disabled}
      className={normal} onClick={replayLastRecording}><RotateCcw size={16}/><span className="text-[10px]">回听</span></button>}
    {canScore && idle && <button type="button" title="跟读评分" aria-label="跟读评分" disabled={disabled}
      className={normal} onClick={() => { onBegin?.(); void toggle(text) }}>
      <AudioLines size={16}/><span className="text-[10px]">评分</span>
    </button>}
  </>
}
