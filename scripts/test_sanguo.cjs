const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs')
async function run(){
 const raw=fs.readFileSync('public/classics/23950.txt','utf8').replace(/\r/g,'')
 const parts=Array.from({length:12},(_,i)=>JSON.parse(fs.readFileSync('dist/classics/sg/part-'+i+'.json','utf8')))
 assert.equal(parts.join(''),raw)
 for(let i=1;i<=120;i++){
   const file=fs.readFileSync('dist/classics/sg/'+i+'.html','utf8')
   assert(file.includes('<p>')&&file.includes('<h1>第'))
   if(i<120)assert(file.includes('href="'+(i+1)+'.html"'))
 }
 const {preview}=await import('vite')
 const srv=await preview({preview:{host:'127.0.0.1',port:4218,open:false}})
 const url=srv.resolvedUrls.local[0]
 const b=await chromium.launch({executablePath:process.env.CLASSIC_CHROMIUM||undefined})
 try{
  for(const mode of ['corrupt','blocked','missing','noJS']){
   const p=await b.newPage({viewport:{width:375,height:667},javaScriptEnabled:mode!=='noJS',serviceWorkers:'block'})
   p.setDefaultTimeout(30000)
   await p.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort())
   if(mode==='noJS') await p.goto(url+'classics/sg/1.html')
   else if(mode==='missing') await p.goto(url+'reader/classic-gutenberg-23950')
   else {
    await p.route('**/classics/23950.txt',r=>mode==='blocked'?r.abort():r.fulfill({body:'<html>old version</html>',status:200}))
    if(mode==='blocked')await p.route('**/sg/*.json',r=>r.abort())
    await p.goto(url+'discover/classics/23950')
    await p.getByRole('button',{name:'在述树阅读',exact:true}).click()
   }
   if(mode==='corrupt') {
    await p.locator('[data-layout-ready=true]').waitFor()
    assert(p.url().includes('/reader/'))
   }else{
    await p.locator('main h1').filter({hasText:'第一回'}).waitFor()
    await p.locator('a[rel=next]').click()
    assert((await p.locator('h1').innerText()).includes('第二回'))
    await p.locator('nav a').filter({hasText:'目录'}).first().click()
    assert.equal(await p.locator('main>a').count(),120)
    await p.locator('main>a').last().click()
    assert((await p.locator('h1').innerText()).includes('歸一統'))
   }
   await p.close()
   console.log('PASS',mode)
  }
 }finally{await b.close();srv.httpServer.close()}
}
run().catch(e=>{console.error(e);process.exit(1)})
