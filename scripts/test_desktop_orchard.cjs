const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
async function run(){
 const {preview}=await import('vite')
 const server=await preview({preview:{host:'127.0.0.1',port:4253,open:false}})
 const url=server.resolvedUrls.local[0]
 const browser=await chromium.launch({executablePath:process.env.CLASSIC_CHROMIUM||undefined})
 try{
  for(const hasTouch of [false,true]){
   const page=await browser.newPage({hasTouch,serviceWorkers:'block'})
   page.setDefaultTimeout(8000)
   await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort())
   await page.goto(url)
   for(const width of [1440,1024,900,768,600,390,1280]){
    await page.setViewportSize({width,height:800})
    const desktop=width>=1024 || (!hasTouch && width>=600)
    await page.locator(desktop?'.desk-shell .orchard':'.app-frame .shelf-home').waitFor()
    await page.locator('.home-book-actions').waitFor()
    assert.equal(await page.locator('.tree-shelf').count(),0)
    assert.equal(await page.locator('.desk-top').count(),Number(desktop))
    assert.equal(await page.locator('main').evaluate(m=>m.scrollWidth-m.clientWidth),0)
    assert.equal(await page.locator('.app-frame').count(),Number(!desktop))
    if(desktop){
     assert.equal(await page.locator('.orchard').evaluate(el=>getComputedStyle(el).backgroundImage.includes('orchard')),true)
     assert.equal(await page.locator('[data-rail]').getAttribute('data-rail'),width>1100?'open':'closed')
    }
   }
   await page.getByRole('button',{name:'折叠侧边栏'}).click()
   await page.getByRole('button',{name:'展开侧边栏'}).click()
   await page.locator('.home-book-actions button').first().click()
   await page.locator('.bookstore').waitFor()
   await page.close()
   console.log('PASS',hasTouch?'touch':'mouse','desktop and phone layouts, resize, sidebar, bookstore')
  }
 }finally{await browser.close();server.httpServer.close()}
}
run().catch(e=>{console.error(e);process.exit(1)})
