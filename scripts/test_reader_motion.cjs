const {chromium} = require('playwright-core')
const assert = require('node:assert/strict')
const path = require('node:path')

async function run() {
  const {preview} = await import('vite')
  const server = await preview({build:{outDir:path.resolve(process.argv[2] || 'dist')},preview:{host:'127.0.0.1',port:4198,open:false}})
  const url = server.resolvedUrls.local[0]
  const browser = await chromium.launch({executablePath:process.env.CLASSIC_CHROMIUM,headless:true})
  try {
    for (const [width,height] of [[390,844],[1366,768]]) {
      const page = await browser.newPage({viewport:{width,height},hasTouch:true,serviceWorkers:'block'})
      const errors = []
      page.on('pageerror',e=>errors.push(e.message))
      await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort())
      await page.goto(url+'discover/classics/201')
      await page.locator('.profile-cover').click()
      await page.waitForSelector('.pf-track-page:nth-child(2) p')
      await page.locator('[data-layout-ready="true"]').waitFor()
      for (let i=0;i<8;i++) await page.keyboard.press('ArrowRight')
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setCPUThrottlingRate',{rate:Number(process.env.READER_CPU || 1)})
      const result = await page.evaluate(async()=>{
        const raf = () => new Promise(resolve=>requestAnimationFrame(resolve))
        const stage = document.querySelector('[data-testid="page-flip-slide"]')
        const track = stage.querySelector('.pf-track')
        const width = stage.clientWidth
        function send(type,x) {
          const touch = new Touch({identifier:1,target:stage,clientX:x,clientY:180})
          stage.dispatchEvent(new TouchEvent(type,{bubbles:true,cancelable:true,
            touches:type==='touchend'||type==='touchcancel'?[]:[touch],changedTouches:[touch]}))
        }
        const samples = [], frames = [], positions = []
        const current = () => track.children[1].textContent.slice(0,70)
        positions.push(current())
        for (let n=0;n<5;n++) {
          await raf()
          send('touchstart',width*.85)
          let prev=performance.now()
          for(let k=1;k<=15;k++){
            const start=performance.now()
            for(let j=1;j<=4;j++)send('touchmove',width*(.85-((k-1)*4+j)/100))
            await Promise.resolve()
            samples.push(performance.now()-start)
            await raf()
            const now=performance.now()
            frames.push(now-prev)
            prev=now
          }
          send('touchend',width*.25)
          await new Promise(r=>setTimeout(r,480))
          positions.push(current())
        }
        const p95=xs=>+xs.sort((a,b)=>a-b)[Math.floor(xs.length*.95)].toFixed(2)
        const before=current()
        send('touchstart',width*.85)
        send('touchmove',width*.3)
        await raf()
        send('touchcancel',width*.3)
        await new Promise(r=>setTimeout(r,480))
        return {pages:new Set(positions).size,cancelled:before===current(),dispatchP95:p95(samples),frameP95:p95(frames),over33:frames.filter(x=>x>33.34).length}
      })
      console.log({width,...result,errors})
      assert.equal(result.pages,6)
      if (!process.env.READER_BASELINE) assert(result.cancelled)
      if (process.env.READER_SCROLL) {
        await page.reload()
        await page.waitForSelector('.pf-track-page:nth-child(2) p')
        await page.locator('[data-layout-ready="true"]').waitFor()
        await page.locator('.pf-track-page').nth(1).tap({position:{x:5,y:138}})
        await page.getByRole('button',{name:'设置',exact:true}).click()
        await page.locator('button[title^="翻页"]').click()
        await page.getByText('上下滚动',{exact:true}).last().click()
        await page.getByTestId('page-flip-scroll').waitFor()
        await page.getByRole('button',{name:'设置',exact:true}).click()
        const metrics = await page.locator('.page-flip-layer.reader-scroll').evaluate(async el=>{
          const samples=[]
          const raf=()=>new Promise(resolve=>requestAnimationFrame(resolve))
          await raf()
          const first=el.querySelector('p')
          let prev=performance.now()
          for(let i=0;i<40;i++){
            el.scrollTop+=el.clientHeight*.8
            await raf()
            const now=performance.now()
            samples.push(now-prev)
            prev=now
          }
          return {sameNode:first===el.querySelector('p'),scrollP95:Math.round(samples.sort((a,b)=>a-b)[38]),over33:samples.filter(v=>v>33.34).length}
        })
        console.log('scroll',width,metrics)
        assert(metrics.sameNode)
      } else if (!process.env.READER_BASELINE) {
        const track = page.locator('.pf-track-page').nth(1)
        await track.tap({position:{x:5,y:138}})
        await page.locator('.reader-controls').waitFor({timeout:2500})
        for (let n=0;n<4;n++) {
          for (const name of ['设置','目录']) {
            const button = page.getByRole('button',{name,exact:true})
            await button.tap({timeout:2500})
            assert.equal(await button.getAttribute('aria-pressed'),'true')
          }
        }
      }
      assert.deepEqual(errors,[])
      await page.close()
    }
  } finally {
    await browser.close()
    server.httpServer.close()
  }
}
run().catch(e=>{console.error(e);process.exitCode=1})

