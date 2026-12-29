import assert from 'node:assert/strict'
import { paginateSteps,pageForPosition } from '../src/lib/fitPaging'
import { webSpeechService } from '../src/services/speech/web'

async function check() {
  const book = ['Hello world. '.repeat(12000)]
  for (const [width,height,font] of [[360,740,17],[390,844,20],[1366,768,17],[844,390,22]]) {
    const top = height < 540 ? 12 : width >= 700 ? 32 : 16
    const budget = height - 56 - 2*top - 1
    const columns = Math.floor(Math.min(width-48,36*font)/(font*.55))
    const steps = paginateSteps(book,(_,s,e)=>Math.ceil((e-s)/columns)*font*2,budget)
    let result = steps.next()
    assert.ok(!result.done)
    while (!result.done) result = steps.next()
    const pages = result.value
    assert.ok(pages.every(p => p.usedHeight! <= budget))
    assert.equal(pages.flatMap(p=>p.frags.map(f=>book[f.para].slice(f.start,f.end))).join(''),book[0])
    assert.ok(pageForPosition(pages,{para:0,start:60000},0)>0)
    console.log(width,height,pages.length)
  }
  class Utterance {voice = null}
  let calls=0, errors=0, starts=0
  const synth = {
    getVoices:()=>[{lang:'en-US',name:'English',localService:true}],
    speak(u:any) {
      calls++
      if (calls===1) u.onerror({error:'voice-unavailable'})
      else if (calls===2) { assert.ok(!u.voice); u.onstart(); u.onend() }
      else u.onerror({error:'not-allowed'})
    }
  }
  Object.assign(globalThis,{SpeechSynthesisUtterance:Utterance,window:{
    SpeechSynthesisUtterance:Utterance,speechSynthesis:synth,navigator:{onLine:true}
  }})
  const opts={lang:'en-US',onSpeechError:()=>errors++,onSpeechStart:()=>starts++}
  await webSpeechService.speakAsync('hello',opts)
  assert.deepEqual([calls,errors,starts],[2,0,1])
  await webSpeechService.speakAsync('hello',opts)
  assert.deepEqual([calls,errors,starts],[3,1,1])
  console.log('Speech retry and error reporting passed')
}
check().catch(e=>{console.error(e);process.exitCode=1})

