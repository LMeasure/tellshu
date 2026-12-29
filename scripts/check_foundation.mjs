// Local preview only. Synthetic voice input exercises the UI without using a physical microphone.
import { strict as assert } from 'node:assert'
import puppeteer from 'puppeteer-core'
import { preview } from 'vite'
const server = await preview({preview:{host:'127.0.0.1',port:0,open:false}})
const base = 'http://127.0.0.1:' + server.httpServer.address().port
let browser
try {
  browser = await puppeteer.launch({
    executablePath: process.env.BROWSER_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true, args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--disable-background-networking']
  })
  const page = await browser.newPage()
  page.setDefaultTimeout(7000)
  await page.setRequestInterception(true)
  page.on('request', r => {
    const url = r.url()
    if ((url.startsWith(base + '/') && !url.includes('/api/')) || /^(blob|data):/.test(url)) void r.continue()
    else void r.abort()
  })
  const errors = []
  page.on('pageerror', e=>errors.push(e.message))
  await page.evaluateOnNewDocument(()=>{
    window.spoken = []
    Object.defineProperty(window, 'speechSynthesis', {value:{
      getVoices:()=>[], cancel(){}, addEventListener(){},
      speak(u){ window.spoken.push(u.text); setTimeout(()=>u.onend?.(),10) }
    }})
    window.SpeechRecognition = class {
      start(){setTimeout(()=>this.onerror?.({error:'network'}),40)}
      abort(){}
    }
  })
  async function open(path,width){
    await page.setViewport({width,height:844})
    await page.goto(base+path, {waitUntil:'domcontentloaded'})
  }
  await open('/word/apple',390)
  await page.waitForSelector('[data-testid="example-zh"]')
  await page.click('[aria-label="朗读这个单词"]')
  await page.click('[aria-label="播放第 1 句英文"]')
  await page.waitForFunction(()=>window.spoken.length>=2)
  const spoken = await page.evaluate(()=>window.spoken)
  assert.equal(spoken[0],'apple')
  assert.match(spoken[1],/apple/i)
  const mic = '[aria-label="跟读第 1 句并评分"]'
  await page.click(mic)
  await page.waitForFunction(()=>document.body.innerText.includes('再点一次可录音回听'))
  await page.click(mic)
  await page.waitForSelector('[aria-label="停止录音并回听"]')
  await new Promise(r=>setTimeout(r,800))
  await page.click('[aria-label="停止录音并回听"]')
  await page.waitForFunction(()=>document.body.innerText.includes('回放你的录音'))
  console.log('word/example speech + recognition failure → MediaRecorder', spoken)
  await open('/word/algorithm',1280)
  await page.waitForFunction(()=>document.body.innerText.includes('算法'))
  await page.evaluate(()=>{
    const el = document.querySelector('section li')
    const range = document.createRange()
    range.selectNodeContents(el)
    window.getSelection().addRange(range)
  })
  await page.waitForSelector('[data-selection-practice] [data-practice]')
  await open('/search?q=algorithm',390)
  await page.waitForSelector('[aria-label="朗读 algorithm"]')
  await page.click('[aria-label="朗读 algorithm"]')
  await page.waitForFunction(()=>window.spoken.includes('algorithm'))
  assert.equal(new URL(page.url()).pathname,'/search')
  await page.click('[aria-label="跟读 algorithm"]')
  await page.waitForFunction(()=>document.body.innerText.includes('再点一次可录音回听'))
  assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth))
  console.log('desktop detail, selection and mobile exact search OK')
  assert.deepEqual(errors,[])
} catch(e) {
  if (browser) for (const p of await browser.pages()) console.log(p.url(), await p.evaluate(()=>document.body?.innerText.slice(0,450)))
  throw e
} finally {
  await browser?.close()
  server.httpServer.closeAllConnections()
  server.httpServer.close()
}
