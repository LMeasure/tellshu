import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import type { ReadingDoc } from '@/domain/types'
import './bookPage.css'

const Details=lazy(()=>import('@/components/discover/ClassicGuide'))

export function ReaderBookTitle({doc, first, last, scroll, onShelfChanged}:{
  doc:ReadingDoc; first:number; last:number; scroll:boolean; onShelfChanged:()=>void
}) {
  const location=useLocation()
  const navigate=useNavigate()
  const modal=useRef<HTMLDialogElement>(null)
  const [visible,setVisible]=useState<number>()
  const open=location.hash==='#details'
  const title=doc.source_site==='gutenberg' ? doc.title.split(' · ')[0] : doc.title
  const chapters=doc.chapters || []
  useLayoutEffect(()=>{
    if(!scroll){ setVisible(undefined);return }
    const list=document.querySelector('.page-flip-layer.reader-scroll')
    const rows=list?.querySelector('article')?.children
    if(!list || !rows?.length)return
    // Scroll percentage is not a reliable chapter position for short lines and long paragraphs.
    const readTop=()=>{
      const top=list.getBoundingClientRect().top
      let lo=0,hi=rows.length-1
      while(lo<hi){
        const mid=(lo+hi)>>1
        if(rows[mid].getBoundingClientRect().bottom<=top)lo=mid+1
        else hi=mid
      }
      setVisible(Number(rows[lo].getAttribute('data-para')))
    }
    readTop()
    list.addEventListener('scroll',readTop,{passive:true})
    window.addEventListener('resize',readTop)
    return ()=>{
      list.removeEventListener('scroll',readTop)
      window.removeEventListener('resize',readTop)
    }
  },[doc.id,scroll])
  const para=scroll && visible!==undefined?visible:first
  let chapter=''
  for(const entry of chapters){
    if(entry.para>para)break
    chapter=entry.title
  }
  if(!scroll){
    const heading=chapters.find(c=>c.para>=first && c.para<=last)
    if(heading)chapter=heading.title
  }
  if(!chapter && chapters.length)chapter='卷首'
  const close=()=>location.state?.fromReading?navigate(-1):navigate(location.pathname+location.search,{replace:true})
  useLayoutEffect(()=>{
    const el=modal.current
    if(!el || !open)return
    el.showModal()
    return ()=>el.close()
  },[open])
  return <>
    <Link className="reader-identity" draggable={false} tabIndex={location.hash==='#relationships'?-1:0} to="#details" state={{fromReading:true}} title={chapter?title+' · '+chapter:title}
      aria-label={'查看《'+title+'》详情'+(chapter?'，当前章节 '+chapter:'')}>
      <span className="reader-book-name">{title}<ChevronRight size={14} aria-hidden/></span>
      {chapter && <span className="reader-book-chapter">{chapter}</span>}
    </Link>
    {open && createPortal(<dialog ref={modal} className="reader-detail-dialog" aria-label="书籍详情"
      onCancel={e=>{e.preventDefault();close()}}
      onTouchStart={e=>e.stopPropagation()} onTouchEnd={e=>e.stopPropagation()}
      onKeyDown={e=>e.stopPropagation()}>
      <Suspense fallback={<div role="status" className="p-6">正在打开书籍详情…</div>}>
        <Details reading={doc} onClose={close} onShelfChanged={onShelfChanged}/>
      </Suspense>
    </dialog>, document.body)}
  </>
}
