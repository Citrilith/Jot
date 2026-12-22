// Real SwiftUI controls and a real browser, using an isolated event on loopback.
// Never boot a device, foreground Simulator.app or use the Mac keyboard.
const {chromium}=require('playwright')
const {spawn,execFileSync}=require('node:child_process')
const {once}=require('node:events')
const fs=require('node:fs')
const http=require('node:http')
const path=require('node:path')
const os=require('node:os')
const assert=require('node:assert/strict')
const id=process.env.IPHONE, bundle='com.citrilith.fieldday'
const build=process.env.FIELDDAY_BUILD || path.resolve(__dirname,'../build')
// A slow simulator bridge may finish a tap before its process exits.
// Give the helper time to exit without repeating a non-idempotent gesture.
const run=(cmd,args,env={})=>execFileSync(cmd,args,{encoding:'utf8',timeout:60000,env:{...process.env,...env}})
const sim=(op,...args)=>run('xcrun',['simctl',op,id,...args])
const axe=(...args)=>run(process.env.AXE || 'axe',[...args,'--udid',id])
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function describe() {
  const tree=JSON.parse(axe('describe-ui'))
  if (tree[0]?.AXLabel!=='Fieldday') return []
  const rows=[]
  function collect(n) {
    rows.push(n)
    for (const c of n.children||[]) collect(c)
  }
  tree.forEach(collect)
  return rows
}
const matches=(value,expected)=>expected instanceof RegExp?expected.test(value||''):value===expected
const button=label=>n=>n.type==='Button' && matches(n.AXLabel,label)
const field=name=>n=>n.type==='TextField' && n.AXLabel?.startsWith(name)
const text=label=>n=>matches(n.AXLabel,label)
async function wait(match,label,timeout=10500) {
  const end=Date.now()+timeout
  do {
    const node=describe().find(match)
    if (node) return node
    await sleep(180)
  } while(Date.now()<end)
  throw Error('Missing iOS control '+label)
}
async function tap(match,label) {
  for (let i=0;i<6;i++) {
    const node=await wait(match,label)
    const {x,y,width,height}=node.frame
    const cy=y+height/2
    const fixed=['Work offline','Reconnect','Organizer'].includes(label) || label==='Back to program'
    if (fixed || cy>116 && cy<807) {
      assert.notEqual(node.enabled,false,'Disabled iOS control '+label)
      axe('tap','-x',String(Math.round(x+width/2)),'-y',String(Math.round(cy)))
      await sleep(260)
      return
    }
    const up=cy>807
    axe('swipe','--start-x','190','--end-x','190','--start-y',up?'727':'215',
        '--end-y',up?'245':'700','--duration','0.5')
    await sleep(600)
  }
  throw Error('Cannot scroll to '+label)
}
const press=label=>tap(button(label),label)
const backToProgram=()=>tap(n=>n.type==='Button' && n.frame.x<50 && n.frame.y<110 &&
  (n.AXLabel==='Fieldday' || /\bback\b/i.test(n.AXLabel) || /backbutton/i.test(n.AXUniqueId)),'Back to program')
async function fill(name,value) {
  await tap(field(name),name)
  await sleep(280)
  axe('key-combo','--modifiers','227','--key','4')
  axe('type',value)
  await wait(n=>field(name)(n)&&n.AXValue===value,name+' = '+value,3200)
}
const shot=name=>{
  if (process.env.EVENT_QA) run('xcrun',['simctl','io',id,'screenshot',path.join(process.env.EVENT_QA,name+'.png')])
}
async function edit() {
  await press('Organizer')
  await wait(text('Booked, 2 / 12'),'booked count')
  await press('Edit session')
  await wait(field('Location'),'Location')
}
const part=(p,name)=>p.locator('[data-part="'+name+'"]')
const action=(p,name)=>part(p,name).click()

;(async()=>{
  const devices=JSON.parse(run('xcrun',['simctl','list','devices','--json'])).devices
  assert.ok(Object.values(devices).flat().some(d=>d.udid===id && d.state==='Booted' &&
    d.name.startsWith('Fieldday isolated ')), 'Set IPHONE to a booted, isolated Fieldday test simulator')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fieldday-apple-'))
  const data=path.join(dir,'event.json')
  const server=spawn(path.join(build,'fieldday-server'),['--site',path.join(build,'public'),'--port','0','--data',data],
    {stdio:['ignore','pipe','inherit']})
  const state=()=>JSON.parse(fs.readFileSync(data,'utf8'))
  const row=()=>state().events.find(e=>e.id===1)
  // Only the simulated app goes through this disposable loopback relay.
  // Browser failures are injected separately at the page's request boundary.
  let browser, web, relay, launched=false, cut=false, loseReply=false
  const writes=[]
  const errors=[]
  try {
    const url=await new Promise((resolve,reject)=>{
      server.stdout.once('data',chunk=>resolve(String(chunk).trim()))
      server.once('error',reject)
      server.once('exit',()=>reject(Error('Server stopped')))
    })
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/)
    relay=http.createServer((request,response)=>{
      if (cut || !/^\/(login|snapshot(\?after=\d+)?|commit|receipt|logout)$/.test(request.url)) {
        request.socket.destroy()
        return
      }
      const isWrite=request.url==='/commit'
      const forward=http.request(new URL(request.url,url),{
        method:request.method,headers:{...request.headers,host:new URL(url).host}
      },result=>{
        if (isWrite && loseReply && result.statusCode===200) {
          loseReply=false
          result.resume()
          response.destroy()
          return
        }
        response.writeHead(result.statusCode,result.headers)
        result.pipe(response)
      })
      forward.on('error',()=>response.destroy())
      if (isWrite) {
        let data=''
        request.on('data',chunk=>data+=chunk)
        request.on('end',()=>writes.push(JSON.parse(data).request))
      }
      request.pipe(forward)
    })
    relay.listen(0,'127.0.0.1')
    await once(relay,'listening')
    const port=String(relay.address().port)
    sim('install',process.env.JOT_APP || path.join(build,'ios-sim-app/JotApp.app'))
    async function launch() {
      run('xcrun',['simctl','launch','--terminate-running-process',id,bundle],
        {SIMCTL_CHILD_FIELDDAY_PORT:port})
      launched=true
      await sleep(1300)
      await wait(button('Organizer, Event desk'),'profile chooser')
    }
    await launch()
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined})
    const context=await browser.newContext()
    web=await context.newPage()
    web.setDefaultTimeout(9000)
    web.on('pageerror',e=>errors.push(e.message))
    web.on('request',r=>{if (/^http/.test(r.url()) && !r.url().startsWith(url)) errors.push('Nonlocal request')})
    await web.goto(url)
    await web.locator('[data-account=desk]').click()
    await web.waitForSelector('#status[data-state=live]')
    await press('Organizer, Event desk')
    await wait(text('Live'),'Live')
    await wait(text('Riverfront photo walk'),'shared program')
    shot('native-program')
    await edit()
    await press('Work offline')
    await fill('Location','Cedar Grove')
    await press('Save offline')
    await wait(text(/Saved offline/),'queued')
    shot('native-offline')
    const file=path.join(sim('get_app_container',bundle,'data').trim(),'Library','Application Support',
      'Fieldday-'+port,'fieldday-desk-'+state().event+'.json')
    const disk=()=>JSON.parse(fs.readFileSync(file,'utf8'))
    assert.equal(disk().queue.length,1)
    assert.doesNotMatch(JSON.stringify(disk()),/tickets|marin@example|bearer|token/i)
    sim('terminate',bundle)
    launched=false
    await action(web,'organize')
    await action(web,'editSession')
    const title = web.getByLabel('Session title',{exact:true})
    await title.selectText()
    const original = await title.elementHandle()
    await context.setOffline(true)
    await part(web,'offline').waitFor()
    assert.ok(await original.evaluate(field=>field.isConnected && document.activeElement===field &&
      field.selectionStart===0 && field.selectionEnd===field.value.length),'Offline notice interrupted editing')
    await web.keyboard.insertText('River sketches')
    assert.equal(await title.inputValue(),'River sketches')
    await action(web,'saveOffline')
    await part(web,'queued').waitFor()
    assert.equal(state().cursor,1)
    await context.setOffline(false)
    await part(web,'applied').waitFor()
    assert.equal(row().title,'River sketches')
    assert.equal(state().cursor,2)
    await launch()
    await press(/Open offline.*Organizer/)
    await wait(text(/1 pending change/),'restored script pending count')
    await press('Resume draft')
    assert.equal((await wait(field('Location'),'restored location')).AXValue,'Cedar Grove')
    assert.equal(state().cursor,2)
    await press('Reconnect')
    await wait(text(/server confirmed/),'server receipt')
    assert.equal(row().place,'Cedar Grove')
    assert.equal(row().title,'River sketches')
    assert.equal(state().cursor,3)
    assert.equal(disk().queue.length,0)
    await action(web,'done')
    await action(web,'program')
    await part(web,'session').filter({hasText:'River sketches'}).filter({hasText:'Cedar Grove'}).waitFor()
    console.log('iOS process restart + web first: independent edits converged, one receipt each.')
    await press('Return to organizer')
    await press('Edit session')
    await wait(field('Session title'),'editor')
    await fill('Session title','Morning Trail')
    await press('Work offline')
    await fill('Location','Apple Point')
    await press('Save offline')
    await wait(text(/Saved offline/),'queued')
    await action(web,'organize')
    await action(web,'editSession')
    await context.setOffline(true)
    await web.getByLabel('Location',{exact:true}).fill('Web Pier')
    await web.getByLabel('Description',{exact:true}).fill('Bring a pencil')
    await action(web,'saveOffline')
    await part(web,'queued').waitFor()
    assert.equal(state().cursor,3)
    await context.setOffline(false)
    await part(web,'applied').waitFor()
    await press('Reconnect')
    await wait(text('Review changes'),'review')
    await wait(text(/One field changed on both devices/),'iOS script overlap count')
    await wait(button(/My draft.*Apple Point/),'local option')
    await wait(button(/Published.*Web Pier/),'shared option')
    assert.equal((await wait(button('Apply to draft'),'apply')).enabled,false)
    assert.equal(state().cursor,4)
    assert.equal(row().place,'Web Pier')
    await press(/My draft.*Apple Point/)
    shot('native-review')
    await press('Apply to draft')
    await wait(n=>field('Description')(n)&&n.AXValue==='Bring a pencil','combined description')
    assert.equal(state().cursor,4)
    await press('Save changes')
    await wait(text('Session updated.'),'native manual publication')
    assert.equal(state().cursor,5)
    assert.equal(row().place,'Apple Point')
    assert.equal(row().title,'Morning Trail')
    assert.equal(row().detail,'Bring a pencil')
    await action(web,'done')
    await action(web,'program')
    await part(web,'session').filter({hasText:'Morning Trail'}).filter({hasText:'Apple Point'}).waitFor()
    console.log('Conflicting locations stopped on iOS for review. Selected location and both independent edits survived.')
    await press('Edit session')
    await press('Work offline')
    await fill('Location','East Beach')
    await press('Save offline')
    await wait(text(/Saved offline/),'queued')
    await action(web,'organize')
    await action(web,'editSession')
    await context.setOffline(true)
    await web.getByLabel('Location',{exact:true}).fill('West Beach')
    await action(web,'saveOffline')
    await press('Reconnect')
    await wait(text(/server confirmed/),'confirmation')
    await context.setOffline(false)
    await part(web,'conflict').waitFor()
    assert.match(await part(web,'reviewSummary').innerText(),/One field changed on both devices/)
    assert.equal(row().place,'East Beach')
    assert.equal(state().cursor,6)
    await action(web,'mine')
    await action(web,'merge')
    await action(web,'publish')
    await part(web,'message').filter({hasText:'updated'}).waitFor()
    await action(web,'program')
    await press('Return to organizer')
    await backToProgram()
    await wait(text('West Beach'),'published location from browser')
    assert.equal(state().cursor,7)
    assert.equal(Object.keys(state().receipts).length,6)
    assert.equal(disk().queue.length,0)
    assert.deepEqual(errors,[])
    shot('native-synced')
    if (process.env.EVENT_QA) await web.screenshot({path:path.join(process.env.EVENT_QA,'web-synced.png')})
    console.log('iOS first: web held the conflict, then the phone observed the browser resolution. Six receipts for six effects.')
    // Cut the actual connection mid-edit. Saving locally must work without
    // the pause switch. Once the server is back, drop the *accepted* reply.
    await edit()
    const previous=writes.length
    cut=true
    await wait(text('Offline'),'network cut')
    await fill('Location','Fern Park')
    await press('Save offline')
    await wait(text(/Saved offline/),'queued through outage')
    assert.equal(state().cursor,7)
    assert.equal(writes.length,previous)
    const request=disk().queue[0].request
    loseReply=true
    cut=false
    await wait(text(/server confirmed/),'recovered delivery',20000)
    assert.equal(loseReply,false)
    assert.equal(writes.length,previous+1)
    assert.equal(writes.at(-1).toLowerCase(),request.toLowerCase())
    assert.equal(disk().queue.length,0)
    assert.equal(row().place,'Fern Park')
    assert.equal(state().cursor,8)
    await part(web,'session').filter({hasText:'Fern Park'}).waitFor()
    console.log('Socket interruption: automatic reconnect verified the missing sync response without a duplicate POST.')

    // A manual save owns a separate runtime continuation. Confirm that
    // arriving late clears its notice too, without clearing unrelated edits.
    await press('Return to organizer')
    await press('Edit session')
    await fill('Location','Cedar Basin')
    loseReply=true
    await press('Save changes')
    await wait(text(/server confirmed/),'late manual receipt',15000)
    assert.equal(loseReply,false)
    assert.equal(state().cursor,9)
    assert.equal(writes.length,previous+2)
    assert.equal(Object.keys(state().receipts).length,8)
    assert.equal(disk().manual,undefined)
    assert.ok(!describe().some(n=>/uncertain|check the latest data|write-uncertain/i.test(n.AXLabel||'')))
    await part(web,'session').filter({hasText:'Cedar Basin'}).waitFor()
    assert.deepEqual(errors,[])
    console.log('A late manual save receipt cleared its own warning. The browser saw all eight effects exactly once.')

    // Both devices choose the same new value independently. A negative
    // receipt on iOS must still converge without posting a second change.
    const place='Juniper Landing'
    const version=row().version
    const nativePosts=writes.length
    const webPosts=[]
    web.on('request',r=>{
      if (r.url()===url+'commit') webPosts.push(r.postDataJSON().request)
    })
    await press('Return to organizer')
    await press('Edit session')
    await wait(n=>field('Location')(n)&&n.AXValue==='Cedar Basin','same starting location')
    await press('Work offline')
    await fill('Location',place)
    await press('Save offline')
    await wait(text(/Saved offline/),'matching native edit queued')
    assert.equal(disk().queue.length,1)
    const nativeRequest=disk().queue[0].request
    await action(web,'organize')
    await action(web,'editSession')
    const location=web.getByLabel('Location',{exact:true})
    assert.equal(await location.inputValue(),'Cedar Basin')
    await context.setOffline(true)
    await web.waitForSelector('#status[data-state=offline]')
    await location.fill(place)
    await action(web,'saveOffline')
    await part(web,'queued').waitFor()
    assert.equal(state().cursor,9)
    assert.equal(webPosts.length,0)
    await context.setOffline(false)
    await part(web,'applied').waitFor()
    assert.equal(webPosts.length,1)
    assert.notEqual(webPosts[0],nativeRequest)
    assert.equal(row().place,place)
    assert.equal(row().version,version+1)
    const published=state()
    assert.equal(published.cursor,10)
    assert.equal(Object.keys(published.receipts).length,9)
    assert.ok(Object.hasOwn(published.receipts,'Desk/'+webPosts[0]))
    await press('Reconnect')
    await wait(text(/server confirmed/),'matching edit already published')
    assert.ok(!describe().some(text('Review changes')))
    assert.equal(disk().queue.length,0)
    assert.equal(disk().drafts.length,0)
    await press('Return to organizer')
    await backToProgram()
    await wait(text(place),'matching location in native program')
    await action(web,'done')
    await action(web,'program')
    await part(web,'session').filter({hasText:'Morning Trail'}).filter({hasText:place}).waitFor()
    assert.equal(writes.length,nativePosts,'matching iOS edit must not POST /commit')
    assert.equal(webPosts.length,1)
    assert.deepEqual(state(),published,'second sync must leave the event and receipts untouched')
    assert.deepEqual(errors,[])
    console.log('Identical offline edits converged with one web commit, no iOS commit and nine receipts overall.')

    // The browser loses a manual save reply. While disconnected it cannot
    // see that iOS has already replaced that very field. The exact receipt
    // confirms the older save even though the latest location no longer matches.
    const firstPlace='Willow Wharf', latestPlace='Maple Point'
    await action(web,'organize')
    await action(web,'editSession')
    await location.fill(firstPlace)
    let manualBody, accepted
    await web.route('**/commit',async route=>{
      manualBody=route.request().postDataJSON()
      accepted=(await route.fetch()).status()
      await context.setOffline(true)
      // The app may already have aborted the request on the offline event.
      await route.abort('connectionreset').catch(()=>{})
    },{times:1})
    await action(web,'publish')
    await web.waitForSelector('#status[data-state=offline]')
    assert.equal(accepted,200)
    assert.equal(webPosts.length,2)
    assert.equal(webPosts[1],manualBody.request)
    assert.equal(state().cursor,11)
    assert.equal(row().place,firstPlace)
    await part(web,'confirming').waitFor()
    assert.equal(await part(web,'applied').count(),0)
    await wait(text(firstPlace),'unacknowledged web edit on iOS')
    await edit()
    assert.equal((await wait(field('Location'),'updated location')).AXValue,firstPlace)
    await fill('Location',latestPlace)
    await press('Save changes')
    await wait(text('Session updated.'),'newer native publication')
    const latest=state()
    assert.equal(latest.cursor,12)
    assert.equal(row().place,latestPlace)
    assert.equal(writes.length,nativePosts+1)
    assert.equal(Object.keys(latest.receipts).length,11)
    assert.ok(Object.hasOwn(latest.receipts,'Desk/'+manualBody.request))

    const [ack]=await Promise.all([
      web.waitForResponse(url+'receipt'),
      context.setOffline(false),
    ])
    assert.deepEqual(ack.request().postDataJSON(),manualBody)
    assert.deepEqual(await ack.json(),{applied:true,cursor:latest.cursor})
    await part(web,'applied').waitFor()
    assert.equal(await part(web,'confirming').count(),0)
    await web.waitForSelector('#status[data-state=live]')
    assert.equal(await web.locator('.jot-error').innerText(),'')
    assert.equal(await part(web,'conflict').count(),0)
    await action(web,'done')
    assert.equal(await part(web,'resume').count(),0)
    await action(web,'editSession')
    assert.equal(await location.inputValue(),latestPlace)
    assert.equal(await location.isEditable(),true)
    assert.equal(webPosts.length,2,'receipt recovery must never replay a manual commit')
    assert.deepEqual(state(),latest,'the newer iOS revision must survive browser recovery')
    assert.deepEqual(errors,[])
    console.log('Browser recovered a lost manual save reply after iOS replaced the same field. Eleven receipts for eleven changes.')
  } catch(error) {
    if (launched) {
      shot('native-error')
      console.error(describe().filter(n=>['Button','Heading','TextField','StaticText'].includes(n.type)
        && n.AXLabel && n.AXLabel.length>2).map(n=>[n.type,n.AXLabel,n.AXValue,n.enabled,Math.round(n.frame.y)]).slice(0,39))
    }
    console.error('browser',web ? (await web.locator('body').innerText()).slice(0,300) : 'not launched')
    throw error
  } finally {
    try {
      await browser?.close()
    } finally {
      try {
        if (launched) sim('terminate',bundle)
      } finally {
        relay?.close()
        relay?.closeAllConnections()
        if (server.pid && server.exitCode===null && server.kill()) await once(server,'exit')
        fs.rmSync(dir,{recursive:true,force:true})
      }
    }
  }
})().catch(e=>{console.error(e);process.exitCode=1})
