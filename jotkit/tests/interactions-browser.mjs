import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'

export async function testInteractions(browser) {
  const context=await browser.newContext({
    hasTouch:true, viewport:{width:390,height:844}, reducedMotion:'reduce', serviceWorkers:'block',
  })
  const page=await context.newPage()
  const errors=[]
  page.on('pageerror',e=>errors.push(String(e)))
  page.setDefaultTimeout(5000)
  const html=`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1">
    <style>body{margin:0}section{height:320px;background:#356290}header{height:200px}footer{height:1800px}
    button{margin:120px 0 0 140px;height:50px;width:96px}</style>
    <header></header><section><button type="button">A pin</button></section><footer></footer>`
  try {
    await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      if (url.origin==='https://example.test' && route.request().method()==='GET') {
        if (url.pathname==='/') return route.fulfill({body:html,contentType:'text/html'})
        if (url.pathname==='/interactions.mjs') return route.fulfill({
          body:readFileSync(new URL('../host/interactions.mjs',import.meta.url)),contentType:'text/javascript',
        })
      }
      errors.push('Unexpected request')
      return route.abort()
    })
    await page.goto('https://example.test/')
    await page.evaluate(async()=>{
      const {bindInteractions}=await import('/interactions.mjs')
      const area=document.querySelector('section'), pin=document.querySelector('button')
      window.trace=[]
      pin.onclick=()=>trace.push('pin')
      window.bind=extra=>window.controls=bindInteractions(area,{
        playing:true, label:'Turn the globe', dragFrom:el=>el===pin, fullscreen:true,
        onTransform:value=>trace.push(value), onSwipe:dir=>trace.push(dir),
        onReset:()=>trace.push('reset'),onPlaying:p=>trace.push(p?'play':'pause'),
        onFullscreen:state=>trace.push(state?'entered':'exited'),
        onFullscreenError:()=>trace.push('denied'), ...extra,
      })
      bind({})
    })
    assert.equal(await page.evaluate(()=>controls.running),false)
    const session=await context.newCDPSession(page)
    const touch=(type,...points)=>session.send('Input.dispatchTouchEvent',{
      type,touchPoints:points.map(([x,y],i)=>({x,y,id:i+1})),
    })
    const move=(...points)=>touch('touchMove',...points)
    const start=(...points)=>touch('touchStart',...points)
    const end=()=>touch('touchEnd')
    await start([65,466])
    await move([66,420])
    await move([67,350])
    await move([68,290])
    await end()
    await page.waitForFunction(()=>scrollY>50)
    assert.deepEqual(await page.evaluate(()=>trace),[])
    // Stop any inertial scrolling and place the section back at the top.
    await page.locator('section').evaluate(el=>el.scrollIntoView({block:'start'}))
    const box=await page.locator('section').boundingBox()
    await start([330,box.y+80])
    await move([262,box.y+80])
    await move([160,box.y+81])
    await end()
    await page.waitForFunction(()=>trace.includes('left'))
    const pin=page.locator('button')
    await pin.tap()
    await page.waitForFunction(()=>trace.includes('pin'))
    const bounds=await pin.boundingBox()
    await start([bounds.x+10,bounds.y+15])
    await move([bounds.x+45,bounds.y+15])
    await move([bounds.x+120,bounds.y+15])
    await end()
    await page.waitForFunction(()=>trace.includes('right'))
    assert.equal(await page.evaluate(()=>trace.filter(x=>x==='pin').length),1)
    const surface=page.locator('section')
    await surface.press('ArrowRight')
    await surface.press('Home')
    await surface.press('Space')
    assert.ok(await page.evaluate(()=>trace.includes('reset') && trace.includes('play') && trace.some(x=>x.source==='keyboard')))
    await surface.press('f')
    await page.waitForFunction(()=>trace.includes('entered') || trace.includes('denied'))
    if (await page.evaluate(()=>controls.fullscreen)) {
      await page.keyboard.press('Escape')
      await page.waitForFunction(()=>!controls.fullscreen)
    }
    await page.evaluate(()=>{
      controls.dispose()
      bind({axis:'both',transform:true})
    })
    await surface.evaluate(el=>el.scrollIntoView({block:'center'}))
    const offset=(await surface.boundingBox()).y
    await start([65,offset+112],[230,offset+112])
    await move([45,offset+60],[270,offset+172])
    await move([25,offset+40],[300,offset+200])
    await end()
    await page.waitForFunction(()=>trace.some(v=>v.source==='transform' && v.scale>1 && Math.abs(v.rotation)>.01))
    assert.equal(await page.evaluate(()=>trace.filter(x=>x==='left'||x==='right').length),2)
    await page.evaluate(()=>controls.dispose())
    assert.equal(await surface.getAttribute('tabindex'),null)
    assert.deepEqual(errors,[])
    return page.evaluate(()=>trace.filter(x=>typeof x==='string'))
  } finally { await context.close() }
}
