import first from '@/data/first100.json'
import batches from '@/data/classicBatches'
import authors from '@/data/classicAuthors.json'
import { getReading, saveReading } from '@/domain/learning'
import { scopeKey, getCurrentOwner } from '@/domain/owner'
import { parseTxtBook } from '@/lib/epub'

export type Classic = {id:number; title:string; zh:string; author:string;language?:string}
export type Guide = {
  level:number; guide:string; local?:boolean; repo?:string; p?:string; words?:number; unique?:number
  enc?:string; sha?:string; digest?:string; reason?:string; lines?:boolean
  markers?:string[]; keepLast?:boolean; multilingual?:boolean
}
const guides: Record<number,Guide> = Object.assign({},first,...batches)
export const guideFor = (id:number): Guide | undefined => guides[id]
export const sourceKind = (g?:Guide) => g?.local ? 'local' : g?.words ? 'remote' : 'link'
export function sourceNote(g:Guide){
  if(g.reason==='short')return '英文正文过短，保留原书资料页。'
  if(g.reason==='boundary'||g.reason==='id')return '正文起止标记或书号未通过核验，暂仅提供原书页。'
  if(g.reason==='missing'||g.reason==='error')return '暂未取得可核验的镜像，点击书名查看原书页。'
  return '镜像版本标有版权限制，仅提供书名外链。'
}
export const authorFor = (author:string) => (authors as Record<string,string[]>)[author]
export const levels = ['全部难度','入门挑战','进阶阅读','文学挑战']

export function extractClassic(id:number, raw:string) {
  const text=raw.replace(/\r/g,'')
  const start=id===1448 ? /^\*END THE SMALL PRINT!.*END\*$/m : /^\*\*\*\s*START OF (?:THIS|THE) PROJECT GUTENBERG.*$/im
  const end=id===1448 ? /^End of The Project Gutenberg Etext of Heidi/m : /^\*\*\*\s*END OF (?:THIS|THE) PROJECT GUTENBERG.*$/im
  const g=guideFor(id)
  const a=start.exec(text), b=end.exec(text)
  // For pinned legacy files only, match the exact two lines verified for that edition.
  const first=g?.markers ? text.indexOf(g.markers[0]) : a?.index ?? -1
  const last=g?.markers ? text.lastIndexOf(g.markers[1]) : b?.index ?? -1
  const offset=first+(g?.markers?.[0].length ?? a?.[0].length ?? 0)
  if(first<0 || last<=offset) throw Error('版本标记不符')
  const header=text.slice(0,first)
  if(/COPYRIGHTED Project Gutenberg|copyrighted material|permission of the copyright holder/i.test(header)) throw Error('版本受限')
  if(guideFor(id)?.sha && !new RegExp('(?:#|no\\.?|number)\\s*0*'+id+'\\b','i').test(header)) throw Error('书号不符')
  return text.slice(offset,last+(g?.keepLast ? g.markers![1].length : 0)).trim()
}
export function prepareClassic(id:number,body:string){
  const guide=guideFor(id)
  const words=body.match(/[a-z]+(?:['’-][a-z]+)*/gi)??[]
  if(!guide?.words || words.length!==guide.words || /[\uFFFD\x00-\x08\x0E-\x1F\x80-\x9F]|â€|Ã[\u0080-\u00bf]|Â /.test(body)) throw Error('正文与核验版本不符')
  const blocks=body.trim().split(/\n\s*\n/).map(t=>t.trim()).filter(Boolean)
  const paragraphs=blocks.map(t=>guide.lines || id===136 || /\n[ \t]{3,}/.test(t) ? t : t.replace(/\s*\n\s*/g,' '))
  const parsed=parseTxtBook(paragraphs.join('\n\n'))
  const lines=parsed.content.split('\n\n')
  const chapters:{title:string;para:number}[]=[]
  lines.forEach((line,para)=>{
    const next=lines[para+1]||''
    if((id===135 && /^CHAPTER [IVXL]+--/.test(line)) ||
       (id===201 && /^Section \d+\./.test(line)) ||
       (id===84 && /^(?:Letter|Chapter) \d+$/.test(line))) chapters.push({title:line,para})
    if(id===21 && /^[A-Z][a-zA-Z -]{3,65}$/.test(line) && next.length>80) chapters.push({title:line,para})
    if((id===120||id===146)&&/^\d{1,2}$/.test(line)&&next.length<80) chapters.push({title:line+' '+next,para})
    if(id===343 && /^[IVXL]+\.?--/.test(line)) chapters.push({title:line,para})
  })
  if(id===55) {
    const numbered = new Map<number,{title:string;para:number}>()
    lines.forEach((line,para)=>{
      const m=line.match(/^(\d+)\.\s+\D/)
      if(m && line.length<80) numbered.set(Number(m[1]),{title:line,para})
    })
    chapters.splice(0,chapters.length,...[...numbered.values()].sort((a,b)=>a.para-b.para))
  }
  const patterns:Record<number,RegExp>={
    45:/^CHAPTER [IVXL]+\./,809:/^PART [IV]+\./,
    902:/^The (Happy Prince|Nightingale and the Rose|Selfish Giant|Devoted Friend|Remarkable Rocket)\.$/i,
    1332:/^(Peter Pan|The Thrush's Nest|The Little House|Lock-out Time)$/i,
  }
  if(patterns[id]){
    const sections=new Map<string,{title:string;para:number}>()
    lines.forEach((line,para)=>{
      if(patterns[id].test(line))sections.set(line.toLowerCase(),{title:line,para})
    })
    chapters.push(...[...sections.values()].sort((a,b)=>a.para-b.para))
  }
  if(id===136)lines.forEach((line,para)=>{
    if(/^[IVXL]+$/.test(line)&&lines[para+1]?.length<70)chapters.push({title:lines[para+1],para})
  })
  if(chapters.length>1) parsed.chapters=chapters
  return parsed
}
const opening=new Map<string,Promise<string>>()

// Git's blob ID covers the header and raw file bytes, before decoding or trimming.
export async function decodeClassic(id:number, bytes:ArrayBuffer) {
  const g=guideFor(id)
  if(!g?.words)throw Error('暂未接入')
  const raw=g.enc==='cp437' ? decodeMarbot(new Uint8Array(bytes)) :
    new TextDecoder(g.enc ?? (id===5314?'windows-1252':'utf-8'),{fatal:true}).decode(bytes)
  const body=g.local ? raw.replace(/\r\n/g,'\n') : extractClassic(id,raw)
  const expected=g.local ? g.digest : g.sha
  if(expected){
    const encoder=new TextEncoder()
    const content=g.local ? encoder.encode(body) : new Uint8Array(bytes)
    const head=g.local ? new Uint8Array() : encoder.encode('blob '+bytes.byteLength+'\0')
    const input=new Uint8Array(head.length+content.length)
    input.set(head)
    input.set(content,head.length)
    const hash=await crypto.subtle.digest(g.local?'SHA-256':'SHA-1',input)
    const actual=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')
    if(actual!==expected)throw Error('正文与核验版本不符')
  }
  return body
}
// The pinned #2401 edition uses just six non-ASCII CP437 bytes. Browsers lack
// that decoder. Reject other bytes instead of silently inserting replacements.
function decodeMarbot(bytes:Uint8Array){
  const accent:Record<number,string>={133:'à',135:'ç',136:'ê',137:'ë',139:'ï',148:'ö'}
  let raw=''
  for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return raw.replace(/[\x80-\xff]/g,c=>accent[c.charCodeAt(0)] ?? '�')
}
export async function classicId(id:number) {
  return scopeKey(await getCurrentOwner(),'classic-gutenberg-'+id)
}

export function prepareLibraryText(id:number,raw:string) {
  const text=raw.replace(/\r/g,'')
  const start=/^\*{3}\s*START OF (?:THIS|THE) PROJECT GUTENBERG.*$/im.exec(text)
  const end=/^\*{3}\s*END OF (?:THIS|THE) PROJECT GUTENBERG.*$/im.exec(text)
  const header=text.slice(0,start?.index ?? 0)
  if(!start || !end || end.index<=start.index ||
    !(new RegExp('(?:#|ebooks/)0*'+id+'\\b','i').test(header) ||
      new RegExp('EBOOK +'+id+' +[*]{3}$','i').test(start[0])) ||
    /copyrighted project gutenberg|permission of the copyright holder/i.test(header))
    throw Error('无法核对版本')
  const body=text.slice(start.index+start[0].length,end.index).trim()
  if(!body || /[\uFFFD\x00]/.test(body))throw Error('正文无效')
  if(id===23950) {
    const book=parseTxtBook(body)
    const chapters: {title:string;para:number}[]=[]
    book.content.split(/\n+/).forEach((title,para)=>{
      if(/^第[一二三四五六七八九十百○〇零]+回[：:]/.test(title)) chapters.push({title,para})
    })
    if(chapters.length!==120)throw Error('三国演义章节不完整')
    return {...book,chapters}
  }
  if(/[\u4e00-\u9fff]{3}/.test(body))return parseTxtBook(body)
  return parseTxtBook(body.replace(/([^\n])\n(?=[^\s])/g,(_,c:string)=>/[\u3000-\u9fff]/.test(c)?c:c+' '))
}

async function loadText(book:Classic) {
  const g=guideFor(book.id)
  const get=async(url:string,timeout:number)=>{
    const controller=new AbortController()
    const stop=()=>controller.abort()
    let timer=setTimeout(stop,timeout)
    try {
      const response=await fetch(url,{signal:controller.signal,credentials:'omit'})
      if(!response.ok)throw Error('无法读取原文')
      if(book.id!==23950 || !response.body)return await response.arrayBuffer()
      // Allow slow downloads while bytes are still arriving.
      const reader=response.body.getReader()
      const chunks:Uint8Array<ArrayBuffer>[]=[]
      for (;;) {
        const next=await reader.read()
        if(next.done)break
        chunks.push(next.value.slice())
        clearTimeout(timer)
        timer=setTimeout(stop,timeout)
      }
      return await new Blob(chunks).arrayBuffer()
    } finally {clearTimeout(timer)}
  }
  if(book.id===23950) {
    const decode=(bytes:ArrayBuffer)=>new TextDecoder('utf-8',{fatal:true}).decode(bytes)
    try {
      return prepareLibraryText(book.id,decode(await get('/classics/23950.txt',18000)))
    } catch {
      // Some browser caches return an old SPA shell with HTTP 200 for this text URL.
      const parts:string[]=[]
      for(let i=0;i<12;i+=4) {
        const batch=await Promise.all([0,1,2,3].map(async j=>{
          const part:unknown=JSON.parse(decode(await get('/classics/sg/part-'+(i+j)+'.json',12000)))
          if(typeof part!=='string')throw Error('分段正文无效')
          return part
        }))
        parts.push(...batch)
      }
      return prepareLibraryText(book.id,parts.join(''))
    }
  }
  if(g?.repo && g.p && g.words) {
    const url=g.local ? (import.meta.env?.BASE_URL ?? '/')+'classics/'+book.id+'.txt' :
      'https://raw.githubusercontent.com/'+g.repo+'/master/'+g.p
    try {
      return prepareClassic(book.id,await decodeClassic(book.id,await get(url,10000)))
    } catch (err) { if(g.local) throw err }
  }
  const raw=await get('/library/text/'+book.id,40000)
  return prepareLibraryText(book.id,new TextDecoder('utf-8',{fatal:true}).decode(raw))
}
export async function startClassic(book:Classic) {
  const owner=await getCurrentOwner()
  const id=scopeKey(owner,'classic-gutenberg-'+book.id)
  const pending=opening.get(id)
  if(pending)return pending
  const run=async()=>{
    const old=await getReading(id)
    if(old?.content) return old.id
    const parsed=await loadText(book)
    if(await getCurrentOwner()!==owner)throw Error('账号已切换')
    const existing=await getReading(id)
    if(existing?.content)return existing.id
    const saved=await saveReading({id,title:book.zh && book.zh!==book.title ? book.zh+' · '+book.title : book.title,type:'book',...parsed,
      author:book.author,on_shelf:false,source_site:'gutenberg',source_id:String(book.id)})
    return saved.id
  }
  const task=run()
  opening.set(id,task)
  try{return await task}finally{opening.delete(id)}
}
