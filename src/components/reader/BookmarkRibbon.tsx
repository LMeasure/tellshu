import { useEffect, useRef, useState } from 'react'

const TRIGGER = 68

/** 从书页上边缘下拉。只在松手时提交，横滑、选词和正常滚动由正文处理。 */
export function BookmarkRibbon({ marked, enabled, scroll, onToggle }: {
  marked: boolean
  enabled: boolean
  scroll: boolean
  onToggle: () => void
}) {
  const holder = useRef<HTMLDivElement>(null)
  const [distance, setDistance] = useState(0)
  const toggle = useRef(onToggle)
  toggle.current = onToggle
  useEffect(() => {
    const paper = holder.current?.closest<HTMLElement>('.reader-paper')
    if (!paper || !enabled) return
    let press: { id: number; x: number; y: number; dragged: boolean } | null = null
    let ignoreUntil = 0
    function reset() {
      if (press && paper?.hasPointerCapture(press.id)) paper.releasePointerCapture(press.id)
      press = null
      setDistance(0)
    }
    function start(e: PointerEvent) {
      if (press || !e.isPrimary) return reset()
      ignoreUntil = 0
      if (!paper || e.button !== 0 || !(e.target instanceof Element)) return
      if (e.target.closest('button,a:not(.reader-identity),input,textarea,select,dialog,[data-gesture-shield]')) return
      const head = paper.querySelector('header')
      if (!head || (scroll && !head.contains(e.target))) return
      if (e.clientY > head.getBoundingClientRect().bottom + 52 || window.getSelection()?.isCollapsed === false) return
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, dragged: false }
    }
    function move(e: PointerEvent) {
      if (!press || press.id !== e.pointerId) return
      const x = Math.abs(e.clientX - press.x), dy = e.clientY - press.y
      if (Math.max(x, Math.abs(dy)) < 8 && !press.dragged) return
      if (dy < 0 || x > dy * .65 || window.getSelection()?.isCollapsed === false) {
        ignoreUntil = performance.now() + 550
        return reset()
      }
      if (!press.dragged) {
        press.dragged = true
        if (paper?.isConnected && e.buttons) paper.setPointerCapture(e.pointerId)
      }
      setDistance(Math.min(98, dy))
      if (e.cancelable) e.preventDefault()
    }
    function finish(e: PointerEvent) {
      if (!press || press.id !== e.pointerId) return
      const dy = e.clientY - press.y
      const commit = press.dragged && dy >= TRIGGER && Math.abs(e.clientX - press.x) < dy * .65
        && window.getSelection()?.isCollapsed !== false
      if (press.dragged) ignoreUntil = performance.now() + 550
      reset()
      if (commit) toggle.current()
    }
    function click(e: MouseEvent) {
      if (e.detail && performance.now() < ignoreUntil) {
        ignoreUntil = 0
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    }
    paper.addEventListener('pointerdown', start, true)
    window.addEventListener('pointermove', move, {capture:true, passive:false})
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', reset, true)
    window.addEventListener('blur', reset)
    paper.addEventListener('click', click, true)
    return () => {
      reset()
      paper.removeEventListener('pointerdown', start, true)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', finish, true)
      window.removeEventListener('pointercancel', reset, true)
      window.removeEventListener('blur', reset)
      paper.removeEventListener('click', click, true)
    }
  }, [enabled, scroll])
  const amount = distance / TRIGGER
  return <div ref={holder} className="willow-holder" data-pulling={distance>0} data-marked={marked}>
    {distance>0 && <span className="willow-hint" role="status">
      {amount>=1?'松开':'下拉'}{marked?'取消书签':'添加书签'}
    </span>}
    <svg viewBox="0 0 40 148" aria-hidden="true" className="willow-sprig"
      data-testid={marked?'bookmark-ribbon':undefined}
      style={{transform:'translateY('+(marked ? distance * .23 : Math.min(0,-131+amount*131))+'px)'}}>
      <path d="M21 -6 Q14 22 23 56 Q31 92 17 135" fill="none" stroke="currentColor" strokeWidth="1.8"/>
      {[[18,8,-1],[18,23,1],[20,37,-1],[23,54,1],[25,69,-1],[26,85,1],[24,100,-1],[20,114,1]].map(([x,y,d],i)=>
        <g key={y} transform={'translate('+x+' '+y+') scale('+d+' 1)'}>
          <path d="M0 0 Q17 9 12 33 C9 22 1 21 0 0" fill={i%3===0?'#97ac53':'currentColor'}/>
          <path d="M0 0 Q8 10 12 33" stroke="#f2f4bb" strokeWidth=".7" fill="none" opacity=".75"/>
        </g>)}
    </svg>
  </div>
}
