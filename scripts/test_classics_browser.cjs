// Optional browser smoke test. Uses a local Playwright installation and isolated offline contexts.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const {pathToFileURL}=require('node:url')
const path=require('node:path')
const fs=require('node:fs')
async function run(){
 const downloadsPath=path.resolve('data/book-audit/browser-downloads')
 fs.mkdirSync(downloadsPath,{recursive:true})
 const browser=await chromium.launch({downloadsPath,executablePath:process.env.CLASSIC_CHROMIUM||undefined,headless:true,timeout:15000})
 try {
  for(const width of [390,1366]){
   const page=await browser.newPage({viewport:{width,height:844},acceptDownloads:true,offline:true})
   page.setDefaultTimeout(12000)
   await page.goto(pathToFileURL(path.resolve('data/述树经典读物1000本分级导读.html')).href)
   assert.equal(await page.locator('article').count(),1000)
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width)
   await page.fill('#q','平面国')
   assert.equal(await page.locator('article:visible').count(),1)
   await page.click('#reset')
   await page.click('#sample')
   const total=await page.locator('blockquote').count()
   assert.equal(await page.locator('article:visible').count(),total)
   await page.selectOption('#group','6')
   const n=await page.locator('article:visible').count()
   assert(n>=3)
   const [file]=await Promise.all([page.waitForEvent('download'),page.click('#save')])
   const csv=fs.readFileSync(await file.path(),'utf8')
   assert(csv.includes('悲惨世界') && csv.split('\r\n').length===n+1)
   console.log(width,'PASS offline search, width, samples, batch and CSV')
   await page.close()
  }
 } finally {await browser.close()}
}
run().catch(e=>{console.error(e.stack);process.exitCode=1})
