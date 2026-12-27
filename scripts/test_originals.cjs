const {chromium}=require('playwright-core')
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
const manifest=require('./classics/illustrations.json')
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex')
const root=path.resolve(process.argv[2]||'public','classics')
const ids=fs.readdirSync(root).filter(x=>/^\d+\.txt$/.test(x)).map(x=>x.split('.')[0])
const bad=/[\uFFFD\x00-\x08\x0e-\x1f\x80-\x9f]|â€|Ã.|Â /
async function main(){
 assert.equal(ids.length,34)
 const browser=await chromium.launch({executablePath:process.env.CLASSIC_CHROMIUM,headless:true})
 try{
 const page=await browser.newPage({serviceWorkers:'block'})
 const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,140))})
 await page.route('**/*',route=>{
  const url=new URL(route.request().url())
  const rel=url.pathname.slice(1)
  if(url.origin!=='http://localhost'||! /^(source\.html|\d+\.txt|original\/\d+\.html)$/.test(rel)){
    errors.push(rel);return route.abort()
  }
  return route.fulfill({path:path.join(root,rel)})
 })
 for(const id of ids){
  const body=new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(path.join(root,id+'.txt'))).replace(/\r\n/g,'\n')
  assert(!bad.test(body),id)
  await page.goto('http://localhost/source.html?id='+id)
  await page.waitForSelector('button:enabled',{timeout:6000})
  assert.equal(sha(await page.locator('pre').textContent()),sha(body),id)
 }
 console.log('PASS UTF-8 and original text including whitespace',ids.length)
 for(const [id,meta] of Object.entries(manifest)){
  const file=fs.readFileSync(path.join(root,'original',id+'.html'))
  assert.equal(sha(file),meta.file)
  await page.goto('http://localhost/original/'+id+'.html')
  const content=await page.locator('body').textContent()
  assert.equal(sha(content),meta.text)
  assert(!bad.test(content))
  const embedded=await page.locator('img').evaluateAll(imgs=>imgs.map(i=>i.src.split(',')[1]))
  assert.deepEqual(embedded.map(b=>sha(Buffer.from(b,'base64'))),meta.images.map(m=>m.sha256))
  for(const width of [320,390,768,1024,1366,1920]){
   await page.setViewportSize({width,height:850})
   const check=await page.evaluate(async()=>{
    const failures=[]
    const column=document.body.getBoundingClientRect()
    if(innerWidth>=701 && (column.width>641 || Math.abs(column.left+column.width/2-innerWidth/2)>1))
      failures.push(['column',column.x,column.width])
    for(const img of document.images){
     await img.decode()
     const box=img.getBoundingClientRect()
     const ratio=img.naturalWidth/img.naturalHeight
     const cv=document.createElement('canvas');cv.width=80;cv.height=80
     const ctx=cv.getContext('2d')
     ctx.fillStyle='#fff';ctx.fillRect(0,0,80,80);ctx.drawImage(img,0,0,80,80)
     const pixels=ctx.getImageData(0,0,80,80).data.filter((_,i)=>i%4===0)
     if(!img.naturalWidth||!box.width||!box.height||box.left< -1||box.right>innerWidth+1||
        Math.abs(box.width/box.height/ratio-1)>.02||Math.max(...pixels)-Math.min(...pixels)<6)
       failures.push([img.dataset.source,box.left,box.width,box.height,ratio])
    }
    return [document.documentElement.scrollWidth-innerWidth,failures]
   })
   console.log(id,width,JSON.stringify(check).slice(0,210))
   if(check[0]>1||check[1].length)errors.push([id,width,check[0],check[1].length])
  }
  await page.setViewportSize({width:800,height:700})
  await page.evaluate(()=>{
   const gallery=document.createElement('div')
   gallery.style='display:grid;grid-template-columns:repeat(8,1fr);gap:4px'
   for(const img of Array.from(document.images)){
    img.style='height:110px;width:100%;object-fit:contain'
    gallery.append(img)
   }
   document.body.replaceChildren(gallery)
   document.body.style.margin='0'
  })
  await page.locator('body>div').screenshot({path:'data/book-audit/gallery'+id+'.png'})
 }
 assert.deepEqual(errors,[])
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e.message.slice(0,640),e.stack.split('\n').slice(-2));process.exitCode=1})
