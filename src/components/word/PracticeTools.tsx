import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Loader2, Mic, Square, Volume2, X } from 'lucide-react'
import { useFollowMic } from '@/hooks/useFollowMic'
import { speakFocused } from '@/lib/speech'
import { useAppStore } from '@/store/useAppStore'
import { GESTURE_SHIELD_ATTR } from '@/lib/gestureShield'

export function PracticeTools({ text, hidden = false }: { text: string; hidden?: boolean }) {
  const clean = text.trim()
  return clean ? <Practice key={clean} text={clean} hidden={hidden} /> : null
}

function Practice({ text, hidden }: { text: string; hidden: boolean }) {
  const [note, setNote] = useState('')
  const accent = useAppStore(s => s.settings.accent)
  const slow = useAppStore(s => s.settings.speed === 'slow')
  const { phase, msg, heardText, toggle, clearMsg } = useFollowMic((score, real) => {
    if (real) setNote('跟读匹配度 ' + score + '%')
  })
  const [playing, setPlaying] = useState(false)
  const busy = phase !== 'idle'
  const status = phase === 'recording' ? '录音中，点方块结束' : phase === 'recognizing'
    ? '请跟读…' : phase === 'replaying' ? '回听中' : msg || note
  const button = 'inline-flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 text-primary hover:bg-primary/20 disabled:opacity-50'
  async function play() {
    if (playing || busy) return
    clearMsg()
    setPlaying(true)
    setNote('正在加载语音…')
    const ok = await speakFocused(text, slow, undefined, accent, () => setNote('朗读中…')).catch(() => false)
    setPlaying(false)
    setNote(ok ? '' : '无法朗读，请检查英语语音包或换用系统浏览器')
  }
  return (
    <span {...{ [GESTURE_SHIELD_ATTR]: '' }} data-practice=""
      className="inline-flex shrink-0 flex-col items-center align-middle"
      onMouseDown={e => e.preventDefault()} onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}
      onPointerDown={e => e.stopPropagation()} onPointerUp={e => e.stopPropagation()}>
      <span className="inline-flex gap-1">
        <button type="button" className={button} aria-busy={playing} disabled={busy || playing}
          aria-label={hidden ? '朗读当前单词' : '朗读 ' + text} title="朗读" onClick={() => void play()}>
          {playing ? <Loader2 className="animate-spin" size={17} /> : <Volume2 size={17} />}
        </button>
        <button type="button" aria-label={busy ? status : hidden ? '跟读当前单词' : '跟读 ' + text} title={busy ? status : '跟读'}
          disabled={playing || phase === 'recognizing'} className={button}
          onClick={() => { setNote(''); void toggle(text) }}>
          {busy ? <Square size={16} className="text-destructive" /> : <Mic size={17} />}
        </button>
      </span>
      {status && <span role="status" className="max-w-24 whitespace-normal text-center text-xs text-muted-foreground">{!hidden && note && heardText && <span className="block break-words">识别为 {heardText}</span>}{status}</span>}
    </span>
  )
}

/** 选中的普通正文也可以练习。跳过表单、编辑器和已有的练习控件。 */
export function SelectionPractice() {
  const [text, setText] = useState('')
  const navigate = useNavigate()
  const location = useLocation()
  useEffect(() => {
    setText('')
    if (location.pathname.startsWith('/reader/')) return
    function update() {
      const selection = window.getSelection()
      if (!selection?.rangeCount || selection.isCollapsed) {
        if (!document.activeElement?.closest('[data-selection-practice]')) setText('')
        return
      }
      const node = selection.getRangeAt(0).commonAncestorContainer
      const el = node instanceof Element ? node : node.parentElement
      if (el?.closest('input,textarea,[contenteditable=true],[data-practice],[data-selection-practice]') ||
        document.activeElement?.matches('input,textarea')) return
      const value = selection.toString().trim().replace(/\s+/g, ' ')
      setText(value.length <= 500 && /[a-z]/i.test(value) && !/[\u3400-\u9fff]/.test(value) ? value : '')
    }
    function dismiss(e: KeyboardEvent) { if (e.key === 'Escape') setText('') }
    document.addEventListener('selectionchange', update)
    document.addEventListener('keydown', dismiss)
    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('keydown', dismiss)
    }
  }, [location.key, location.pathname])
  if (!text) return null
  return (
    <aside data-selection-practice="" aria-label="选文跟读" onMouseDown={e => e.preventDefault()}
      className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] left-1/2 z-[110] flex w-[min(92vw,25rem)] -translate-x-1/2 items-center gap-2 rounded-2xl border border-border bg-card p-2 text-foreground shadow-lg">
      <div className="min-w-0 flex-1 pl-2">
        <div className="line-clamp-2 break-words text-sm">{text}</div>
        {/^[a-z]+(?:['’-][a-z]+)*$/i.test(text) &&
          <button type="button" className="text-xs text-primary" onClick={() => navigate('/word/' + encodeURIComponent(text))}>查看单词</button>}
      </div>
      <PracticeTools text={text} />
      <button type="button" className="p-2" aria-label="关闭选文跟读" onClick={() => setText('')}><X size={17} /></button>
    </aside>
  )
}
