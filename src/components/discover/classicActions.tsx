import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ImageOff } from 'lucide-react'
import { guideFor, startClassic, type Classic } from '@/domain/classicReading'
import books from '@/data/classics.json'

export const originalPage = (id:number) => 'https://www.gutenberg.org/ebooks/' + id
export const detailPath = (id:number) => '/discover/classics/' + id
const savedKey = 'shushu.classics.wishlist.1'
const catalog = new Set(books.map(b=>b.id))
let sessionSaved: number[] | undefined

function readSaved(): number[] {
  if(sessionSaved) return sessionSaved
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(savedKey) || '[]')
    if(Array.isArray(ids)) return [...new Set<number>(ids.map(id=>id===7100 ? 76 : id).filter(id=>catalog.has(id)))]
  } catch { /* Private browsing can disable storage. */ }
  return []
}

export function useWishlist(){
  const [saved,setSaved]=useState(readSaved)
  const [temporary,setTemporary]=useState(!!sessionSaved)
  useEffect(()=>{
    const sync=(e:StorageEvent)=>{ if(!e.key || e.key===savedKey) setSaved(readSaved()) }
    window.addEventListener('storage',sync)
    return ()=>window.removeEventListener('storage',sync)
  },[])
  function toggle(id:number) {
    const current=readSaved()
    const adding=!current.includes(id)
    const next=adding ? [...current,id] : current.filter(n=>n!==id)
    setSaved(next)
    try {
      localStorage.setItem(savedKey,JSON.stringify(next))
      sessionSaved=undefined
      setTemporary(false)
    } catch {
      sessionSaved=next
      setTemporary(true)
    }
    return adding
  }
  return {saved,temporary,toggle}
}

export function useOpenClassic() {
  const navigate=useNavigate()
  const active=useRef<number|null>(null)
  const [pending,setPending]=useState<number|null>(null)
  const [failed,setFailed]=useState<Classic|null>(null)
  // A late mirror response must never take the reader away from another page.
  useEffect(()=>()=>{active.current=null},[])
  async function read(book:Classic) {
    if(active.current===book.id)return
    if(!guideFor(book.id)?.words){
      window.location.assign(originalPage(book.id))
      return
    }
    active.current=book.id
    setPending(book.id)
    setFailed(null)
    try {
      const id=await startClassic(book)
      if(active.current===book.id) navigate('/reader/'+id)
    }catch{
      if(active.current===book.id)setFailed(book)
    }finally{
      if(active.current===book.id){
        active.current=null
        setPending(null)
      }
    }
  }
  return {read,pending,failed,dismiss:()=>setFailed(null)}
}

export function LoadError({book,onRead,onDismiss}:{book:Classic;onRead:()=>void;onDismiss:()=>void}){
  return <div role="alert" className="book-error">
    《{book.zh}》未能载入
    <button type="button" onClick={onRead}>重试</button>
    <a href={originalPage(book.id)} target="_blank" rel="noopener noreferrer">查看原书页 ↗</a>
    <button type="button" onClick={onDismiss}>关闭</button>
  </div>
}

export function EditionCover({book}:{book:Classic}){
  const [failed,setFailed]=useState(false)
  return failed
    ? <span className="cover-unavailable"><ImageOff size={18}/>封面未载入</span>
    : <img alt={book.zh+' · '+book.title+' 封面'} draggable={false}
        src={(import.meta.env?.BASE_URL ?? '/')+'classics/covers/'+book.id+'.jpg'}
        onError={()=>setFailed(true)}/>
}
