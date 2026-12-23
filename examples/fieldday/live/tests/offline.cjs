const {chromium} = require('playwright')
const {spawn} = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const {once} = require('node:events')
const part = name => '[data-part="'+name+'"]'
const action = (page,name) => page.locator(part(name)).click()
const fill = (page,label,value) => page.getByLabel(label,{exact:true}).fill(value)
const has = (page,name,text) => page.locator(part(name)).filter({hasText:text})
const ready = page => page.waitForSelector('#status[data-state=live]')
const widthOK = async page => assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth - innerWidth),0)
const shot = async (p,file) => {
  if (process.env.EVENT_QA) await p.screenshot({path:path.join(process.env.EVENT_QA,file+'.png'),animations:'disabled'})
}

;(async()=>{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'fieldday-'))
  const build = path.resolve(__dirname,'../build')
  const bin = process.env.FIELDDAY_SERVER || path.join(build,'fieldday-server')
  const site = process.env.FIELDDAY_SITE || path.join(build,'public')
  const server = spawn(bin,['--site',site,'--data',path.join(dir,'test.json'),'--port','0'],{stdio:['ignore','pipe','inherit']})
  let browser
  const pages = [], errors = [], commits = []
  try {
    const url = await new Promise((resolve,reject)=>{
      server.stdout.once('data',data=>resolve(String(data).trim()))
      server.on('error',reject)
      server.on('exit',()=>reject(new Error('Cannot start test server')))
    })
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/)
    browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined})
    async function open(account,width) {
      const context = await browser.newContext({viewport:{width,height:width<650?860:1000}})
      const page = await context.newPage()
      pages.push(page)
      page.setDefaultTimeout(5500)
      page.on('request',r=>{
        if(!r.url().startsWith(url) && /^http/.test(r.url())) errors.push('Nonlocal request')
        if (r.url()===url+'commit') commits.push({account,kind:r.postDataJSON().command.kind})
      })
      page.on('pageerror',e=>errors.push(e.message))
      await page.goto(url)
      await widthOK(page)
      await shot(page,'profiles'+width)
      await page.locator('[data-account='+account+']').click()
      await ready(page)
      await page.waitForSelector(part('program'))
      await widthOK(page)
      await shot(page,'shared'+width)
      return page
    }
    const [desk,studio] = await Promise.all([open('desk',1280),open('studio',390)])
    for (const p of [desk,studio]) {
      await p.waitForFunction(()=>navigator.serviceWorker.controller!==null)
      await action(p,'organize')
    }
    const location = p=>p.getByLabel('Location').inputValue()
    const queued = p=>p.evaluate(()=>Object.keys(localStorage)
      .filter(key=>key.endsWith(':sync'))
      .flatMap(key=>JSON.parse(localStorage.getItem(key)).items))
    const disconnected = async p=>{
      await p.context().setOffline(true)
      await p.waitForSelector('#status[data-state=offline]')
      assert.equal(await p.locator(part('publish')).isDisabled(),true)
    }
    const reconnect = async p=>{
      await p.context().setOffline(false)
      await ready(p)
    }
    const saved = async p=>{
      await action(p,'publish')
      await has(p,'message','updated').waitFor()
      await ready(p)
    }
    for (const [index,first,second] of [[1,desk,studio],[2,studio,desk]]) {
      const before=commits.length
      for (const p of [first,second]) {
        await action(p,'editSession')
        await disconnected(p)
      }
      const a='Cedar patio '+index,b='Studio terrace '+index
      await fill(first,'Location',a)
      await fill(first,'Session title','Drawing outdoors '+index)
      await fill(second,'Location',b)
      await fill(second,'Description','Bring a sketchbook '+index)
      await second.getByLabel('Location').press('Enter')
      await has(second,'offline','Reconnect').waitFor()
      assert.deepEqual(await queued(second),[],'typing and Enter must leave the automatic queue empty')
      await shot(second,'draft'+index)
      assert.equal(commits.length,before)
      // Keep the editor projection on the device and the credential in the tab.
      const stored = await second.evaluate(()=>JSON.stringify(localStorage))
      assert.ok(stored?.includes(b))
      assert.doesNotMatch(stored,/marin@example|tickets|token|bearer|guest@/i)
      await second.reload()
      await action(second,'resume')
      assert.equal(await location(second),b)
      assert.equal(await second.getByLabel('Description').inputValue(),'Bring a sketchbook '+index)
      assert.equal(await second.locator(part('guest')).count(),0)
      await widthOK(second)
      await reconnect(first)
      assert.equal(commits.length,before,'reconnection must never publish edits')
      await saved(first)
      await reconnect(second)
      await second.locator(part('conflict')).waitFor()
      await has(second,'reviewSummary','One field changed').waitFor()
      assert.equal(await location(second),b)
      assert.equal(await second.locator(part('publish')).isDisabled(),true)
      assert.equal(await second.locator(part('merge')).isDisabled(),true)
      assert.match(await second.locator(part('incoming')).innerText(),/Drawing outdoors/)
      assert.equal(await second.locator(part('mine')).count(),1)
      assert.ok((await second.locator(part('theirs')).innerText()).includes(a))
      assert.ok((await second.locator(part('mine')).innerText()).includes(b))
      await action(second,index===1?'mine':'theirs')
      await second.locator(part('conflict')).scrollIntoViewIfNeeded()
      await shot(second,'review'+index)
      await widthOK(second)
      await action(second,'merge')
      await second.locator(part('conflict')).waitFor({state:'detached'})
      assert.equal(commits.length,before+1,'draft resolution must not send a write')
      assert.equal(await location(second),index===1?b:a)
      assert.equal(await second.getByLabel('Session title').inputValue(),'Drawing outdoors '+index)
      assert.equal(await second.getByLabel('Description').inputValue(),'Bring a sketchbook '+index)
      await saved(second)
      assert.equal(commits.length,before+2)
      await first.waitForResponse(r=>r.url().includes('/snapshot?') && r.status()===204)
      await action(first,'editSession')
      assert.equal(await location(first),index===1?b:a)
      assert.equal(await first.getByLabel('Description').inputValue(),'Bring a sketchbook '+index)
      await action(first,'discard')
      console.log('Round '+index+': offline reload, no blind publish, overlapping + independent changes, both clients converged.')
    }
    // A script request is not yet a durable save. Fail only the queue write
    // so the last checkpoint remains available for an explicit retry.
    const prior=commits.length
    await action(desk,'editSession')
    await disconnected(desk)
    await fill(desk,'Location','Rooftop garden')
    await desk.evaluate(()=>{
      const write=Storage.prototype.setItem
      Storage.prototype.setItem=function(key,value) {
        if (key.endsWith(':sync')) {
          Storage.prototype.setItem=write
          throw new DOMException('Storage full','QuotaExceededError')
        }
        return write.call(this,key,value)
      }
    })
    await action(desk,'saveOffline')
    await desk.locator('#delivery').filter({hasText:'Could not schedule sync'}).waitFor()
    await has(desk,'syncError','Could not schedule sync').waitFor()
    assert.equal(await desk.locator(part('queued')).count(),0)
    assert.deepEqual(await queued(desk),[])
    await action(desk,'draftBack')
    await has(desk,'syncError','Could not schedule sync').waitFor()
    await action(desk,'resume')
    assert.equal(await location(desk),'Rooftop garden')
    await has(desk,'syncError','Could not schedule sync').waitFor()
    assert.deepEqual(await queued(desk),[],'returning to a draft must not replay a failed enqueue')
    await action(desk,'saveOffline')
    await desk.locator(part('queued')).waitFor()
    assert.equal(await desk.locator(part('syncError')).count(),0,'a successful retry clears the queue error')
    assert.equal((await queued(desk)).length,1)
    assert.equal(commits.length,prior)
    await reconnect(desk)
    await desk.locator(part('applied')).waitFor()
    assert.deepEqual(await queued(desk),[])
    assert.equal(commits.length,prior+1)
    await action(desk,'done')
    console.log('A failed queue write preserved the draft. Only the explicit retry delivered it once.')
    await action(desk,'editSession')
    await fill(desk,'Location','Sunrise porch')
    const before=commits.length
    const posted=Promise.withResolvers()
    const release=Promise.withResolvers()
    await desk.route('**/commit',async route=>{
      const response=await route.fetch()
      posted.resolve(response.status())
      await release.promise
      await route.abort('connectionreset').catch(()=>{})
    },{times:1})
    await action(desk,'publish')
    assert.equal(await posted.promise,200)
    await desk.context().setOffline(true)
    await desk.waitForSelector('#status[data-state=offline]')
    release.resolve()
    await desk.locator(part('confirming')).waitFor()
    await reconnect(desk)
    await desk.locator(part('applied')).waitFor()
    assert.equal(await desk.locator(part('confirming')).count(),0)
    assert.equal(await desk.locator(".jot-error").innerText(),"","confirmed save still has an uncertain warning")
    assert.equal(await desk.locator(part("conflict")).count(),0,"own receipt misreported as another organizer")
    assert.equal(await desk.locator(part('publish')).isDisabled(),true)
    assert.equal(commits.length,before+1)
    await shot(desk,'receipt')
    await action(desk,'draftBack')
    await action(desk,'editSession')
    assert.equal(await location(desk),'Sunrise porch')
    console.log('Connection lost after commit. Original receipt resolved the save without replay.')
    // A dropped request is different from a committed write that lost its response.
    const ids=[]
    const abort=async route=>{
      ids.push(route.request().postDataJSON().request)
      await route.abort('connectionreset')
    }
    await desk.route('**/commit',abort,{times:1})
    await fill(desk,'Location','Lakeside hall')
    const count=commits.length
    const notCommitted=desk.waitForResponse(r=>r.url()===url+'receipt')
    await action(desk,'publish')
    await notCommitted
    await ready(desk)
    assert.equal(commits.length,count+1)
    assert.equal(await location(desk),'Lakeside hall')
    assert.equal(await desk.locator(part('applied')).count(),0)
    await desk.route('**/commit',async route=>{
      ids.push(route.request().postDataJSON().request)
      await route.continue()
    },{times:1})
    await saved(desk)
    assert.equal(ids.length,2)
    assert.equal(ids[0],ids[1])
    console.log('Dropped request remained unpublished until manual retry with the original request ID.')
    // Fail just the receipt slot, after ordinary typing has reached disk.
    // A local decline must not be reported as a lost network response.
    await action(desk,'editSession')
    await fill(desk,'Location','North bridge')
    await desk.evaluate(()=>{
      const save=Storage.prototype.setItem
      Storage.prototype.setItem=function(key,value) {
        if (key.endsWith(':edits') && JSON.parse(value).sent) {
          Storage.prototype.setItem=save
          throw new DOMException('Storage full','QuotaExceededError')
        }
        return save.call(this,key,value)
      }
    })
    await action(desk,'publish')
    await has(desk,'problem','Could not save the request').waitFor()
    await ready(desk)
    assert.equal(commits.length,count+2)
    assert.equal(await location(desk),'North bridge')
    assert.equal(await desk.locator('.jot-error').innerText(),'')
    console.log('A full receipt store declined before sending and kept the editable draft.')

    // Return a valid board for this organizer, with the wrong post-image.
    // A 200 must not silently drop the original request and accept that board.
    let wrongBody
    await desk.route('**/commit',async route=>{
      wrongBody=route.request().postDataJSON()
      const response=await route.fetch()
      assert.equal(response.status(),200)
      const board=await response.json()
      board.value.events.find(e=>e.id===wrongBody.command.id).place='Wrong confirmation'
      await route.fulfill({json:board})
    },{times:1})
    const proof=desk.waitForResponse(r=>r.url()===url+'receipt')
    await action(desk,'publish')
    const verified=await proof
    assert.deepEqual(verified.request().postDataJSON(),wrongBody)
    assert.equal((await verified.json()).applied,true)
    await desk.locator(part('applied')).waitFor()
    await ready(desk)
    assert.equal(commits.length,count+3)
    await action(desk,'draftBack')
    await action(desk,'editSession')
    assert.equal(await location(desk),'North bridge')
    console.log('An incorrect success body required an exact receipt and a fresh board without replay.')
    // Simulate an unresponsive server, then a deliberate offline period in one tab.
    await desk.route('**/snapshot*',route=>route.abort('failed'),{times:1})
    await desk.waitForSelector('#status[data-state=offline]')
    await has(desk,'syncError','Sync interrupted').waitFor()
    await desk.locator(part('saveOffline')).waitFor()
    assert.equal(await desk.locator(part('publish')).isDisabled(),true)
    await ready(desk)
    await desk.locator('#pause').click()
    await desk.waitForSelector('#status[data-state=offline]')
    assert.equal(await desk.locator(part('syncError')).count(),0,'choosing offline mode is not a failure')
    await fill(desk,'Location','Held for review')
    await desk.reload()
    await action(desk,'resume')
    await desk.waitForSelector('#status[data-state=offline]')
    assert.equal(await location(desk),'Held for review')
    assert.equal(await desk.locator(part('publish')).isDisabled(),true)
    await desk.locator('#retry').click()
    await ready(desk)
    await desk.locator(part('publish')+':enabled').waitFor()
    assert.equal(commits.length,count+3)
    console.log('A failed poll and the per-tab offline switch both prevented stale writes.')
    // A different successful command cannot settle this draft's missing receipt.
    const unknown=desk.waitForResponse(r=>r.url()===url+'receipt')
    await desk.route('**/commit',route=>route.abort('failed'),{times:1})
    await action(desk,'publish')
    await unknown
    await ready(desk)
    await action(desk,'draftBack')
    // This edit was resumed from Program after reload. Back must land there.
    await desk.locator(part('program')+'[aria-pressed="true"]').waitFor()
    await action(desk,'organize')
    await action(desk,'doors')
    await has(desk,'message','paused').waitFor()
    await ready(desk)
    await action(desk,'editSession')
    assert.equal(await location(desk),'Held for review','unrelated command erased the earlier uncertain draft')
    await action(desk,'latest')
    console.log('A pause receipt did not acknowledge or erase an earlier edit.')
    await disconnected(desk)
    await fill(desk,'Location','Only on this tab')
    desk.once('dialog',dialog=>dialog.dismiss())
    await desk.locator('#logout').click()
    assert.equal(await location(desk),'Only on this tab')
    desk.once('dialog',dialog=>dialog.accept())
    await desk.locator('#logout').click()
    assert.equal(await desk.evaluate(()=>sessionStorage.length),0)
    await desk.context().setOffline(false)
    await desk.locator('[data-account=studio]').click()
    await ready(desk)
    assert.equal(await desk.locator(part('resume')).count(),0)
    assert.doesNotMatch(await desk.locator('body').innerText(),/Only on this tab/)
    const assets=await desk.evaluate(async()=> (await Promise.all((await caches.keys()).filter(k=>k.startsWith('fieldday:')).map(async key=>(await (await caches.open(key)).keys()).map(r=>new URL(r.url).pathname)))).flat())
    assert.ok(assets.includes('/fieldday.wasm'))
    assert.ok(assets.every(path=>!['/login','/snapshot','/commit','/receipt','/logout'].includes(path)))
    console.log('Static shell, scoped drafts and offline sign-out verified.')
    assert.deepEqual(errors,[])
  } catch(e) {
    console.error('Browser errors',errors, 'commits',commits)
    for (const p of pages) {
      if (!p.isClosed()) console.error((await p.locator('body').innerText()).slice(0,390))
    }
    throw e
  } finally {
    await browser?.close()
    if (server.pid && server.exitCode === null && server.kill()) await once(server,'exit')
    fs.rmSync(dir,{recursive:true,force:true})
  }
})().catch(e=>{console.error(e);process.exitCode=1})
