// Production preview, real touch events under Chromium, mobile viewport & taps under WebKit.
// node scripts/test_classic_mobile.cjs <outDir>  (optional CLASSIC_CHROMIUM / CLASSIC_WEBKIT)
const {chromium,webkit}=require('playwright-core')
const assert=require('node:assert/strict')
const path=require('node:path')
const assertTreeShelf=require('./classics/assert_tree_shelf.cjs')
const outDir=path.resolve(process.argv[2]||'dist')
const sizes=[[320,568],[360,800],[390,844],[430,932]]

async function test(browser,engine,url,width,height){
  const page=await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true,deviceScaleFactor:2,serviceWorkers:'block'})
  page.setDefaultTimeout(10000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort())
  const shot=label=>page.screenshot({path:'data/book-audit/phone-'+engine+'-'+width+'-'+label+'.png',scale:'css'})
  const at=s=>page.locator(s)
  const tap=s=>at(s).tap()
  const settle=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))))
  const checkWidth=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0)
  const shelfShape=async(count,rows)=>{
    const grid=at('.tree-books')
    assert.equal(await grid.locator('.tree-open').count(),count)
    const shape=await grid.evaluate(el=>{
      const css=getComputedStyle(el)
      const cover=el.querySelector('.tree-open').getBoundingClientRect()
      return [css.gridTemplateColumns.split(' ').length,css.gridTemplateRows.split(' ').length,
        Math.round(el.getBoundingClientRect().height/cover.height),
        [...el.querySelectorAll('.tree-open')].filter(b=>Math.abs(b.getBoundingClientRect().top-cover.top)<1).length]
    })
    assert.deepEqual(shape,[3,rows,rows,Math.min(count,3)])
    await assertTreeShelf(page,{fit:!await at('.home-books').count()})
  }
  const hitboxes=async selector=>{
    const issues=await at(selector).evaluateAll(elements=>elements.flatMap(el=>{
      const r=el.getBoundingClientRect()
      if(!r.height||getComputedStyle(el).visibility==='hidden')return []
      const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
      return r.width<43.9 || r.height<43.9 || r.x<0 || r.right>innerWidth+1 || !el.contains(hit)
        ? [[el.className,el.innerText,r.x,r.y,r.width,r.height]]:[]
    }))
    assert.deepEqual(issues,[],selector+JSON.stringify(issues))
  }
  const cdp=engine==='chromium'?await page.context().newCDPSession(page):null
  const swipe=async(x,y,dx,dy)=>{
    const send=(type,touchPoints)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints})
    await send('touchStart',[{x,y}])
    for(let i=1;i<=9;i++){
      await send('touchMove',[{x:x+dx*i/9,y:y+dy*i/9}])
      await page.waitForTimeout(18)
    }
    await send('touchEnd',[])
    await page.waitForTimeout(350)
  }
  const safe=async(top,bottom,sides)=>{
    if(cdp)await cdp.send('Emulation.setSafeAreaInsetsOverride',{insets:{top,bottom,left:sides,right:sides}})
    else await at('.reader-surface').evaluate((el,[t,b,s])=>{
      for(const [dir,v] of Object.entries({top:t,bottom:b,left:s,right:s}))el.style.setProperty('--safe-'+dir,v+'px')
    },[top,bottom,sides])
    await settle()
  }
  const identity=at('.reader-identity')
  const article=at('.pf-track-page:nth-child(2) article')
  const stamp=()=>article.evaluate(el=>[el.firstElementChild.dataset.para,el.firstElementChild.dataset.paraStart,el.textContent])
  const map=async()=>{
    const before=await stamp()
    const box=await at('.relationship-toggle').boundingBox()
    await tap('.relationship-toggle')
    await at('.cast-center').waitFor()
    assert.deepEqual(await at('.relationship-toggle').boundingBox(),box)
    const ok=await at('.relationship-page').evaluate(el=>{
      const nodes=Array.from(el.querySelectorAll('.cast-person,.cast-edge'),x=>x.getBoundingClientRect())
      return nodes.length===9 && el.scrollWidth<=el.clientWidth+1 && nodes.every((a,i)=>!nodes.some((b,j)=>
        j!==i && a.x<b.right && a.right>b.x && a.y<b.bottom && a.bottom>b.y))
    })
    assert(ok,'map labels must fit')
    await shot(width===page.viewportSize().width?'map':'map-wide')
    await page.touchscreen.tap(box.x+box.width/2,box.y+box.height/2)
    await at('.relationship-page').waitFor({state:'detached'})
    assert.deepEqual(await stamp(),before)
  }
  try{
    await page.goto(url+'discover?tab=classics')
    await at('.tree-open').first().waitFor()
    await at('.tree-cover img').evaluateAll(imgs=>Promise.all(imgs.slice(0,4).map(img=>img.decode())))
    await checkWidth()
    assert.equal(await at('.classic-tabs [aria-pressed=true]').innerText(),'书城')
    assert.equal(await at('.classic-tabs button').count(),4)
    assert.equal(await at('.shelf-options').count(),0)
    await shelfShape(12,4)
    await hitboxes('.classic-tabs button,.shelf-search,.only-saved,.app-frame nav a')
    assert((await at('.tree-shelf').boundingBox()).y<190)
    await shot('shelf')
    await tap('.shelf-search input')
    await at('.shelf-options').waitFor()
    await hitboxes('.book-filters select,.shelf-heading button,.book-results button')
    await shelfShape(12,4)
    assert.equal(await at('.book-results > span').innerText(),'1000 本')
    assert.equal(await at('.book-filters option').first().textContent(),'全书目')
    assert.equal(await page.getByRole('searchbox').count(),1)
    assert(await at('.shelf-search input').evaluate(el=>{
      const css=getComputedStyle(el)
      return document.activeElement===el && css.borderTopWidth==='0px' && css.outlineStyle==='none' && css.boxShadow==='none'
    }),'borderless typing')
    assert(await page.evaluate(()=>[document.documentElement,document.querySelector('main')].every(el=>
      getComputedStyle(el).scrollbarWidth==='none'||getComputedStyle(el,'::-webkit-scrollbar').display==='none')),'hidden scrollbars')
    await at('.book-filters select').last().selectOption('local')
    assert.equal(await at('.tree-book:not([data-source=local])').count(),0)
    await checkWidth()
    await at('.shelf-search input').fill('平面国')
    await at('#cover-201').waitFor()
    await shelfShape(1,4)
    await shot('one')
    if(cdp){
      await tap('#cover-201')
      await tap('#cover-201')
      await at('#cover-201 .saved-ribbon').waitFor()
      await tap('.only-saved')
      assert.equal(await at('.tree-book').count(),1)
    }
    await tap('#cover-201')
    await article.waitFor()
    await identity.waitFor()
    const top=width>=390?44:0,bottom=width>=390?34:0
    await safe(top,bottom,0)
    for(let i=0;i<5;i++)await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(350)
    await checkWidth()
    await hitboxes('.reader-toolbar > button,.reader-identity')
    const h=await identity.boundingBox()
    assert(h.width>148&&h.y>=top-1,JSON.stringify(h))
    await shot('read')
    if(cdp){
      const pull=dy=>swipe(h.x+30,h.y+18,1,dy)
      await pull(28)
      assert.equal(await at('dialog,[data-testid=bookmark-ribbon]').count(),0)
      await pull(94)
      await page.getByTestId('bookmark-ribbon').waitFor()
      await shot('willow')
      await pull(94)
      await page.getByTestId('bookmark-ribbon').waitFor({state:'detached'})
    }
    await map()
    const before=await stamp()
    await identity.tap()
    const dialog=at('.reader-detail-dialog')
    await dialog.locator('h1').waitFor()
    await checkWidth()
    await shot('details')
    if(width===320){
      if(cdp){await swipe(150,445,0,-180);await page.waitForTimeout(750)}
      else await dialog.evaluate(el=>el.scrollTop=el.scrollHeight)
      assert(await dialog.evaluate(el=>el.scrollTop>10),'details scroll')
      assert((await at('.detail-nav').boundingBox()).y<=1)
    }
    await tap('.back-to-shelf')
    await dialog.waitFor({state:'detached'})
    assert.deepEqual(await stamp(),before)
    if(cdp && width===320){
      // 拖动返回按钮不能误退。多次滚动到页底后，轻触一次只能退回当前正文。
      for(let attempt=0;attempt<3;attempt++){
        await identity.tap()
        await dialog.locator('h1').waitFor()
        const back=await at('.back-to-shelf').boundingBox()
        if(attempt===0){
          await swipe(back.x+18,back.y+22,55,0)
          assert(await dialog.isVisible(),'drag exited details')
        }
        await swipe(150,445,0,-180)
        assert(await dialog.evaluate(el=>el.scrollTop>10))
        await tap('.back-to-shelf')
        await dialog.waitFor({state:'detached'})
        await page.waitForTimeout(300)
        assert(page.url().includes('/reader/') && !page.url().includes('#details'))
        assert.deepEqual(await stamp(),before)
      }
    }
    const stage=await at('.page-flip-stage').boundingBox()
    await page.touchscreen.tap(stage.x+11,stage.y+85)
    await at('.reader-controls').waitFor()
    await hitboxes('.reader-controls button')
    const nav=await at('.reader-controls').boundingBox()
    assert(Math.abs(nav.y-(height-56-bottom))<1,JSON.stringify(nav))
    const last=await article.evaluate(el=>el.lastElementChild.getBoundingClientRect().bottom)
    assert(last<=nav.y+1,'text behind bottom bar')
    await tap('.reader-controls button[aria-label="设置"]')
    await page.waitForTimeout(350)
    const panel=await at('.reader-controls-panel').boundingBox()
    assert(panel.y>=top-1&&Math.abs(panel.y+panel.height-nav.y)<2,JSON.stringify(panel))
    await shot('panel')
    await tap('.reader-controls button[aria-label="设置"]')
    await at('.reader-controls').waitFor({state:'hidden'})
    if(width===390){
      await page.setViewportSize({width:height,height:width})
      await safe(0,21,44)
      await page.waitForTimeout(550)
      await checkWidth()
      await hitboxes('.reader-toolbar > button,.reader-identity')
      await shot('wide')
      const wide=await at('.page-flip-stage').boundingBox()
      assert(wide.x>=44&&wide.x+wide.width<=height-44)
      await map()
      await page.setViewportSize({width,height})
      await safe(top,bottom,0)
      await page.waitForTimeout(550)
      assert.deepEqual(await stamp(),before,'rotation drift')
    }
    await page.goto(url)
    const homeCover=at('.home-books .tree-cover img')
    await homeCover.waitFor()
    await homeCover.evaluate(img=>img.decode())
    assert.match(await homeCover.getAttribute('src'),/\/201\.jpg$/)
    assert(!await at('.home-books .personal-cover').isVisible())
    assert(!(await at('.home-books').innerText()).includes('待接入'))
    await shelfShape(1,4)
    await at('.home-books').evaluate(el=>el.scrollIntoView({block:'start'}))
    await settle()
    await assertTreeShelf(page,{fit:true})
    await shot('home')
    assert.deepEqual(errors,[])
    console.log('PASS',engine,width,height,'shelf, reader, map, detail, controls, insets')
  }catch(e){
    console.error('FAIL',engine,width,page.url().split('/').slice(0,3).join('/'),errors.slice(0,2))
    await shot('failure').catch(()=>{})
    throw e
  }finally{await page.close()}
}
async function run(){
  const {preview}=await import('vite')
  const server=process.env.CLASSIC_URL?null:await preview({build:{outDir},preview:{host:'127.0.0.1',port:4197,open:false,strictPort:false}})
  const url=server?.resolvedUrls.local[0]||process.env.CLASSIC_URL
  try{
    for(const [name,driver] of Object.entries({chromium,webkit})){
      if(process.env.ENGINE&&process.env.ENGINE!==name)continue
      const browser=await driver.launch({headless:true,executablePath:process.env['CLASSIC_'+name.toUpperCase()]||undefined})
      try{
        for(const [width,height] of sizes)await test(browser,name,url,width,height)
      }finally{await browser.close()}
    }
  }finally{server?.httpServer.close()}
}
run().catch(e=>{console.error(e.stack.slice(0,1300));process.exitCode=1})
