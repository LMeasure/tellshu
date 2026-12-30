import 'fake-indexeddb/auto'
import {JSDOM} from 'jsdom'
import {readFileSync, existsSync} from 'node:fs'
import {strict as assert} from 'node:assert'
import books from '../src/data/classics.json'
const win=new JSDOM('<main/>',{url:'http://localhost/'}).window
for (const [key,value] of Object.entries({window:win,document:win.document,navigator:win.navigator,localStorage:win.localStorage,sessionStorage:win.sessionStorage,CustomEvent:win.CustomEvent,location:win.location}))Object.defineProperty(globalThis,key,{value,configurable:true})
const {startClassic,prepareClassic,guideFor,extractClassic,decodeClassic,authorFor}=await import('../src/domain/classicReading')
const {getReading,saveReading}=await import('../src/domain/learning')
const body=(id:number)=>readFileSync('public/classics/'+id+'.txt','utf8')
let calls=0
globalThis.fetch=async url=>{calls++;return new Response(readFileSync('public'+String(url)))}
assert.equal(books.filter(b=>guideFor(b.id)).length,1000)
for(const b of books){
  const g=guideFor(b.id)!
  assert(b.zh && g.guide && authorFor(b.author)?.[1],String(b.id))
  if(g.words)assert(g.repo && g.p && g.level>0 && g.level<=3)
}
for(let n=1;n<=10;n++){
  const group=books.filter(b=>b.batch===n)
  assert.equal(group.length,100)
  assert(group.filter(b=>guideFor(b.id)?.local).length>=2)
}
for(const b of books.filter(b=>guideFor(b.id)?.local)){
 const buf=new TextEncoder().encode(body(b.id)).buffer
 const content=prepareClassic(b.id,await decodeClassic(b.id,buf))
 console.log(b.id,content.chapters.length,content.chapters[0]?.title)
 const expected:Record<number,number>={45:38,55:24,146:19,120:34,902:5,1332:4,809:4,201:22,135:365,84:28,11:12,215:7}
 if(expected[b.id])assert.equal(content.chapters.length,expected[b.id])
 assert(content.content.length>3000)
 const paragraphs=content.content.split('\n\n')
 for(const [i,c] of content.chapters.entries()){
   assert(paragraphs[c.para] && (!i || c.para>content.chapters[i-1].para))
 }
 if(b.id===1065)assert(paragraphs.length>=100)
 assert.throws(()=>prepareClassic(b.id,body(b.id).slice(0,500)))
}
assert.throws(()=>extractClassic(16,'restricted'))
const book=books.find(b=>b.id===55)!
const [one,two]=await Promise.all([startClassic(book),startClassic(book)])
assert.equal(one,two)
const doc=await getReading(one)
assert(doc && !doc.on_shelf && doc.content.includes('Dorothy'))
await saveReading({...doc,last_page:7})
assert.equal(await startClassic(book),one)
assert.equal((await getReading(one))?.last_page,7)
assert.equal(calls,1)
const flat=books.find(b=>b.id===201)!
const flatBody=body(201)
globalThis.fetch=async()=>new Response('offline',{status:503})
await assert.rejects(startClassic(flat),/无法读取/)
globalThis.fetch=async()=>new Response(flatBody.replace('Square','Sphere'))
await assert.rejects(startClassic(flat),/版本不符/)
globalThis.fetch=async()=>new Response(flatBody)
const savedFlat=await getReading(await startClassic(flat))
assert(savedFlat?.content.includes('Section 1.') && savedFlat.title.startsWith('平面国'))
const long=books.find(b=>b.id===135)!
globalThis.fetch=async()=>new Response(body(135))
const longDoc=await getReading(await startClassic(long))
assert(longDoc?.content.includes('M. MYRIEL'))
await saveReading({...longDoc,last_page:203})
globalThis.fetch=async()=>{throw Error('offline')}
assert.equal((await getReading(await startClassic(long)))?.last_page,203)
await assert.rejects(startClassic(books.find(b=>b.id===16)!),/offline/)
globalThis.fetch=async url=>{
  assert.equal(String(url),'/library/text/16')
  return new Response('eBook #16\n*** START OF THE PROJECT GUTENBERG EBOOK ***\nPeter Pan\n*** END OF THE PROJECT GUTENBERG EBOOK ***')
}
assert.equal((await getReading(await startClassic(books.find(b=>b.id===16)!)))?.content,'Peter Pan')
for(const id of [9244,14706,2927]){
  const path='data/book-audit/fixture'+id+'.json'
  if(!existsSync(path))continue
  const raw=JSON.parse(readFileSync(path,'utf8'))
  const bytes=new TextEncoder().encode(raw).buffer
  const text=await decodeClassic(id,bytes)
  assert(prepareClassic(id,text).content.length>3000)
  assert.throws(()=>extractClassic(id,raw.replace(new RegExp('#\\s*'+id),'#999999')))
  await assert.rejects(decodeClassic(id,new TextEncoder().encode(raw+' ').buffer),/版本不符/)
  console.log('PASS checked mirror fixture',id)
}
console.log('PASS shelf, concurrent open, resume, truncation')
const fixture='data/first100/remote-fixture.json'
if(existsSync(fixture)){
  const remote=books.find(b=>b.id===6027)!
  const raw=JSON.parse(readFileSync(fixture,'utf8'))
  globalThis.fetch=async url=>{
    assert(String(url).endsWith('/master/6027.txt'))
    return new Response(raw)
  }
  const remoteDoc=await getReading(await startClassic(remote))
  assert(remoteDoc && remoteDoc.content.length>10000)
  assert(!remoteDoc.content.includes('*** START OF'))
  console.log('PASS GITenberg fixture #6027',remoteDoc.word_count)
}
win.close()
