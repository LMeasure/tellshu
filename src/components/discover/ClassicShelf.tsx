import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Bookmark, ChevronRight, LoaderCircle, ChevronDown } from 'lucide-react'
import { authorFor, guideFor, levels } from '@/domain/classicReading'
import { books } from './catalog'
import { detailPath, EditionCover, LoadError, useOpenClassic, useWishlist } from './classicActions'
import { BookSearchPanel } from './BookSearchPanel'
import { TreeShelf, ShelfPager, shelfPageSize as pageSize } from './TreeShelf'
import { useCoverGestures } from './useCoverGestures'

const topics = [...new Set(books.map(book => book.category))]
const sources = {local:'内置原文',remote:'首次联网'}
const kind=(id:number,guide:ReturnType<typeof guideFor>)=>id===23950||guide?.local?'local':'remote'
const fold = (s:string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9一-龥]/g,'')
const index = books.map(b=>({
  book:b, guide:guideFor(b.id),
  key:fold([authorFor(b.author)?.[0] || '',b.title,b.zh,b.id===23950?'三国志演义 三國演義':'',b.author,b.category,b.id].join(' '))
}))
const featured = [23839,201,23962,45,24264,113,23950,55,23863,120,146,21]
const ordered = [...featured.flatMap(id=>index.filter(x=>x.book.id===id)), ...index.filter(x=>!featured.includes(x.book.id))]
// Restore the same history entry when leaving the reader or book details.
let position: {key:string;top:number;windowY:number;focus:string} | undefined

export function ClassicShelf() {
  const [params,setParams]=useSearchParams()
  const {key}=useLocation()
  const navigate=useNavigate()
  const {saved,toggle,temporary}=useWishlist()
  const {read,pending,failed,dismiss}=useOpenClassic()
  const gestures=useCoverGestures()
  const [notice,setNotice]=useState('')
  const [plot,setPlot]=useState<string|null>(()=>params.get('tab')==='books'?'':null)
  const shelf=useRef<HTMLElement>(null)
  const level=Number(params.get('level'))||0
  const source=params.get('source')||''
  const topic=params.get('topic')||''
  const q=params.get('q')||''
  const only=params.get('saved')==='1'
  const language=params.get('lang')||''
  const query=fold(q)
  const finding=params.has('find') || !!(q || level || source || topic)
  const matches=ordered.filter(({book:b,guide,key:terms})=>
    (!language || b.language===language) && (!topic || b.category===topic) && (!only || saved.includes(b.id))
    && (!level || guide?.level===level) && (!source || kind(b.id,guide)===source)
    && terms.includes(query))
  const pages=Math.ceil(matches.length/pageSize)
  const page=Math.max(0,Math.min((Number.parseInt(params.get('page')||'1',10)||1)-1,pages-1))
  const visible=matches.slice(page*pageSize,(page+1)*pageSize)

  useLayoutEffect(()=>{
    if(position?.key===key){
      const main=shelf.current?.closest('main')
      if(main)main.scrollTop=position.top
      if(position.windowY)window.scrollTo(0,position.windowY)
      if(position.focus)document.getElementById(position.focus)?.focus({preventScroll:true})
    }
  },[key])
  useEffect(()=>{
    if(!notice)return
    const timer=window.setTimeout(()=>setNotice(''),1700)
    return ()=>window.clearTimeout(timer)
  },[notice])
  function remember(){
    position={key,top:shelf.current?.closest('main')?.scrollTop||0,windowY:window.scrollY,focus:document.activeElement?.id||''}
  }
  function update(changes:Record<string,string>){
    gestures.cancel()
    const next=new URLSearchParams(params)
    next.set('tab','classics')
    next.delete('page')
    for(const [name,value] of Object.entries(changes)){
      if(value)next.set(name,value)
      else next.delete(name)
    }
    setParams(next,{replace:true})
  }
  function closeFinder(){
    gestures.cancel()
    if(plot!==null){
      setPlot(null)
      update({find:'all'})
    }else setParams({tab:'classics'},{replace:true})
  }
  function turn(n:number){
    update({page:String(n+1)})
  }
  if(plot!==null)return <section className="classic-library bookstore" aria-label="按情节找书">
    <BookSearchPanel key="plot" initialPlot={plot} onCancel={closeFinder}
      actions={<button onClick={closeFinder}>返回书目</button>}/>
  </section>
  return <section ref={shelf} className="classic-library bookstore" aria-label="经典书城"
    onPointerDownCapture={e=>{if(!(e.target as Element).closest('.tree-open'))gestures.cancel()}}>
    <div className="library-tools">
    <BookSearchPanel key="catalog" catalog={{
      value:q,
      open:()=>{if(!finding)update({find:'all'})},
      change:value=>update({q:value,find:'all'})
    }} onCancel={closeFinder} actions={<>
      <button className="only-saved" aria-pressed={only} onClick={()=>update({saved:only?'':'1'})}>
        <Bookmark size={16} fill={only?'currentColor':'none'}/>想读
      </button>
      {finding && <button onClick={closeFinder}>取消</button>}
    </>}/>
    <div className="library-languages" role="group" aria-label="正文语言">
      {['','zh','en'].map((lang,i)=><button key={lang} aria-pressed={language===lang} onClick={()=>update({lang})}>{['全部','中文','英文'][i]}</button>)}
    </div>
    <div className="shelf-options" role="group" aria-label="筛选书目">
      <div className={finding?"book-filters":"book-filters desktop-filters"}>
        <label>
          <select aria-label="书籍主题" value={topic} onChange={e=>update({topic:e.target.value})}>
            <option value="">全书目</option>
            {topics.map(name=><option key={name} value={name}>{name}</option>)}
          </select>
          <ChevronDown size={15} aria-hidden/>
        </label>
        <label>
          <select aria-label="阅读难度" value={level} onChange={e=>update({level:e.target.value==='0'?'':e.target.value})}>
            {levels.map((name,i)=><option key={name} value={i}>{name}</option>)}
          </select>
          <ChevronDown size={15} aria-hidden/>
        </label>
        <label>
          <select aria-label="原文来源" value={source} onChange={e=>update({source:e.target.value})}>
            <option value="">全部来源</option>
            {Object.entries(sources).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
          <ChevronDown size={15} aria-hidden/>
        </label>
      </div>
      <div className="book-results">
        <span aria-live="polite">{matches.length} 本</span>
        <ShelfPager page={page} pages={pages} onChange={turn}/>
        {finding && <button className="plot-search" onClick={()=>setPlot(q.trim())}>按情节找<ChevronRight size={15}/></button>}
      </div>
    </div>
    </div>
    {temporary && <p role="status">本次想读记录仅在当前会话保留。</p>}
    {notice && <div role="status" className="book-toast">{notice}</div>}
    <TreeShelf>
      {!matches.length && <p role="status" className="empty-branch">
        {only&&!saved.length?'双击封面，把书加入想读。':'没有匹配的书。'}
        <button onClick={()=>setParams({tab:'classics',find:'all'},{replace:true})}>查看全部</button>
      </p>}
      {visible.map(({book:b,guide})=>{
        const picked=saved.includes(b.id)
        const title=b.zh || b.title
        const start=()=>{gestures.cancel();remember();void read(b)}
        const save=()=>setNotice((toggle(b.id)?'已加入想读':'已移出想读')+' · '+title)
        const details=()=>{remember();navigate(detailPath(b.id),{state:{fromShelf:true}})}
        return <article key={b.id} className="tree-book" data-book={b.id} data-source={kind(b.id,guide)}>
          <button type="button" id={'cover-'+b.id} className="tree-open"
            aria-label={'阅读'+'《'+title+'》'+(picked?'，已加入想读':'')}
            aria-busy={pending===b.id} title={title+' · 双击切换想读，长按查看详情'}
            aria-keyshortcuts="Shift+Enter"
            onKeyDown={e=>{
              if(e.shiftKey && e.key==='Enter'){e.preventDefault();gestures.cancel();details()}
            }}
            {...gestures.bind(b.id,start,save,details)}>
            <span className="tree-cover">
              <EditionCover book={b}/>
              {picked && <Bookmark aria-hidden size={20} className="saved-ribbon" fill="currentColor"/>}
              {pending===b.id && <span role="status" className="cover-loading"><LoaderCircle size={18}/><span className="sr-only">载入中</span></span>}
            </span>
            <span className="tree-name"><span>{title}</span></span>
          </button>
        </article>
      })}
    </TreeShelf>
    {pending===23950 && <div role="status" className="book-toast">
      正在载入全书 · <a className="pointer-events-auto underline" href="/classics/sg/1.html">先读第一回</a>
    </div>}
    {failed && <LoadError book={failed} onDismiss={dismiss} onRead={()=>{remember();void read(failed)}}/>}
  </section>
}
