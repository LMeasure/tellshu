// node scripts/test_classic_pwa.cjs <production build>
// Exercise a real controlling service worker. Stop only the temporary server created by this test.
const {chromium}=require('playwright-core')
const fs=require('node:fs')
const assert=require('node:assert/strict')
const path=require('node:path')
const outDir=path.resolve(process.argv[2]||'dist')
const counts=require('./classics/illustrations.json')

async function run(){
  const {preview}=await import('vite')
  const server=await preview({build:{outDir},preview:{host:'127.0.0.1',port:4199,open:false,strictPort:false}})
  const url=server.resolvedUrls.local[0]
  let browser
  try {
    browser=await chromium.launch({executablePath:process.env.CLASSIC_CHROMIUM,headless:true})
    const ctx=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true})
    ctx.setDefaultTimeout(15000)
    await ctx.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort())
    const page=await ctx.newPage()
    const errors=[]
    ctx.on('page',tab=>tab.on('pageerror',e=>errors.push(e.message)))
    await page.goto(url+'discover?tab=classics')
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller)
    await page.reload()
    await page.locator('.tree-cover img').first().evaluate(img=>img.decode())
    async function openOriginal(id){
      await page.goto(url+'discover/classics/'+id)
      const link=page.locator('.book-links a').first()
      const expected=counts[id]?'classics/original/'+id+'.html':'classics/source.html?id='+id
      assert.equal(await link.getAttribute('href'),'/'+expected)
      const [tab]=await Promise.all([ctx.waitForEvent('page'),link.tap()])
      try {
        await tab.waitForLoadState('domcontentloaded')
        assert.equal(tab.url(),url+expected)
        assert.equal(await tab.locator('#root').count(),0,'book was replaced by the app')
        if(counts[id]){
          const result=await tab.evaluate(async()=>{
            await Promise.all(Array.from(document.images,i=>i.decode()))
            return [document.images.length,document.documentElement.scrollWidth-innerWidth]
          })
          assert.equal(result[0],counts[id].images.length)
          assert(result[1]<=1)
        }else{
          await tab.locator('button:enabled').waitFor()
          const source=fs.readFileSync(path.join(outDir,'classics',id+'.txt'),'utf8').replace(/\r\n/g,'\n')
          assert.equal((await tab.locator('pre').textContent())===source,true,'source text mismatch')
        }
        assert.equal(tab.url(),url+expected)
      }finally{await tab.close()}
    }
    const ids=[201,135,45,113]
    for(const id of ids)await openOriginal(id)
    await page.waitForFunction(async()=>!!await caches.match('/classics/113.txt') && !!await caches.match('/classics/covers/45.jpg'))
    await ctx.setOffline(true)
    await new Promise(resolve=>server.httpServer.close(resolve))
    for(const id of ids)await openOriginal(id)
    await page.goto(url+'discover?tab=classics')
    await page.locator('#cover-45 img').evaluate(img=>img.decode())
    await page.locator('#cover-45').tap()
    await page.locator('.reader-identity').waitFor()
    assert.deepEqual(errors,[])
    console.log('PASS active PWA, 2 illustrated originals, 2 text sources, offline reopen with server stopped, cover and reading')
  }finally{
    if(browser)await browser.close()
    if(server.httpServer.listening)server.httpServer.close()
  }
}
run().catch(e=>{console.error(e.stack.slice(0,1200));process.exitCode=1})
