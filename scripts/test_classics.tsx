import 'fake-indexeddb/auto'
import {JSDOM} from 'jsdom'
import React from 'react'
import {strict as assert} from 'node:assert'
import books from '../src/data/classics.json'
import {readFileSync} from 'node:fs'
const win=new JSDOM('<main></main>',{url:'http://localhost/'}).window
for(const [k,v] of Object.entries({window:win,document:win.document,navigator:win.navigator,localStorage:win.localStorage,React}))
 Object.defineProperty(globalThis,k,{value:v,configurable:true})
const {createRoot}=await import('react-dom/client')
const {flushSync}=await import('react-dom')
const {MemoryRouter,Routes,Route}=await import('react-router-dom')
const {ClassicShelf}=await import('../src/components/discover/ClassicShelf')
const {guideFor}=await import('../src/domain/classicReading')
const {default:ClassicDetails}=await import('../src/components/discover/ClassicGuide')
const root=createRoot(document.querySelector('main')!)
flushSync(()=>root.render(<MemoryRouter initialEntries={['/discover?tab=classics']}><Routes>
 <Route path="/discover" element={<ClassicShelf/>}/>
 <Route path="/discover/classics/:id" element={<ClassicDetails/>}/>
</Routes></MemoryRouter>))
assert.equal(document.querySelectorAll('article').length,12)
assert.equal(document.querySelectorAll('.shelf-options').length,0)
flushSync(()=>document.querySelector<HTMLInputElement>('.shelf-search input')!.focus())
assert.equal(document.querySelectorAll('article').length,12)
assert.equal(document.querySelector('.book-results span')!.textContent,'1000 本')
const click=(label:string)=>flushSync(()=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent?.includes(label))!.click())
const choose=(name:string,value:string)=>flushSync(()=>{
 const select=document.querySelector<HTMLSelectElement>('select[aria-label="'+name+'"]')!
 select.value=value
 select.dispatchEvent(new win.Event('change',{bubbles:true}))
})
const selectTopic=(v:string)=>choose('书籍主题',v)
const selectSource=(v:string)=>choose('原文来源',v)
selectSource('local')
const local=books.filter(b=>guideFor(b.id)?.local)
assert.equal(document.querySelectorAll('article').length,12)
click('下一页')
assert.equal(document.querySelectorAll('article').length,12)
click('下一页')
assert.equal(document.querySelectorAll('article').length,local.length-24)
assert.equal(document.querySelectorAll('.tree-cover img').length,local.length-24)
selectSource('link')
assert.equal(document.querySelectorAll('article[data-source="link"] .tree-open').length,4)
selectSource('remote')
assert.equal(document.querySelectorAll('article[data-source="remote"] button.tree-open').length,12)
selectSource('')
for(const topic of new Set(books.map(b=>b.category))){
 selectTopic(topic)
 assert.equal(document.querySelectorAll('article img').length,12)
 assert.equal(document.querySelectorAll('article details,dialog').length,0)
 assert(document.querySelector('[aria-label="阅读难度"]'))
}
const setQuery=(s:string)=>flushSync(()=>{
  const search=document.querySelector('input')!
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value')!.set!.call(search,s)
  search.dispatchEvent(new win.Event('input',{bubbles:true}))
})
selectTopic('')
setQuery('维克多·雨果')
assert.match(document.body.textContent!,/悲惨世界/)
setQuery('不存在的书籍')
assert.equal(document.querySelectorAll('article').length,0)
setQuery('平面国')
const viewDetails=()=>flushSync(()=>document.querySelector<HTMLButtonElement>('.tree-open')!.dispatchEvent(
  new win.KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true,cancelable:true})))
assert.equal(document.querySelector('article img')!.getAttribute('src'),'/classics/covers/201.jpg')
assert.equal(document.querySelector('.book-read'),null)
viewDetails()
assert.equal(document.querySelector('a[href="/word/straight"]')!.textContent,'Straight')
assert.match(document.body.textContent!,/原著选句/)
click('返回书城')
assert.equal(document.querySelector<HTMLInputElement>('input')!.value,'平面国')
setQuery('')
selectTopic('幻想与悬疑')
assert.match(document.body.textContent!,/福尔摩斯/)
viewDetails()
click('想读')
click('返回书城')
click('想读')
assert.equal(document.querySelectorAll('article').length,1)
assert.equal(document.querySelector('article')!.getAttribute('data-book'),'1661')
viewDetails()
assert(document.querySelector('a[href="https://www.gutenberg.org/ebooks/1661"]'))
root.unmount()
const html=readFileSync('data/述树经典读物1000本分级导读.html','utf8')
const d=new JSDOM(html,{runScripts:'dangerously'}).window.document
const input=d.querySelector('input')!
input.value='平面国'
input.dispatchEvent(new d.defaultView!.Event('input'))
assert.equal(d.querySelectorAll('article:not([hidden])').length,1)
assert.equal(d.querySelector('article:not([hidden]) a')!.getAttribute('href'),'https://www.gutenberg.org/ebooks/201')
assert.equal(new Set(books.map(b=>b.id)).size,1000)
assert.equal(d.querySelectorAll('article a').length,1000)
const reset=()=>d.querySelector<HTMLButtonElement>('#reset')!.click()
reset()
d.querySelector<HTMLButtonElement>('#sample')!.click()
assert.equal(d.querySelectorAll('article:not([hidden])').length,local.length)
assert.equal((d.defaultView as any).csvText().split('\r\n').length,local.length+1)
reset()
for(const batch of new Set(books.map(b=>b.batch))){
 const sel=d.querySelector<HTMLSelectElement>('#group')!
 sel.value=String(batch)
 sel.dispatchEvent(new d.defaultView!.Event('change'))
 const visible=[...d.querySelectorAll<HTMLElement>('article:not([hidden])')]
 assert.deepEqual(visible.map(a=>a.dataset.id),books.filter(b=>b.batch===batch).map(b=>String(b.id)))
}
for(const b of books){
 const card=d.querySelector('article[data-id="'+b.id+'"]')!
 assert.equal(card.querySelector('a')!.textContent,b.zh)
 assert.equal(card.querySelector('p')!.textContent,guideFor(b.id)?.guide)
}
d.defaultView!.close()
win.close()
console.log('PASS 1000 links, topic, wishlist, Chinese search, Flatland #201')
