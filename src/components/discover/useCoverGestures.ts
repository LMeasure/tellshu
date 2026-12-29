import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react'

// 封面和书名共享手势，等待第二次点按时不触发下载或入架。键盘操作立即响应。
const DOUBLE_MS=240
const HOLD_MS=520
const MOVE_PX=10

export function useCoverGestures(){
  const tap=useRef<{id:number;timer:number}|null>(null)
  const press=useRef<{pointer:number;x:number;y:number;timer:number}|null>(null)
  const ignoreClick=useRef(false)
  const second=useRef(false)

  function stopHold(){
    if(press.current)window.clearTimeout(press.current.timer)
    press.current=null
  }
  function cancel(){
    stopHold()
    if(tap.current)window.clearTimeout(tap.current.timer)
    tap.current=null
    second.current=false
    ignoreClick.current=true
  }
  useEffect(()=>{
    window.addEventListener('blur',cancel)
    window.addEventListener('scroll',cancel,true)
    return ()=>{
      window.removeEventListener('blur',cancel)
      window.removeEventListener('scroll',cancel,true)
      cancel()
    }
  },[])

  function bind(id:number,read:()=>void,save:()=>void,details:()=>void){
    return {
      onPointerDown(e:PointerEvent<HTMLButtonElement>){
        const again=tap.current?.id===id
        cancel()
        if(!e.isPrimary || e.button!==0)return
        second.current=again
        ignoreClick.current=false
        press.current={pointer:e.pointerId,x:e.clientX,y:e.clientY,timer:window.setTimeout(()=>{
          cancel()
          details()
        },HOLD_MS)}
      },
      onPointerMove(e:PointerEvent<HTMLButtonElement>){
        const p=press.current
        if(p && p.pointer===e.pointerId && Math.hypot(e.clientX-p.x,e.clientY-p.y)>MOVE_PX)cancel()
      },
      onPointerLeave(){if(press.current)cancel()},
      onPointerCancel:cancel,
      onPointerUp:stopHold,
      onContextMenu(e:MouseEvent<HTMLButtonElement>){e.preventDefault()},
      onClick(e:MouseEvent<HTMLButtonElement>){
        if(e.detail===0){cancel();read();return}
        if(ignoreClick.current)return
        if(second.current || tap.current?.id===id){
          cancel()
          save()
          return
        }
        tap.current={id,timer:window.setTimeout(()=>{tap.current=null;read()},DOUBLE_MS)}
      }
    }
  }
  return {bind,cancel}
}
