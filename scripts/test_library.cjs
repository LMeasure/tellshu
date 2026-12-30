const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs')
async function run(){
 const {preview}=await import('vite')
 const srv=await preview({preview:{host:'127.0.0.1',port:4213,open:false}})
 const url=srv.resolvedUrls.local[0]
 const browser=await chromium.launch({executablePath:process.env.CLASSIC_CHROMIUM||undefined})
 try{
 const page=await browser.newPage({serviceWorkers:'block'})
 page.on('pageerror',e=>console.error(e.message))
 page.setDefaultTimeout(10000)
 await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort())
 await page.route('**/library/text/*',r=>{
   const id=r.request().url().split('/').at(-1)
   const src=id==='23839'?process.env.ZH_TEXT:process.env.EN_TEXT
   const title=id==='23839'?'論語':'The Magna Carta'
   const sample='eBook #'+id+'\n*** START OF THE PROJECT GUTENBERG EBOOK '+title+' ***\n'+(title+'。\n\n').repeat(40)+'\n*** END OF THE PROJECT GUTENBERG EBOOK '+title+' ***'
   return r.fulfill({contentType:'text/plain',body:src?fs.readFileSync(src):sample})
 })
 for(const path of ['', 'discover','discover?find=all']){
   await page.goto(url+path)
   await page.locator(path?'.tree-books':'.home-book-actions').waitFor()
   for(const [width,height] of [[320,568],[375,667],[390,844],[768,1024],[1024,768],[1440,900]]){
     await page.setViewportSize({width,height})
     await page.waitForTimeout(140)
     const bounds=await page.evaluate(()=>{
       const main=document.querySelector('main')
       const tree=document.querySelector('.tree-books,.home-book-actions').getBoundingClientRect()
       return [document.documentElement.scrollHeight-innerHeight,main.scrollHeight-main.clientHeight,main.scrollWidth-main.clientWidth,tree.width,tree.bottom,document.querySelector('.safe-bottom')?.getBoundingClientRect().top]
     })
     assert.deepEqual(bounds.slice(0,3),[0,0,0],path+width)
     assert(bounds[4]<=(bounds[5]??height)+1)
     console.log('PASS',path||'home',width)
   }
 }
 await page.goto(url+'discover')
 assert.equal(await page.locator('.classic-tabs button').first().innerText(),'书城')
 await page.getByRole('button',{name:'中文',exact:true}).click()
 assert.equal(await page.locator('.book-results>span').innerText(),'404 本')
 await page.locator('#cover-23839').click()
 await page.locator('[data-layout-ready=true]').waitFor()
 await page.goto(url)
 await page.locator('.home-book-actions').waitFor()
 assert.equal(await page.locator('.tree-shelf').count(),0)
 await page.goto(url+'discover/classics/23839')
 await page.getByRole('button',{name:'加入书架'}).click()
 await page.getByRole('button',{name:'移出书架'}).waitFor()
 await page.goto(url)
 await page.locator('.home-books .tree-open').waitFor()
 assert.equal(await page.locator('.home-books .tree-open').count(),1)
 await page.goto(url+'discover?lang=en&q=10000')
 await page.locator('#cover-10000').click()
 await page.locator('[data-layout-ready=true]').waitFor()
 await page.goto(url+'discover?q='+encodeURIComponent('三国演义'))
 const response=page.waitForResponse(r=>r.url().endsWith('/classics/23950.txt'))
 await page.locator('#cover-23950').click()
 assert.equal((await response).status(),200)
 await page.locator('[data-layout-ready=true]').waitFor({timeout:60000})
 assert(page.url().endsWith('/reader/classic-gutenberg-23950'))
 assert((await page.locator('body').innerText()).includes('第一回'))
 console.log('PASS multilingual reading and explicit shelf')
 }finally{await browser.close();srv.httpServer.close()}
}
run().catch(e=>{console.error(e);process.exit(1)})
