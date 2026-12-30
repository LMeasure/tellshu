import { useState, useEffect } from 'react'
import { classicId, startClassic, type Classic } from '@/domain/classicReading'
import { getReading, setOnShelf } from '@/domain/learning'
import { useLayoutEffect, useRef } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Bookmark, ExternalLink, LoaderCircle } from 'lucide-react'
import { authorFor, guideFor, levels } from '@/domain/classicReading'
import { books } from './catalog'
import samples from '@/data/classicSamples.json'
import type { ReadingDoc } from '@/domain/types'
import { OriginalEdition } from './OriginalEdition'
import { EditionCover, LoadError, originalPage, useOpenClassic, useWishlist } from './classicActions'
import { MaterialShelfButton } from '@/components/import/MaterialShelfButton'

// 只接管返回按钮上的单指轻触。桌面、键盘和辅助技术继续走原生 click。
function bindDetailBack(button: HTMLButtonElement) {
  let start: { id: number; x: number; y: number } | undefined
  const reset = () => { start = undefined }
  const begin = (event: TouchEvent) => {
    const t = event.touches[0]
    start = event.touches.length === 1 && t
      ? { id: t.identifier, x: t.clientX, y: t.clientY }
      : undefined
  }
  const anotherFinger = (event: TouchEvent) => {
    if (event.touches.length > 1) reset()
  }
  const near = (t: Touch) => start && t && start.id === t.identifier &&
    Math.hypot(t.clientX - start.x, t.clientY - start.y) <= 10
  const move = (event: TouchEvent) => {
    if (event.touches.length !== 1 || !near(event.touches[0])) reset()
  }
  const end = (event: TouchEvent) => {
    const t = event.changedTouches[0]
    const tapped = !event.touches.length && event.changedTouches.length === 1 && near(t)
    reset()
    if (!tapped || !event.cancelable || !button.isConnected || button.disabled) return
    const box = button.getBoundingClientRect()
    if (t.clientX < box.left || t.clientX >= box.right || t.clientY < box.top || t.clientY >= box.bottom) return
    // 详情滚动结束后，部分触屏浏览器只发送 touchend。此处取消合成点击，复用原按钮的返回逻辑。
    event.preventDefault()
    if (event.defaultPrevented) button.click()
  }
  document.addEventListener('touchstart', anotherFinger, { capture: true, passive: true })
  button.addEventListener('touchstart', begin, { passive: true })
  button.addEventListener('touchmove', move, { passive: true })
  button.addEventListener('touchcancel', reset)
  button.addEventListener('touchend', end, { passive: false })
  window.addEventListener('blur', reset)
  return () => {
    document.removeEventListener('touchstart', anotherFinger, true)
    button.removeEventListener('touchstart', begin)
    button.removeEventListener('touchmove', move)
    button.removeEventListener('touchcancel', reset)
    button.removeEventListener('touchend', end)
    window.removeEventListener('blur', reset)
  }
}

export default function ClassicDetails({reading, onClose, onShelfChanged}: {reading?:ReadingDoc; onClose?:()=>void; onShelfChanged?:()=>void}) {
  const {id}=useParams()
  const sourceId=reading ? reading.source_site==='gutenberg' ? reading.source_id : undefined : id
  const book=books.find(b=>String(b.id)===sourceId)
  const guide=book && guideFor(book.id)
  const location=useLocation()
  const navigate=useNavigate()
  const {read,pending,failed,dismiss}=useOpenClassic()
  const {saved,toggle,temporary}=useWishlist()
  const root=useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    const main=root.current?.closest('main')
    if(main)main.scrollTop=0
    if(!reading && window.scrollY)window.scrollTo(0,0)
    root.current?.querySelector('h1')?.focus({preventScroll:true})
  },[id,reading?.id])
  useLayoutEffect(() => {
    const button = root.current?.querySelector<HTMLButtonElement>('.back-to-shelf')
    if (button) return bindDetailBack(button)
  }, [id, reading?.id])
  if(!reading && !book)return <main className="classic-library p-6">
    <p>未找到这本书。</p><Link to="/discover?tab=classics">返回书城</Link>
  </main>
  const author=book?.author || reading?.author || ''
  const [name,bio]=authorFor(author) ?? [author,'']
  const picked=book && saved.includes(book.id)
  const sample=book && (samples as Record<number,{en:string;zh:string;word:string}>)[book.id]
  const back=onClose ?? (()=>location.state?.fromShelf?navigate(-1):navigate('/discover?tab=classics',{replace:true}))
  const title=book?.zh || book?.title || reading?.title
  const open=()=>{if(onClose)onClose();else if(book)void read(book)}
  return <main ref={root} className="classic-library classic-details" aria-label="书籍详情">
    <div className="detail-page">
      <nav className="detail-nav">
        <button className="back-to-shelf" onClick={back}>
          <ArrowLeft size={18}/>{reading?'返回正文':'返回书城'}
        </button>
        {book && <button aria-pressed={!!picked} onClick={()=>toggle(book.id)}>
          <Bookmark size={17} fill={picked?'currentColor':'none'}/>{picked?'已想读':'想读'}
        </button>}
      </nav>
      {temporary && <p role="status">想读记录仅在当前会话保留。</p>}
      <header className={book?'book-profile':'book-profile local-profile'}>
        {book && <button className="profile-cover" disabled={pending===book.id} aria-busy={pending===book.id}
          aria-label={'打开《'+title+'》正文'} onClick={open}><EditionCover book={book}/>
          {pending===book.id && <span className="cover-loading" role="status">
            <LoaderCircle size={18}/><span className="sr-only">正在打开正文</span>
          </span>}
        </button>}
        <div className="min-w-0">
          <h1 tabIndex={-1}>{title}</h1>
          {book?.title && book.title!==title && <p className="profile-title" lang="en">{book.title}</p>}
          {name && <p className="profile-author">{name}</p>}
          {book && <p className="book-meta">{[book.category,guide?.level && levels[guide.level]].filter(Boolean).join('  ·  ')}</p>}
        </div>
      </header>
      {book && !reading && <div className="mb-4 flex flex-wrap items-center gap-3">
        <button className="rounded-xl bg-secondary px-5 py-3" disabled={pending!==null} onClick={open}>{pending?'载入中…':'在述树阅读'}</button>
        <ShelfAction book={book}/>
        {book.id===23950 && <a className="px-2 py-3 underline underline-offset-4" href="/classics/sg/1.html">按回阅读</a>}
      </div>}
      {failed && <LoadError book={failed} onRead={open} onDismiss={dismiss}/>}
      {guide?.guide && <section><h2>导读</h2><p>{guide.guide}</p></section>}
      {sample && <section className="book-excerpt"><h2>原著选句</h2>
        <blockquote lang="en">{sample.en.split(/(\b[A-Za-z]+\b)/).map((s,i)=>s===sample.word
          ?<Link key={i} to={'/word/'+s.toLowerCase()}>{s}</Link>:s)}</blockquote>
        <p className="book-translation">{sample.zh}</p>
      </section>}
      {bio && <section><h2>关于{name}</h2><p>{bio}</p></section>}
      {!book && !!reading?.chapters?.length && <section><h2>目录</h2>
        <ol>{reading.chapters.map((c,i)=><li key={i}>{c.title}</li>)}</ol>
      </section>}
      {reading && onShelfChanged && <div className="mb-4"><MaterialShelfButton doc={reading} onChanged={onShelfChanged}/></div>}
      {book && <footer className="book-links">
        {guide?.local && <OriginalEdition id={book.id}/>}
        <a href={originalPage(book.id)} target="_blank" rel="noopener noreferrer">Project Gutenberg <ExternalLink size={13}/></a>
      </footer>}
    </div>
  </main>
}

function ShelfAction({book}:{book:Classic}) {
  const [doc,setDoc]=useState<ReadingDoc>()
  const [state,setState]=useState('loading')
  useEffect(()=>{
    let live=true
    setState('loading')
    setDoc(undefined)
    classicId(book.id).then(getReading).then(d=>{if(live){setDoc(d ?? undefined);setState('idle')}})
      .catch(()=>{if(live)setState('error')})
    return ()=>{live=false}
  },[book.id])

  return <button disabled={state==='loading'} onClick={async()=>{
    setState('loading')
    try {
      const id=doc?.id ?? await startClassic(book)
      await setOnShelf(id,!doc?.on_shelf)
      setDoc(await getReading(id) ?? undefined)
      setState('idle')
    } catch {setState('error')}
  }}>{state==='loading'?'载入中…':state==='error'?'无法保存，点击重试':doc?.on_shelf?'移出书架':'加入书架'}</button>
}
