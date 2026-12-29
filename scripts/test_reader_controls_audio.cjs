const assert = require('node:assert/strict')
const pw = require('playwright-core')
async function main() {
  const { preview } = await import('vite')
  const server = await preview({preview:{host:'127.0.0.1',port:4196,open:false}})
  const url = server.resolvedUrls.local[0]
  try {
    for (const name of ['chromium','firefox','webkit']) {
      const chromium = name === 'chromium'
      const browser = await pw[name].launch({headless:true,executablePath:process.env['CLASSIC_'+name.toUpperCase()],
        args:chromium?['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']:[]})
      try {
        const page=await browser.newPage({hasTouch:true,viewport:{width:chromium?390:1280,height:844},serviceWorkers:'block'})
        const errors=[]
        page.on('pageerror',e=>errors.push(e.message))
        page.setDefaultTimeout(12000)
        await page.route('**/*',r=>(r.request().url().startsWith(url)||r.request().url().startsWith('blob:'))?r.continue():r.abort())
        await page.addInitScript(()=>{
          Object.defineProperty(window,'SpeechSynthesisUtterance',{value:undefined})
          window.played = []
          if (!window.AudioBufferSourceNode) {
            const play = HTMLMediaElement.prototype.play
            HTMLMediaElement.prototype.play = function(...args) {
              this.addEventListener('playing',()=>window.played.push([this.duration,this.src.startsWith('blob:')]),{once:true})
              return play.apply(this,args)
            }
            return
          }
          const start=AudioBufferSourceNode.prototype.start
          AudioBufferSourceNode.prototype.start=function(...args){
            if (this.buffer) window.played.push([this.buffer.duration,this.buffer.getChannelData(0).some(x=>Math.abs(x)>0.001)])
            return start.apply(this,args)
          }
        })
        await page.goto(url+'discover/classics/201')
        await page.locator('.profile-cover').click()
        const active=page.locator('.pf-track-page').nth(1)
        await active.locator('p').first().waitFor()
        await page.locator('[data-layout-ready="true"]').waitFor()
        for(let i=0;i<6;i++) await page.keyboard.press('ArrowRight')
        const settings=page.getByRole('button',{name:'设置',exact:true})
        await active.tap({position:{x:5,y:100}})
        await settings.click()
        await page.getByLabel('字体大小',{exact:true}).waitFor()
        const before=await active.innerText()
        if(chromium){
          const client=await page.context().newCDPSession(page)
          const send=(type,x)=>client.send('Input.dispatchTouchEvent',{type,touchPoints:x?[{x,y:118}]:[]})
          await send('touchStart',340)
          for(let x=320;x>=40;x-=20) await send('touchMove',x)
          await send('touchEnd')
        }else await page.keyboard.press('PageDown')
        await page.locator('.reader-controls').waitFor({state:'hidden'})
        assert.notEqual(await active.innerText(),before)
        const word=active.locator('p span.cursor-pointer').first()
        await word.click()
        const pop=page.getByTestId('word-popover')
        await pop.getByRole('button',{name:/^朗读 /}).first().click()
        await page.waitForFunction(()=>window.played.length>0 || document.querySelector('a[download="shushu-english.wav"]'))
        const audio=await page.evaluate(()=>window.played[0])
        if (audio) {
          assert(audio[0]>0 && audio[1])
          console.log(name,'page turn and local English audio',audio)
        } else {
          assert.equal(name,'webkit')
          const wav=await page.locator('a[download="shushu-english.wav"]').evaluate(async link=>{
            const bytes=new Uint8Array(await (await fetch(link.href)).arrayBuffer())
            return {header:String.fromCharCode(...bytes.slice(0,4)),size:bytes.length,signal:bytes.slice(44).some(x=>x>0)}
          })
          assert(wav.header==='RIFF' && wav.size>44 && wav.signal)
          console.log(name,'no playback support, valid WAV recovery',wav)
        }
        if(chromium){
          const record=pop.getByRole('button',{name:'录音跟读',exact:true})
          await record.click()
          const stop=pop.getByRole('button',{name:'停止录音并回听'})
          await stop.waitFor()
          await page.waitForTimeout(1200)
          await stop.click()
          await pop.getByRole('button',{name:'停止回听'}).waitFor()
          await pop.getByRole('button',{name:'再次回听'}).click()
          await pop.getByRole('button',{name:'停止回听'}).click()
          await record.waitFor()
          console.log('record, auto playback, replay and stop passed')
        }
        assert.deepEqual(errors,[])
      } catch(e){console.error(name,e.message.slice(0,650));process.exitCode=1}
      finally {await browser.close()}
    }
  }finally{server.httpServer.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})

