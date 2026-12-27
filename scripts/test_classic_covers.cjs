// Verify cached files, original source identifiers, and every displayed cover.
const {chromium}=require('playwright-core')
const fs=require('node:fs')
const path=require('node:path')
const assert=require('node:assert/strict')
const {createHash}=require('node:crypto')
const manifest=require('./classics/covers.json')
const assertTreeShelf=require('./classics/assert_tree_shelf.cjs')
const books=require('../src/data/classics.json')
const root=path.resolve(process.argv[2] || 'dist')
const ids=books.map(b=>b.id)
assert.equal(ids.length,1000)
assert.deepEqual(new Set(Object.keys(manifest)),new Set(ids.map(String)))
const seen=new Map()
for(const id of ids){
  const {url,sha256}=manifest[id]
  assert(['https://mirror.cs.odu.edu/gutenberg-epub/','https://gutenberg.pglaf.org/cache/epub/']
    .some(base=>url===base+id+'/pg'+id+'.cover.medium.jpg'))
  for(const dir of ['public',root]){
    const bytes=fs.readFileSync(path.join(dir,'classics/covers/'+id+'.jpg'))
    assert.equal(createHash('sha256').update(bytes).digest('hex'),sha256,String(id))
  }
  if(seen.has(sha256)) console.log('Same source image:',id,seen.get(sha256))
  seen.set(sha256,id)
}
async function run(){
 const browser=await chromium.launch({executablePath:process.env.CLASSIC_CHROMIUM||undefined,headless:true})
 try{
  for(const width of [320,1366])await checkCovers(browser,width)
 }finally{await browser.close()}
}
async function checkCovers(browser,width){
  const mobile=width===320
  const page=await browser.newPage({
    viewport:{width,height:mobile?568:920},hasTouch:mobile,isMobile:mobile,serviceWorkers:'block'
  })
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    const file=path.resolve(root,'.'+url.pathname)
    if(url.origin!=='http://localhost'||!file.startsWith(root+path.sep))return route.abort()
    if(req.isNavigationRequest())return route.fulfill({path:path.join(root,'index.html')})
    if(fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file})
    return route.fulfill({status:404,body:''})
  })
  page.setDefaultTimeout(12000)
  await page.goto('http://localhost/discover?tab=classics')
  await page.locator('.shelf-search input').click()
  await page.locator('.book-filters').waitFor()
  const results=[]
  const perPage=12
  for(let n=0;n<ids.length;n+=perPage){
    await page.locator('[data-book="'+ids[n]+'"] img').waitFor()
    const checks=await page.locator('.tree-book').evaluateAll(async cards=>Promise.all(cards.map(async card=>{
      const img=card.querySelector('img')
      await img.decode()
      const {width,height}=img.getBoundingClientRect()
      const cv=document.createElement('canvas')
      cv.width=32;cv.height=48
      const ctx=cv.getContext('2d')
      ctx.drawImage(img,0,0,32,48)
      const p=ctx.getImageData(0,0,32,48).data.filter((_,i)=>i%4!==3)
      return {
        id:Number(card.dataset.book),path:img.getAttribute('src'),width,height,
        w:img.naturalWidth,h:img.naturalHeight,range:Math.max(...p)-Math.min(...p),
        fit:getComputedStyle(img).objectFit,clip:card.scrollWidth-card.clientWidth,
        action:!!card.querySelector('button.tree-open .tree-name') && !card.querySelector('.book-read'),
      }
    })))
    assert.equal(checks.length,Math.min(perPage,ids.length-n))
    await assertTreeShelf(page)
    for(const c of checks){
      assert.equal(c.id,ids[results.length])
      assert.equal(c.path,'/classics/covers/'+c.id+'.jpg')
      assert(c.w>0 && c.h>0 && c.width>0 && c.height>0 && c.range>5,JSON.stringify(c))
      assert.equal(c.fit,'contain')
      assert.equal(c.action,true)
      assert(c.clip<=1,JSON.stringify(c))
      results.push(c)
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0)
    if(n+perPage<ids.length){
      const next=page.getByRole('button',{name:'下一页',exact:true})
      if(mobile)await next.tap()
      else await next.click()
    }
  }
  assert.equal(results.length,ids.length)
  console.log('PASS',width,results.length,'source IDs, local bytes, browser decoding, visible non-blank covers and reading actions')
  await page.close()
}
run().catch(e=>{console.error(e);process.exitCode=1})
