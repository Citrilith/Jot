// node tests/sessions.cjs after build.py. Uses only a temporary loopback
// event, random logins, a pinned test certificate and an isolated browser.
const {chromium} = require('playwright')
const assert = require('node:assert/strict')
const {spawn,execFileSync} = require('node:child_process')
const {randomUUID,createHash,X509Certificate} = require('node:crypto')
const {once} = require('node:events')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

const views = process.argv.includes('--views')
const build = path.resolve(__dirname,'../build')
const bin = process.env.FIELDDAY_SERVER || path.join(build,'fieldday-server')
const site = process.env.FIELDDAY_SITE || path.join(build,'public')
const accounts={desk:randomUUID(),mira:randomUUID()}
const key='fieldday:remember:v1'
const marker=page=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key)
const live=page=>page.waitForSelector('#status[data-state=live]')
const signedOut=page=>page.waitForSelector('#password')
const item=(page,name)=>page.locator('[data-part="'+name+'"]')

async function run() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fieldday-sessions-'))
  const file=name=>path.join(dir,name)
  let context,server
  async function stop() {
    if (context) await context.close()
    context=undefined
    if (server && server.exitCode===null) {
      const exit=once(server,'exit')
      server.kill()
      await exit
    }
    server=undefined
  }
  try {
    fs.chmodSync(dir,0o700)
    execFileSync(bin,['provision','--auth-file',file('accounts')],{input:JSON.stringify(accounts)})
    fs.writeFileSync(file('openssl.cnf'),'[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=IP:127.0.0.1\n')
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
      '-config',file('openssl.cnf'),'-subj','/CN=127.0.0.1','-keyout',file('key'),'-out',file('cert')],{stdio:'ignore'})
    fs.chmodSync(file('key'),0o600)
    const publicKey=new X509Certificate(fs.readFileSync(file('cert'))).publicKey
    const pin=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('base64')
    const probe=net.createServer().listen(0,'127.0.0.1')
    await once(probe,'listening')
    const host='127.0.0.1:'+probe.address().port
    const origin='https://'+host
    await new Promise(resolve=>probe.close(resolve))
    const errors=[],secrets=Object.values(accounts)
    let logins=0,resumes=0
    async function open(enabled=true) {
      server=spawn(bin,['--site',site,'--listen',host,'--origin',origin,'--tls-cert',file('cert'),
        '--tls-key',file('key'),'--auth-file',file('accounts'),'--data',file('state'),
        ...(views ? ['--views',path.join(__dirname,'../views'),'--confirm-layouts'] : []),
        ...(enabled ? ['--session-file',file('sessions')] : [])],{stdio:['ignore','pipe','inherit']})
      const url=await new Promise((resolve,reject)=>{
        server.stdout.once('data',data=>resolve(String(data).trim()))
        server.on('error',reject)
        server.on('exit',()=>reject(Error('Loopback service stopped')))
      })
      assert.equal(url,origin+'/')
      context=await chromium.launchPersistentContext(file('profile'),{headless:true,
        executablePath:process.env.CHROMIUM_PATH||undefined,viewport:{width:390,height:844},
        args:['--ignore-certificate-errors-spki-list='+pin]})
      context.setDefaultTimeout(10000)
      context.on('weberror',()=>errors.push('Page error'))
      context.on('request',req=>{
        const {origin:base,pathname,search}=new URL(req.url())
        if (base!==origin || pathname==='/commit' || secrets.some(s=>req.url().includes(s))) errors.push('Unsafe request')
        if (pathname==='/login') logins++
        if (pathname==='/session/resume') resumes++
        if (pathname.startsWith('/session/')) {
          const headers=req.headers()
          if (req.method()!=='POST' || search || headers.authorization ||
              headers['x-jotwire-session']!=='browser-v1' ||
              Object.keys(req.postDataJSON()).sort().join()!=='account,event,sessionId') errors.push('Unsafe session exchange')
        }
      })
      return context.pages()[0] || context.newPage()
    }
    async function login(page,account) {
      await signedOut(page)
      const optIn=page.locator('#remember')
      assert.ok(!await optIn.isChecked())
      await page.locator('#account').fill(account)
      await page.locator('#password').fill(accounts[account])
      await optIn.check()
      const response=page.waitForResponse(origin+'/login')
      await page.locator('#sign-in').click()
      const reply=await (await response).json()
      secrets.push(reply.token)
      await live(page)
      return reply
    }
    async function check(page,reply) {
      assert.equal(reply.resumeToken,undefined)
      const {id:account,event,sessionId,resumeSeconds}=reply
      assert.ok(Number.isSafeInteger(resumeSeconds) && resumeSeconds>0 && resumeSeconds<=2592000)
      assert.deepEqual(await marker(page),{account,event,sessionId})
      const cookies=await context.cookies()
      assert.equal(cookies.length,1)
      const [cookie]=cookies
      assert.ok(cookie.httpOnly && cookie.secure && cookie.sameSite==='Strict' && cookie.path==='/session' &&
        cookie.expires>Date.now()/1000)
      secrets.push(cookie.value)
      const stored=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.cookie]))
      assert.ok(!secrets.some(s=>stored.includes(s)),'Credential persisted in page storage')
      assert.equal(await page.locator('#password').inputValue(),'')
    }

    let page=await open()
    await page.goto(origin)
    const initial=await login(page,'desk')
    await check(page,initial)
    await item(page,'organize').click()
    await item(page,'editSession').click()
    await page.locator('#pause').click()
    const draft='Test '+randomUUID().slice(0,8)
    await page.getByLabel('Location',{exact:true}).fill(draft)
    await page.waitForFunction(text=>JSON.stringify(localStorage).includes(text),draft)
    await stop()
    page=await open()
    const resuming=page.waitForResponse(origin+'/session/resume')
    await page.goto(origin)
    const restored=await (await resuming).json()
    secrets.push(restored.token)
    await live(page)
    assert.ok(initial.token!==restored.token && initial.sessionId===restored.sessionId)
    assert.equal(logins,1)
    await item(page,'resume').waitFor()
    await check(page,restored)
    console.log('Restarted browser and server. Fresh access restored the organizer and draft without another login.')

    await page.route('**/session/resume',r=>r.fulfill({status:503}),{times:1})
    await page.reload()
    await page.locator('#error').filter({hasText:/check your connection/i}).waitFor()
    assert.ok((await marker(page))?.sessionId===initial.sessionId)
    assert.equal(await page.locator('#app *').count(),0)
    await page.locator('#resume-session').click()
    await live(page)
    await item(page,'resume').waitFor()
    const old=await context.newPage()
    const delayed=new Promise(resolve=>old.route('**/session/resume',resolve,{times:1}))
    await old.goto(origin)
    const pending=await delayed
    const revoked=page.waitForResponse(origin+'/session/forget')
    page.once('dialog',d=>d.accept())
    await page.locator('#logout').click()
    assert.equal((await revoked).status(),204)
    await signedOut(page)
    assert.equal(await marker(page),null)
    const replacement=await login(page,'mira')
    await pending.fulfill({status:401})
    await old.locator('#resume-session').filter({hasText:'mira'}).waitFor()
    await check(page,replacement)
    await old.close()
    await page.clock.install()
    await page.reload()
    await live(page)
    assert.equal(await item(page,'organize').count(),0)
    assert.ok(!await page.evaluate(text=>JSON.stringify(localStorage).includes(text),draft))
    console.log('A transient outage retained the draft. A stale tab’s late 401 preserved the new login.')

    // An unattended open workspace must still expire. Only a fresh launch
    // or an explicit action should exchange the saved login for new access.
    const beforeIdle=resumes
    await page.clock.fastForward(31*60*1000)
    await page.locator('#error').filter({hasText:/session ended/i}).waitFor()
    assert.equal(await page.locator('#app *').count(),0)
    assert.equal(resumes,beforeIdle)
    await page.locator('#resume-session').click()
    await live(page)
    assert.equal(resumes,beforeIdle+1)
    console.log('Idle timeout retired the workspace without renewing until the guest chose Continue.')

    const second=await context.newPage()
    await second.goto(origin)
    await live(second)
    const confirmed=second.waitForResponse(origin+'/session/forget')
    await second.locator('#logout').click()
    assert.equal((await confirmed).status(),204)
    await signedOut(page)
    assert.equal(await marker(page),null)
    assert.equal(await page.locator('#app *').count(),0)
    await second.close()
    await login(page,'mira')
    await context.clearCookies()
    await page.reload()
    await signedOut(page)
    assert.equal(await marker(page),null)
    console.log('Logout closed both tabs. A marker without its cookie could not restore an account.')

    await login(page,'mira')
    await context.setOffline(true)
    await page.locator('#logout').click()
    await signedOut(page)
    assert.equal(await marker(page),null)
    await context.setOffline(false)
    const before=resumes
    await page.reload()
    await signedOut(page)
    assert.equal(resumes,before)
    await stop()
    page=await open(false)
    await page.goto(origin)
    const legacy=await login(page,'mira')
    assert.equal(legacy.sessionId,undefined)
    assert.equal(await marker(page),null)
    await page.locator('#delivery').filter({hasText:/saved sign-in unavailable/i}).waitFor()
    await page.reload()
    await signedOut(page)
    assert.deepEqual(errors,[])
    console.log('Offline logout prevented automatic resume. A service without persistence kept access in memory.')
    if (views) {
      const login='form[action="/desk/login"]'
      const logout='form[action="/desk/logout"]'
      await page.goto(origin+'/desk')
      assert.equal(await page.locator(login+' [name=remember]').count(),0)
      await stop()
      page=await open()
      await page.goto(origin+'/desk')
      const box=page.locator(login+' [name=remember]')
      assert.equal(await box.isChecked(),false)
      await page.locator(login+' [name=account]').selectOption('mira')
      await page.locator(login+' [name=password]').fill(accounts.mira)
      await box.check()
      await page.locator(login+' button').click()
      await page.locator(logout).waitFor()
      const before=await page.locator(logout+' [name=csrf]').inputValue()
      const cookies=(await context.cookies()).filter(c=>c.path==='/desk')
      assert.equal(cookies.length,2)
      assert.ok(cookies.every(c=>c.secure && c.httpOnly && c.sameSite==='Strict'))
      await stop()
      page=await open()
      await page.goto(origin+'/desk')
      await page.locator(logout).waitFor()
      assert.notEqual(await page.locator(logout+' [name=csrf]').inputValue(),before)
      assert.equal(await marker(page),null)
      await page.locator(logout+' button').click()
      await page.locator(login).waitFor()
      await page.reload()
      await page.locator(login).waitFor()
      assert.equal((await context.cookies()).filter(c=>c.path==='/desk').length,0)
      assert.deepEqual(errors,[])
      console.log('The script-free desk resumed after restart, replaced the form token and stayed signed out after logout.')
    }
  } finally {
    await stop()
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
run().catch(error=>{
  // Browser action traces can include filled inputs. Never print those or
  // response objects, even for a disposable test account.
  console.error(error.stack?.match(/sessions\.cjs:\d+/)?.[0],String(error.message).split('\n')[0]
    .replaceAll(accounts.desk,'[password]').replaceAll(accounts.mira,'[password]').replace(/[a-f0-9]{48}/gi,'[token]'))
  process.exitCode=1
})
