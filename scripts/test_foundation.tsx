import { JSDOM } from 'jsdom'
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import 'fake-indexeddb/auto'
import React from 'react'

const { window: win } = new JSDOM('<div id="root"></div>', {url:'http://localhost/'})
const spoken: string[] = []
let recorded = 0, released = 0, replays = 0
const fake = {
  SpeechSynthesisUtterance: class { constructor(public text: string) {} },
  speechSynthesis: { getVoices:()=>[], cancel(){}, speak(u:any){ spoken.push(u.text); u.onend?.() } },
  SpeechRecognition: class {
    onerror?: (e: any) => void
    start(){ this.onerror?.({error:'network'}) }
    abort(){}
  },
  MediaRecorder: class {
    ondataavailable?: (e: any) => void
    onstop?: () => void
    start(){recorded++}
    stop(){ this.ondataavailable?.({data:new Blob(['sound'])}); this.onstop?.() }
  },
  Audio: class { async play(){replays++} pause(){} },
  isSecureContext: true,
  ResizeObserver: class {observe(){} unobserve(){} disconnect(){}},
  requestAnimationFrame: (fn:any)=>setTimeout(fn,10), cancelAnimationFrame: clearTimeout
}
Object.assign(win, fake)
Object.assign(win.navigator, {mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){released++}}]})}})
for (const [key,value] of Object.entries({...fake,window:win,document:win.document,navigator:win.navigator,
  location:win.location,HTMLElement:win.HTMLElement,Element:win.Element,localStorage:win.localStorage,
  sessionStorage:win.sessionStorage,CustomEvent:win.CustomEvent,React})) {
  Object.defineProperty(globalThis,key,{value,configurable:true})
}
const rootPath = new URL('../data/linguabase/v1/',import.meta.url)
globalThis.fetch = async (input) => {
  const path = new URL(String(input), win.location.href).pathname
  if (!path.startsWith('/data/linguabase/v1/')) return new Response(null,{status:404})
  try { return new Response(await readFile(new URL(path.slice('/data/linguabase/v1/'.length),rootPath)),{headers:{'Content-Type':'application/json'}}) }
  catch { return new Response(null,{status:404}) }
}
const {loadWordDetail,lookupWordVariants,repository} = await import('../src/data/repository')
const {lemmaCandidates} = await import('../src/lib/wordSense')
const { createRoot } = await import('react-dom/client')
const { MemoryRouter, Routes, Route } = await import('react-router-dom')
const { PracticeTools,SelectionPractice } = await import('../src/components/word/PracticeTools')
const { WordCardExampleList } = await import('../src/components/learning/WordCardExampleList')
const { WordPopover } = await import('../src/components/word/WordPopover')
for (const word of ['APPLE','algorithm','climbing','swimming','books','you',"don't",'playing','walked','missed','running','photosynthesis']){
  const row = await loadWordDetail(word)
  assert.equal(row?.word.toLowerCase(),word.toLowerCase(),word)
  assert(row?.examples?.length && row.ipa && row.definition_zh,word)
}
assert.equal((await loadWordDetail('walked'))?.ipa_source,'规则推导')
assert.match((await loadWordDetail('missed'))?.definition_zh ?? '', /错过/)
assert.equal((await loadWordDetail('read'))?.ipa_us?.length,2)
assert.equal((await loadWordDetail('bank'))?.ipa_uk?.[0],'bˈæŋk')
assert.equal(await loadWordDetail('xyzzyqqqxxx'),null)
assert.equal((await lookupWordVariants(lemmaCandidates('apples')))?.word,'apple')
assert.equal((await repository.searchRanked('学习')) instanceof Array,true)
assert.equal((await repository.searchRanked('algorithm'))[0]?.word,'algorithm')
assert.equal((await repository.searchAllWords('swimming'))[0]?.word,'swimming')
const apple = (await loadWordDetail('apple'))!
const sentence = apple.examples![0]
const root = createRoot(document.querySelector('#root')!)
const wait = (t=50)=>new Promise(resolve=>setTimeout(resolve,t))
const click = async (label:string)=>{
 const button = [...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===label)
 assert(button,label + ' ' +document.body.innerText)
 button.click()
 await wait()
}
root.render(<MemoryRouter><SelectionPractice/><div id="plain">We are ready.</div><PracticeTools text="apple"/>
  <WordCardExampleList examples={[sentence]}/>
  <WordPopover raw="apples" matched="apple" data={apple} loading={false} rect={new win.DOMRect(8,10,80,20)}
    onClose={()=>{}} onDetail={()=>{}}/></MemoryRouter>)
await wait(160)
await click('朗读 apple')
await click('朗读 ' + sentence.en)
await click('朗读 apples')
const range = win.document.createRange()
range.selectNodeContents(document.querySelector('#plain')!)
win.getSelection()!.addRange(range)
win.document.dispatchEvent(new win.Event('selectionchange'))
await wait()
await click('朗读 We are ready.')
assert.deepEqual(spoken,['apple',sentence.en,'apples','We are ready.'])
await click('跟读 ' + sentence.en)
assert.match(document.body.textContent!,/再点一次可录音回听/)
await click('跟读 ' + sentence.en)
assert.equal(recorded,1)
await click('录音中，点方块结束')
assert.equal(replays,1)
assert.equal(released,1)
const {WordDetail} = await import('../src/pages/WordDetail')
const {Search} = await import('../src/pages/Search')
async function eventually(check:()=>boolean) {
  for (let i=0;i<50;i++) {
    if (check()) return
    await wait()
  }
  throw new Error(document.body.textContent?.slice(0,400))
}
root.render(<MemoryRouter key="detail" initialEntries={['/word/algorithm']}><Routes>
  <Route path="/word/:word" element={<WordDetail/>}/>
</Routes></MemoryRouter>)
await eventually(()=>document.body.textContent?.includes('算法') ?? false)
assert.match(document.body.textContent ?? '', /美音/)
await click('朗读这个单词')
await click('播放第 1 句英文')
assert.equal(spoken.at(-2),'algorithm')
assert.match(spoken.at(-1)!,/algorithm/i)
root.render(<MemoryRouter key="search" initialEntries={['/search?q=swimming']}><Routes>
  <Route path="/search" element={<Search/>}/>
</Routes></MemoryRouter>)
await eventually(()=>!!document.querySelector('[aria-label="朗读 swimming"]'))
await click('朗读 swimming')
assert.equal(spoken.at(-1),'swimming')
root.unmount()
console.log('PASS local lookup, speech, selection, mic recovery, recording, replay and cleanup')
win.close()
