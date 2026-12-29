// Run against a production build. All browser state is isolated in a temporary context.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const path=require('node:path')
const fs=require('node:fs')
const outDir=path.resolve(process.argv[2]||'dist')
assert(fs.existsSync(path.join(outDir,'index.html')))
async function run(){
 const {preview}=await import('vite')
 const server=await preview({build:{outDir},preview:{host:'127.0.0.1',port:4193,open:false,strictPort:false}})
 const url=server.resolvedUrls.local[0]
 const browser=await chromium.launch({executablePath:process.env.CLASSIC_CHROMIUM||undefined,headless:true})
 const page=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:'block'})
 const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 page.setDefaultTimeout(12000)
 const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))
 const shot=name=>page.screenshot({path:'data/book-audit/'+name+'.png'})
 const active=page.locator('.pf-track-page:nth-child(2) article, .page-flip-layer article').last()
 async function check(label){
  await settle()
  await page.locator('[data-layout-ready="true"]').waitFor()
  await settle()
  const s=await active.evaluate(el=>{
   const top=el.getBoundingClientRect().top
   const first=el.firstElementChild,last=el.lastElementChild
   const p=first.getBoundingClientRect()
   const style=getComputedStyle(el)
   const probe={width:el.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)}
   const bottom=last.getBoundingClientRect().bottom
   return {width:first.offsetWidth,mid:(p.left+p.right)/2,probe:probe.width,top:p.top-top,
    first:[first.dataset.para,first.dataset.paraStart],bottom,room:el.closest('.page-flip-stage').getBoundingClientRect().bottom-bottom,
    overflow:document.documentElement.scrollWidth-innerWidth,
    scroll:el.classList.contains('reader-scroll'),text:el.textContent.length}
  })
  assert(s.text>0,label)
  assert.equal(s.overflow,0,label)
  assert(Math.abs(s.mid-page.viewportSize().width/2)<1,label+' centered')
  assert(Math.abs(s.width-s.probe)<1,label+' measure')
  if(!s.scroll)assert(s.room>=55,label+' bottom '+s.room)
  return s
 }
 try{
  await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort())
  await page.goto(url+'discover?tab=classics')
  await page.locator('.tree-cover img').first().waitFor()
  for(const file of ['classics/201.txt','classics/covers/201.jpg','classics/covers/45.jpg','classics/original/201.html']){
   const res=await fetch(url+file)
   assert.equal(res.status,200)
   assert((await res.arrayBuffer()).byteLength>500)
  }
  await page.goto(url+'discover/classics/201')
  await page.locator('.classic-details h1').waitFor()
  for(const width of [1024,1366,1920,1440]){
   await page.setViewportSize({width,height:900})
   await settle()
   const box=await page.locator('.classic-details section').first().boundingBox()
   assert(box.width<=646 && Math.abs(box.x+box.width/2-width/2)<(width<1200?100:2),'details '+width+' '+JSON.stringify(box))
  }
  await page.locator('.classic-details .profile-cover').click()
  await page.locator('[data-layout-ready="true"]').waitFor()
  await active.waitFor()
  const start=await check('default')
  assert.equal(start.width,612)
  assert(start.top>=32 && Math.abs(start.top-(start.room-56))<2,JSON.stringify(start))
  const plate=page.locator('.pf-track-page:nth-child(2) pre[data-para="2"]')
  assert(await plate.count()===1)
  assert(await plate.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await shot('first-page')
  for(let i=0;i<26;i++)await page.keyboard.press('ArrowRight')
  const at=await check('27th page')
  assert.notDeepEqual(at.first,start.first)
  await shot('reading1440')
  assert.match(await page.locator('.reader-book-chapter').innerText(),/Section/)
  await page.locator('.reader-identity').click()
  await page.getByText('返回正文',{exact:true}).waitFor()
  await shot('detail-from-reader')
  await page.goBack()
  await page.getByRole('dialog').waitFor({state:'hidden'})
  await page.waitForTimeout(600)
  await page.reload()
  await active.waitFor()
  assert.deepEqual((await check('reopen')).first,at.first,'resume')
  for(const width of [1920,1366,1024,768,390,320,1440]){
   await page.setViewportSize({width,height:width<500?780:900})
   const m=await check(width)
   if(width===390)await shot('reading390')
   assert.equal(m.width,Math.min(width-48,612))
   console.log('viewport',width,'content',m.width,'bottom space',Math.round(m.room))
  }
  assert.deepEqual((await check('after resizing')).first,at.first,'same page after round trip')
  const setting=page.getByRole('button',{name:'设置',exact:true})
  await page.locator('.reader-identity').click()
  await page.getByRole('dialog').waitFor()
  await page.getByText('返回正文',{exact:true}).click()
  assert.deepEqual((await check('return from details')).first,at.first)
  const bounds=await page.locator('.reader-paper').boundingBox()
  await page.mouse.click(bounds.x+15,bounds.y+165)
  const toc=page.getByRole('button',{name:'目录',exact:true})
  await toc.click()
  await page.getByText('给本页加书签',{exact:false}).click()
  await page.getByText('移除本页书签').waitFor()
  await setting.click()
  const margin=page.getByLabel('边距',{exact:true})
  await margin.press('End')
  assert.equal((await check('wide margins')).width,527)
  await toc.click()
  await page.getByText('移除本页书签').waitFor()
  await page.getByRole('button',{name:'删除书签'}).click()
  await page.getByText('给本页加书签',{exact:false}).waitFor()
  await setting.click()
  await margin.press('Home')
  assert.equal((await check('narrow margins')).width,697)
  await margin.press('ArrowRight')
  const font=page.getByLabel('字体大小',{exact:true})
  await font.press('End')
  assert.equal((await check('large font')).width,800)
  await font.press('Home')
  for(let i=0;i<3;i++)await font.press('ArrowRight')
  for(const [name,mode] of [['覆盖','cover'],['仿书本','book'],['上下滚动','scroll'],['平滑','slide']]){
   await page.locator('button[title^="翻页"]').click()
   await page.getByText(name,{exact:true}).last().click()
   await page.getByTestId('page-flip-'+mode).waitFor()
   assert.equal((await check(mode)).width,612)
   if(mode==='scroll'){
    await page.locator('.page-flip-layer.reader-scroll').evaluate(el=>{el.scrollTop=el.scrollHeight})
    await page.locator('.reader-controls').waitFor({state:'hidden'})
    const end=await check('scroll end')
    assert(end.room>=56 && end.room<100,'last line '+end.room)
    await page.locator('.page-flip-layer.reader-scroll').evaluate(el=>{el.scrollTop=0})
    await settle()
    await page.mouse.click(bounds.x+15,bounds.y+165)
    await setting.click()
   }
  }
  await setting.click()
  for(let i=0;i<20;i++){
   await page.keyboard.press('ArrowRight')
   await check('page '+i)
  }
  assert.deepEqual(errors,[])
  console.log('PASS production preview, 4 modes, margins, resizing, font range, 20 pages, saved position')
 }catch(e){
  console.log((await page.locator('body').innerText()).slice(0,150),errors.slice(0,3))
  await shot('layout-failure')
  throw e
 }finally{
  await browser.close()
  server.httpServer.close()
 }
}
run().catch(e=>{console.error(e.stack.slice(0,1000));process.exitCode=1})
