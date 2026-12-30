// Production build, empty Chromium profile per viewport. No existing reading data.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const path=require('node:path')
const assertTreeShelf=require('./classics/assert_tree_shelf.cjs')

async function run(){
  const {preview}=await import('vite')
  const outDir=path.resolve(process.argv[2]||'dist')
  const server=await preview({build:{outDir},preview:{host:'127.0.0.1',port:4192,open:false,strictPort:false}})
  const url=server.resolvedUrls.local[0]
  let browser
  try{
    browser=await chromium.launch({executablePath:process.env.CLASSIC_CHROMIUM||undefined,headless:true})
    for(const [width,height] of [[320,568],[390,844],[1366,768]]){
      const page=await browser.newPage({viewport:{width,height},serviceWorkers:'block',hasTouch:width<500,isMobile:width<500})
      page.setDefaultTimeout(9000)
      await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort())
      const home=page.locator('.home-books')
      const check=async n=>{
        await home.evaluate(el=>el.scrollIntoView({block:'start'}))
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve(true))))
        assert.equal(await home.locator('.tree-open').count(),n)
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0)
        await assertTreeShelf(page,{fit:true})
      }
      await page.goto(url)
      await page.locator('.home-book-actions').waitFor()
      assert.equal(await page.locator('.tree-shelf').count(),0)
      // Use a real locally-opened book as an owner-scoped template in this disposable context.
      await page.goto(url+'discover?tab=classics')
      await page.locator('#cover-201').click()
      await page.locator('.reader-identity').waitFor()
      await page.evaluate(async()=>{
        const db=await new Promise((resolve,reject)=>{
          const req=indexedDB.open('shushu-learn')
          req.onsuccess=()=>resolve(req.result)
          req.onerror=()=>reject(req.error)
        })
        await new Promise((resolve,reject)=>{
          const tx=db.transaction('readings','readwrite'),store=tx.objectStore('readings')
          const get=store.getAll()
          get.onsuccess=()=>{
            if(get.result.length!==1){tx.abort();return}
            const [doc]=get.result
            doc.on_shelf=true
            store.put(doc)
            for(let i=0;i<12;i++)store.add({...doc,id:doc.id+'-test-'+i,title:'测试读物 '+(i+1),
              content:'A short story.',source_site:undefined,source_id:undefined})
          }
          tx.oncomplete=resolve
          tx.onabort=()=>reject(tx.error||Error('unexpected seed count'))
        })
        db.close()
      })
      await page.goto(url)
      const next=home.getByRole('button',{name:'下一页'}),prev=home.getByRole('button',{name:'上一页'})
      await next.waitFor()
      await check(12)
      assert(await prev.isDisabled())
      await next.click()
      await check(1)
      assert(await next.isDisabled())
      await page.screenshot({path:'data/book-audit/four-home-last-'+width+'.png'})
      const book=home.locator('.tree-open')
      await book.click({delay:600})
      assert.equal(await book.getAttribute('aria-pressed'),'true')
      await prev.click()
      await book.first().click()
      await home.getByText('已选 2 本',{exact:false}).waitFor()
      await next.click()
      assert.equal(await book.getAttribute('aria-pressed'),'true')
      await home.getByText('退出管理').click()
      await check(1)
      for(const count of [7,4,3,2,1,0]){
        await page.evaluate(async n=>{
          const db=await new Promise(resolve=>{
            const r=indexedDB.open('shushu-learn')
            r.onsuccess=()=>resolve(r.result)
          })
          await new Promise((resolve,reject)=>{
            const tx=db.transaction('readings','readwrite'),store=tx.objectStore('readings')
            tx.oncomplete=resolve
            tx.onabort=reject
            const req=store.getAll()
            req.onsuccess=()=>req.result.forEach((doc,i)=>store.put({...doc,on_shelf:i<n}))
          })
          db.close()
        },count)
        await page.reload()
        if(count){
          await home.waitFor()
          await check(count)
        }else{
          await page.locator('.home-book-actions').waitFor()
          assert.equal(await page.locator('.tree-shelf').count(),0)
        }
      }
      await page.close()
      console.log('PASS',width,'empty, 12 + 1, complete branches, page turns and cross-page selection')
    }
  }finally{
    if(browser)await browser.close()
    server.httpServer.close()
  }
}
run().catch(e=>{console.error(e.stack.slice(0,1200));process.exitCode=1})
