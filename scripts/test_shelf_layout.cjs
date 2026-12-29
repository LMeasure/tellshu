const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
async function rows(){
  const name='shushu-book-layout'
  if (!(await indexedDB.databases()).some(d=>d.name===name)) return []
  return new Promise((resolve,reject)=>{
    const r=indexedDB.open(name)
    r.onsuccess=()=>{
      const db=r.result
      if (!db.objectStoreNames.contains('pages')) {db.close();resolve([]);return}
      const q=db.transaction('pages').objectStore('pages').getAll()
      q.onsuccess=()=>resolve(q.result)
      q.onerror=()=>reject(q.error)
      db.close()
    }
    r.onerror=()=>reject(r.error)
  })
}
async function test(){
  const {preview}=await import('vite')
  const {outputFiles}=await require('esbuild').build({
    entryPoints:['src/domain/learning.ts'],bundle:true,write:false,format:'esm',
    define:{'import.meta.env':JSON.stringify({PROD:true,BASE_URL:'/'})}
  })
  const server=await preview({preview:{host:'127.0.0.1',port:4199,open:false}})
  const url=server.resolvedUrls.local[0]
  const browser=await chromium.launch({executablePath:process.env.CLASSIC_CHROMIUM||undefined})
  try {
    const page=await browser.newPage({viewport:{width:390,height:844}})
    page.on('pageerror',console.error)
    await page.addInitScript(()=>{
      window.probes=0
      window.progress=false
      new MutationObserver(records=>{
        for(const r of records) for(const node of r.addedNodes){
          if(node.classList?.contains('measure-probe')) window.probes++
          if(node.nodeName!=='SCRIPT' && node.nodeName!=='STYLE' && node.textContent?.includes('正在排版')) window.progress=true
        }
      }).observe(document,{subtree:true,childList:true})
    })
    await page.route('**/fixture.js',r=>r.fulfill({contentType:'application/javascript',body:outputFiles[0].text}))
    await page.route('**/*',r=>r.request().url().startsWith(url)?r.fallback():r.abort())
    await page.goto(url+'discover?tab=classics')
    const id=await page.evaluate(async()=>{
      const l=await import('/fixture.js')
      const doc=await l.saveReading({type:'book',title:'测试',on_shelf:false,content:('Silent pagination for a book. '.repeat(10)+'\n').repeat(80)})
      await l.setOnShelf(doc.id,true)
      return doc.id
    })
    const waitRows=async count=>{
      for(let i=0;i<100;i++){
        const data=await page.evaluate(rows)
        if(data.length>=count)return data
        await page.waitForTimeout(100)
      }
      throw Error('missing cache '+count)
    }
    const [row]=await waitRows(1)
    assert(row.pages.length>1 && !JSON.stringify(row).includes('Silent pagination'))
    assert.equal(await page.evaluate(()=>window.progress),false)
    await page.goto(url+'reader/'+encodeURIComponent(id))
    await page.locator('[data-layout-ready="true"]').waitFor({timeout:10000})
    assert.equal(await page.evaluate(()=>window.probes),0,JSON.stringify((await page.evaluate(rows)).map(r=>r.key)))
    await page.setViewportSize({width:1280,height:800})
    await waitRows(2)
    assert.equal(await page.evaluate(()=>window.progress),false)
    console.log('PASS shelf prelayout, warm open, desktop resize, silent UI')
  } finally {await browser.close();server.httpServer.close()}
}
test().catch(e=>{console.error(e);process.exit(1)})
