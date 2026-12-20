// Optional Playwright check. Supply a browser and the output directory of a
// --target web --prerender build of hydration/contact.jot. No external traffic.
import assert from 'node:assert/strict'
import { readFileSync as read } from 'node:fs'
import { fileURLToPath } from 'node:url'

const kit = fileURLToPath(new URL('..',import.meta.url))
const TARGET_URL = 'https://jot.localhost/contact#contact'

export async function testContact(browser, output) {
  for(const [mode,width] of [['no-script',390],['blocked',1280],['stale',390],['ready',390],['ready',1280],['automatic',800]]){
    const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width,height:840},javaScriptEnabled:mode!=='no-script'})
    try {
      await verify(ctx,mode,width,output)
    } finally { await ctx.close() }
  }
}

async function verify(ctx,mode,width,output) {
  const page=await ctx.newPage(),errors=[],unexpected=[]
  page.setDefaultTimeout(5000)
  let visits=0
  page.on('pageerror',e=>errors.push(e.message))
  await ctx.route('**/*',r=>{
    const req=r.request(),u=new URL(req.url()),path=u.pathname
    if (req.method() !== 'GET' || u.origin !== 'https://jot.localhost' || u.search) {
      unexpected.push(req.method())
      return r.abort()
    }
    if(path==='/contact'){
      visits++
      const html = mode === 'automatic' ? read(output+'/index.html') :
        '<!doctype html><meta charset="utf-8"><style>' + read(kit+'citrilith/tokens.css') +
        read(kit+'host/theme.css') + 'header,footer{height:1300px}form{max-width:650px}</style>' +
        '<header></header><main>' + read(output+'/initial.html') + '</main><footer></footer>'
      return r.fulfill({body:html,contentType:'text/html'})
    }
    if(path==='/screen.wasm')return mode==='blocked'?r.abort():r.fulfill({body:read(output+'/screen.wasm'),contentType:'application/wasm'})
    if(/^\/host\/[a-z]+\.mjs$/.test(path))return r.fulfill({body:read(kit+path.slice(1)),contentType:'text/javascript'})
    return r.fulfill({status:204})
  })
  await page.goto(TARGET_URL)
  const email=page.getByLabel('Reply email')
  const topic=page.getByLabel('Topic')
  const message=page.getByLabel('Message')
  const send=page.getByRole('button',{name:'Send',exact:true})
  const count=page.locator('[data-part=attempts]')
  if(mode==='automatic'){
    await page.waitForSelector('form#contact button:enabled')
    await email.fill('person@example.test')
    await message.fill('Local content')
    await send.click()
    assert.equal(await count.textContent(),'Sent 1')
    assert.equal(await page.locator('#notice').textContent(),'')
  }else{
    assert.ok(await send.isDisabled())
    assert.equal(await email.getAttribute('autocomplete'),'email')
    await email.fill('person@example.test')
    await email.press('Enter')
    await topic.selectOption('report')
    await page.getByLabel('Phone',{exact:true}).first().check()
    await page.getByLabel('Send updates').check()
    await message.fill('Local browser draft')
    await message.evaluate(el=>{el.setSelectionRange(2,6,'backward'); el.form.requestSubmit()})
    assert.equal(await count.textContent(),'Sent 0')
    if(mode!=='no-script'){
      const result=await page.evaluate(async mode=>{
        const {hydrate}=await import('/host/dom.mjs')
        const {openModel}=await import('/host/wasm.mjs')
        const root=document.querySelector('main'),nodes=[...root.querySelectorAll('*')]
        if(mode==='stale')root.querySelector('#more select option:last-child').setAttribute('value','another')
        const initial=root.innerHTML,act=document.activeElement
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))
        const y=scrollY
        let failure=''
        window.ops=[]
        try{
          const model=await openModel(await (await fetch('/screen.wasm')).arrayBuffer())
          window.app=hydrate(root,m=>{ops.push(m.op);return model(m)})
        }catch(e){failure=e.message}
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))
        return {
          failure, same:initial===root.innerHTML, dy:scrollY-y, ops,
          retained:nodes.filter(node=>root.contains(node)).length, count:nodes.length,
          focus:act===document.activeElement, sel:[act.selectionStart,act.selectionEnd,act.selectionDirection],
        }
      },mode)
      assert.equal(result.dy,0)
      assert.equal(result.retained,result.count)
      assert.ok(result.focus)
      assert.deepEqual(result.sel,[2,6,'backward'])
      if(mode==='ready'){
        assert.equal(result.failure,'')
        assert.deepEqual(result.ops,['view','adopt'])
        assert.equal(await message.inputValue(),'Local browser draft')
        assert.equal(await topic.inputValue(),'report')
        assert.equal(await page.locator('[data-part=edits]').textContent(),'Edits 0')
        await page.locator('[data-part=mode]').click()
        await email.fill('bad')
        await send.click()
        assert.equal(await page.evaluate(()=>document.activeElement.name),'email')
        await email.fill('person@example.test')
        await message.fill('Simulated rejection')
        await send.click()
        assert.equal(await count.textContent(),'Sent 0')
        assert.equal(await message.inputValue(),'Simulated rejection')
        await message.fill('Retry once')
        await email.press('Enter')
        assert.equal(await count.textContent(),'Sent 1')
        assert.equal(await page.locator('[data-part=receipt]').textContent(),'report Retry once')
        await send.click()
        assert.equal(await count.textContent(),'Sent 2')
        await page.evaluate(()=>document.querySelector('#more').requestSubmit())
        assert.deepEqual(await page.evaluate(()=>[document.querySelector('details').open,document.activeElement.name]),[true,'kind'])
      }else{assert.ok(result.failure && result.same && await send.isDisabled())}
    }
  }
  assert.deepEqual(errors,[])
  assert.equal(visits,1)
  assert.deepEqual(unexpected,[])
  console.log('PASS',mode,width)
}
