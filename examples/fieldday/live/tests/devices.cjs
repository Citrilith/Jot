// Each "device" owns a real, disposable Chromium profile. Only the loopback
// server and its event are shared. Reopening a profile starts a new process.
const {chromium} = require('playwright')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')

const part = name => '[data-part="'+name+'"]'
const action = (page,name) => page.locator(part(name)).click()
const field = (page,label) => page.getByLabel(label,{exact:true})
const ready = page => page.waitForSelector('#status[data-state=live]')
const local = page => page.evaluate(()=>JSON.stringify(localStorage))

;(async()=>{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'fieldday-devices-'))
  const data = path.join(dir,'test.json')
  const build = path.resolve(__dirname,'../build')
  const bin = process.env.FIELDDAY_SERVER || path.join(build,'fieldday-server')
  const site = process.env.FIELDDAY_SITE || path.join(build,'public')
  const startServer = (file,port)=>spawn(bin,['--site',site,'--data',file,'--port',port],{stdio:['ignore','pipe','inherit']})
  let server = startServer(data,'0')
  const devices = new Set(), errors = [], commits = []
  try {
    const address = ()=>new Promise((resolve,reject)=>{
      server.stdout.once('data',data=>resolve(String(data).trim()))
      server.on('error',reject)
      server.on('exit',()=>reject(Error('Cannot start test server')))
    })
    const url=await address()
    async function restart(file) {
      if (server.kill()) await once(server,'exit')
      server=startServer(file,new URL(url).port)
      assert.equal(await address(),url)
    }
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/)
    async function open(name,offline=false) {
      const context = await chromium.launchPersistentContext(path.join(dir,name),{
        headless:true,executablePath:process.env.CHROMIUM_PATH||undefined,
        viewport:name==='phone'?{width:390,height:860}:{width:1280,height:1000}
      })
      devices.add(context)
      context.on('close',()=>devices.delete(context))
      const page = context.pages()[0] || await context.newPage()
      page.setDefaultTimeout(8500)
      page.on('pageerror',e=>errors.push(e.message))
      page.on('request',r=>{
        if (/^http/.test(r.url()) && !r.url().startsWith(url)) errors.push('Nonlocal request')
        if (r.url()===url+'commit') commits.push(r.postDataJSON())
      })
      if (offline) await context.setOffline(true)
      const response = await page.goto(url)
      if (offline) {
        assert.equal(response.fromServiceWorker(),true,'restart needs the cached shell')
        assert.equal(await page.evaluate(()=>navigator.onLine),false)
        assert.equal(await page.evaluate(()=>sessionStorage.getItem('fieldday:session')),null)
      } else {
        await page.locator('[data-account=desk]').click()
        await ready(page)
        await page.waitForFunction(()=>navigator.serviceWorker.controller!==null)
      }
      return page
    }
    async function queue(page,changes) {
      await action(page,'organize')
      await action(page,'editSession')
      await page.context().setOffline(true)
      await page.waitForSelector('#status[data-state=offline]')
      for (const [label,value] of Object.entries(changes)) await field(page,label).fill(value)
      await action(page,'saveOffline')
      await page.locator(part('queued')).waitFor()
      assert.equal(await field(page,'Location').isEditable(),false,'freeze an accepted command')
      const stored = await local(page)
      for (const value of Object.values(changes)) assert.ok(stored.includes(value))
      assert.doesNotMatch(stored,/Marin Chen|@example\.test|tickets|bearer|token/i)
      const token = await page.evaluate(()=>JSON.parse(sessionStorage.getItem('fieldday:session')).token)
      assert.ok(token && !stored.includes(token),'session secrets must stay out of durable storage')
    }
    async function reconnect(page) {
      await page.context().setOffline(false)
      await ready(page)
      await page.locator(part('applied')).waitFor()
    }
    // Confirm the actual persisted revision and one receipt per accepted
    // change, even if two idempotent results look identical in the browser.
    function check(version,fields,receipts=version-1) {
      const state = JSON.parse(fs.readFileSync(data,'utf8'))
      const event = state.events.find(s=>s.id===1)
      assert.equal(event.version,version)
      for (const [name,value] of Object.entries(fields)) assert.equal(event[name],value,name)
      assert.equal(Object.keys(state.receipts).length,receipts)
      assert.ok(Object.keys(state.receipts).every(key=>key.startsWith('Desk/')))
      return state
    }
    async function verify(page,title,place) {
      await page.reload()
      await ready(page)
      await page.locator(part('session')).filter({hasText:title}).filter({hasText:place}).waitFor()
      assert.equal(await page.locator(part('resume')).count(),0,'a settled draft resurfaced')
    }

    const laptop = await open('laptop')
    let phone = await open('phone')
    await queue(laptop,{'Session title':'Riverside sketch walk'})
    await queue(phone,{Location:'North pier'})
    assert.equal(commits.length,0)
    check(1,{place:'Eastbank Landing',title:'Riverfront photo walk'})
    // Launch a new browser process offline, without a user token. Reopening
    // the queued revision must require neither the server nor an old tab.
    await phone.context().close()
    phone = await open('phone',true)
    await phone.locator('#local-desk').click()
    await action(phone,'resume')
    await phone.locator(part('queued')).waitFor()
    assert.equal(await field(phone,'Location').inputValue(),'North pier')
    assert.equal(await field(phone,'Location').isEditable(),false)
    assert.equal(await phone.locator(part('guest')).count(),0)
    await reconnect(laptop)
    check(2,{title:'Riverside sketch walk',place:'Eastbank Landing'})
    await phone.context().setOffline(false)
    await phone.locator('#retry').click()
    await ready(phone)
    await phone.locator(part('session')).filter({hasText:'Riverside sketch walk'}).filter({hasText:'North pier'}).waitFor()
    check(3,{title:'Riverside sketch walk',place:'North pier'})
    await Promise.all([phone,laptop].map(page=>verify(page,'Riverside sketch walk','North pier')))
    console.log('A fresh offline process recovered the queue. Same-account devices merged independent edits automatically.')

    // Reverse reconnect order. Only the location changed on both devices.
    await queue(laptop,{Location:'City steps',Description:'Bring a notebook.'})
    await queue(phone,{Location:'South jetty','Session title':'Sunset river walk'})
    await reconnect(phone)
    await laptop.context().setOffline(false)
    await ready(laptop)
    await laptop.locator(part('conflict')).waitFor()
    await laptop.locator(part('queued')).waitFor({state:'detached'})
    let warning
    laptop.once('dialog',dialog=>{ warning=dialog.message(); return dialog.dismiss() })
    await laptop.locator('#logout').click()
    assert.match(warning,/remove.*unsynced changes/i)
    assert.match(await local(laptop),/City steps/)
    assert.equal(await laptop.locator(part('mine')).count(),1)
    assert.match(await laptop.locator(part('mine')).innerText(),/City steps/)
    assert.match(await laptop.locator(part('theirs')).innerText(),/South jetty/)
    assert.equal(await laptop.locator(part('merge')).isDisabled(),true)
    check(4,{place:'South jetty',title:'Sunset river walk'})
    await action(laptop,'mine')
    await action(laptop,'merge')
    assert.equal(await field(laptop,'Session title').inputValue(),'Sunset river walk')
    assert.equal(await field(laptop,'Location').inputValue(),'City steps')
    assert.equal(await field(laptop,'Description').inputValue(),'Bring a notebook.')
    check(4,{place:'South jetty'})
    await action(laptop,'publish')
    await laptop.locator(part('message')).filter({hasText:'updated'}).waitFor()
    check(5,{title:'Sunset river walk',place:'City steps',detail:'Bring a notebook.'})
    await Promise.all([phone,laptop].map(page=>verify(page,'Sunset river walk','City steps')))
    console.log('Reversing the order held competing locations for review and kept both independent fields.')

    // The first attempt never reaches the authority. The second commits
    // successfully but never returns to the app. Only a receipt can settle it.
    const start = commits.length
    await queue(phone,{Location:'Ferry terminal'})
    let attempts=0, status
    await phone.route('**/commit',async route=>{
      if (++attempts===2) status=(await route.fetch()).status()
      await route.abort('connectionreset')
    },{times:2})
    await reconnect(phone)
    assert.equal(status,200)
    assert.equal(commits.length,start+2,'do not resend a confirmed save')
    assert.deepEqual(commits[start],commits[start+1],'retain the exact request ID and payload')
    check(6,{place:'Ferry terminal'})
    await verify(phone,'Sunset river walk','Ferry terminal')
    assert.equal(commits.length,start+2)
    console.log('A dropped request retried unchanged. A dropped reply reconciled without a third delivery.')

    await queue(phone,{Location:'Private unsent venue'})
    phone.once('dialog',dialog=>dialog.accept())
    await phone.locator('#logout').click()
    await phone.locator('#welcome').waitFor()
    assert.doesNotMatch(await local(phone),/Private unsent venue/)
    assert.equal(await phone.evaluate(()=>sessionStorage.length),0)
    await phone.context().setOffline(false)
    for (const account of ['studio','desk']) {
      await phone.locator('[data-account='+account+']').click()
      await ready(phone)
      assert.equal(await phone.locator(part('resume')).count(),0)
      assert.doesNotMatch(await phone.locator('body').innerText(),/Private unsent venue/)
      await phone.locator('#logout').click()
    }
    check(6,{place:'Ferry terminal'})
    assert.equal(commits.length,start+2)
    console.log('Offline sign-out removed this device’s draft and pending save before either organizer signed in.')

    // Return to the first editor before reconnecting. The other session’s
    // later confirmation must not replace the first editor's receipt.
    const batch = commits.length
    await verify(laptop,'Sunset river walk','Ferry terminal')
    await queue(laptop,{Location:'Birdwatch point'})
    await action(laptop,'done')
    await laptop.locator(part('pick')).filter({hasText:'Botanical block printing'}).click()
    await action(laptop,'editSession')
    await field(laptop,'Location').fill('Print studio')
    await action(laptop,'saveOffline')
    await laptop.locator(part('queued')).waitFor()
    await action(laptop,'done')
    await laptop.locator(part('pick')).filter({hasText:'Sunset river walk'}).click()
    await action(laptop,'editSession')
    await laptop.locator(part('queued')).waitFor()
    assert.equal(await field(laptop,'Location').inputValue(),'Birdwatch point')
    assert.equal(commits.length,batch)
    await laptop.context().setOffline(false)
    await ready(laptop)
    await laptop.locator('#delivery').filter({hasText:'Changes synced'}).waitFor()
    const synced=check(7,{place:'Birdwatch point'},7)
    const second=synced.events.find(s=>s.id===2)
    assert.equal(second.version,2)
    assert.equal(second.place,'Print studio')
    assert.equal(commits.length,batch+2)
    await laptop.waitForResponse(r=>r.url()===url+'snapshot?after='+synced.cursor && r.status()===204)
    await laptop.locator(part('applied')).waitFor()
    assert.equal(await laptop.locator(part('conflict')).count(),0,'second receipt erased confirmation of first edit')
    assert.equal(await field(laptop,'Location').isEditable(),false)
    await verify(laptop,'Sunset river walk','Birdwatch point')
    console.log('Two queued sessions synced. The first editor kept its own confirmation after the second finished.')

    // A draft is durable even when the organizer has not asked to send it.
    await phone.locator('[data-account=desk]').click()
    await ready(phone)
    await action(phone,'organize')
    await action(phone,'editSession')
    await phone.context().setOffline(true)
    await phone.waitForSelector('#status[data-state=offline]')
    await field(phone,'Location').fill('Still choosing a venue')
    assert.match(await local(phone),/Still choosing a venue/)
    await phone.context().close()
    phone=await open('phone',true)
    await phone.locator('#local-desk').click()
    await action(phone,'resume')
    assert.equal(await field(phone,'Location').inputValue(),'Still choosing a venue')
    assert.equal(await field(phone,'Location').isEditable(),true)
    await phone.context().setOffline(false)
    await phone.locator('#retry').click()
    await ready(phone)
    await action(phone,'resume')
    await phone.locator(part('localDraft')).waitFor()
    assert.equal(await field(phone,'Location').inputValue(),'Still choosing a venue')
    assert.equal(commits.length,batch+2)
    console.log('Unqueued typing survived a browser restart and reauthentication without publishing.')

    const other=await phone.context().newPage()
    other.setDefaultTimeout(8500)
    other.on('pageerror',e=>errors.push(e.message))
    await other.goto(url)
    await other.locator('[data-account=desk]').click()
    await other.locator('#error').filter({hasText:'already editing'}).waitFor()
    assert.equal(await other.locator('#workspace').isVisible(),false)
    await other.close()
    assert.match(await local(phone),/Still choosing a venue/)
    assert.equal(await field(phone,'Location').inputValue(),'Still choosing a venue')
    await field(phone,'Location').fill('Still working')
    assert.match(await local(phone),/Still working/)
    assert.equal(commits.length,batch+2)
    check(7,{place:'Birdwatch point'},7)
    assert.deepEqual(errors,[])
    console.log('A second tab was denied the writer lock. The original tab kept its draft and could continue editing.')

    // No editor was open at shutdown. A cached public schedule must allow
    // starting an edit offline without reviving a login or guest list.
    await laptop.context().close()
    const cold=await open('laptop',true)
    await cold.locator('#local-desk').click()
    await cold.locator(part('deviceProgram')).waitFor()
    assert.equal(await cold.locator(part('resume')).count(),0)
    assert.equal(await cold.locator(part('guest')).count(),0)
    await cold.locator(part('resumeRow')).filter({hasText:'Sunset river walk'}).locator(part('editCached')).click()
    assert.equal(await field(cold,'Location').inputValue(),'Birdwatch point')
    // A full browser store must never report durable success or destroy the
    // only copy of the draft when reconnecting.
    await cold.evaluate(()=>{
      const write=Storage.prototype.setItem
      window.restore=()=>{Storage.prototype.setItem=write}
      Storage.prototype.setItem=function(key,data) {
        if (key.endsWith(':edits')) throw new DOMException('Full','QuotaExceededError')
        return write.call(this,key,data)
      }
    })
    await field(cold,'Location').fill('Swan trail')
    await cold.locator(part('volatile')).waitFor()
    assert.equal(await cold.locator(part('saveOffline')).count(),0)
    await cold.context().setOffline(false)
    await cold.locator('#retry').click()
    await cold.locator('#delivery').filter({hasText:'Copy your unsaved edits'}).waitFor()
    assert.equal(await field(cold,'Location').inputValue(),'Swan trail')
    await cold.evaluate(()=>window.restore())
    await field(cold,'Location').fill('Cove overlook')
    await action(cold,'saveOffline')
    await cold.locator(part('queued')).waitFor()
    check(7,{place:'Birdwatch point'},7)
    await cold.locator('#retry').click()
    await ready(cold)
    await cold.locator('#delivery').filter({hasText:'Changes synced'}).waitFor()
    check(8,{place:'Cove overlook'},8)
    assert.deepEqual(errors,[])
    console.log('Cold start allowed a new edit without cached tickets. Quota failure preserved the only copy until recovery.')

    // Even an offline create (id 0, version 0) must never land in a
    // different festival served from the same address after a restart.
    await phone.context().close()
    await action(cold,'organize')
    await action(cold,'create')
    await cold.context().setOffline(true)
    await cold.waitForSelector('#status[data-state=offline]')
    await field(cold,'Session title').fill('Twilight sketch club')
    await field(cold,'Location').fill('Gallery')
    await field(cold,'Description').fill('Bring pencils')
    await action(cold,'saveOffline')
    await cold.locator(part('queued')).waitFor()
    const original=check(8,{place:'Cove overlook'},8)
    const replacement=path.join(dir,'other.json')
    const beforeSwitch=commits.length
    await restart(replacement)
    await cold.context().setOffline(false)
    await cold.locator('#welcome').waitFor()
    await cold.locator('[data-account=desk]').click()
    await ready(cold)
    await cold.waitForResponse(r=>r.url().includes('/snapshot?') && r.status()===204)
    assert.equal(await cold.locator(part('resume')).count(),0)
    assert.equal(commits.length,beforeSwitch)
    const otherState=JSON.parse(fs.readFileSync(replacement,'utf8'))
    assert.notEqual(otherState.event,original.event)
    assert.equal(otherState.events.length,3)
    await cold.locator('#logout').click()
    await cold.locator('#welcome').waitFor()
    await restart(data)
    await cold.locator('[data-account=studio]').click()
    await ready(cold)
    await cold.waitForResponse(r=>r.url().includes('/snapshot?') && r.status()===204)
    assert.equal(await cold.locator(part('resume')).count(),0)
    assert.equal(commits.length,beforeSwitch)
    await cold.locator('#logout').click()
    await cold.locator('[data-account=desk]').click()
    await ready(cold)
    await cold.locator('#delivery').filter({hasText:'Changes synced'}).waitFor()
    assert.equal(commits.length,beforeSwitch+1)
    const restored=check(8,{place:'Cove overlook'},9)
    assert.equal(restored.event,original.event)
    assert.equal(restored.events.filter(event=>event.title==='Twilight sketch club').length,1)
    assert.deepEqual(errors,[])
    console.log('A server restart expired the session. Only the original event and organizer resumed the offline creation.')
  } catch (e) {
    console.error('Browser errors',errors,'commit attempts',commits.length)
    for (const context of devices) for (const page of context.pages()) {
      if (!page.isClosed()) console.error((await page.locator('body').innerText()).slice(0,460))
    }
    throw e
  } finally {
    await Promise.all([...devices].map(context=>context.close()))
    if (server.pid && server.exitCode===null && server.kill()) await once(server,'exit')
    fs.rmSync(dir,{recursive:true,force:true})
  }
})().catch(e=>{console.error(e);process.exitCode=1})
