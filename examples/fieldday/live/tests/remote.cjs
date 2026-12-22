// Run against a disposable, provisioned HTTPS event. No published changes.
// FIELDDAY_URL, FIELDDAY_PASSWORD (desk), optional FIELDDAY_GUEST_PASSWORD
// (mira) and optional FIELDDAY_SPKI for a single test certificate's public key.
const {chromium} = require('playwright')
const {randomUUID} = require('node:crypto')
const assert = require('node:assert/strict')

const {FIELDDAY_URL:url, FIELDDAY_PASSWORD:desk, FIELDDAY_GUEST_PASSWORD:mira,
       FIELDDAY_SPKI:spki, ...env} = process.env

;(async()=>{
  if (!url || !desk) throw Error('Set FIELDDAY_URL and FIELDDAY_PASSWORD')
  const {origin,protocol}=new URL(url)
  assert.ok(protocol==='https:' && [origin,origin+'/'].includes(url),'Use an HTTPS origin')
  if (spki) assert.ok(/^[A-Za-z0-9+/]{43}=$/.test(spki),'Expected one SHA256 SPKI in base64')
  const browser=await chromium.launch({headless:true,executablePath:env.CHROMIUM_PATH||undefined,
    env,args:spki ? ['--ignore-certificate-errors-spki-list='+spki] : []})
  try {
    const page=await browser.newPage({viewport:{width:390,height:844}})
    page.setDefaultTimeout(12000)
    const errors=[],secrets=[desk,mira].filter(Boolean)
    let logins=0
    page.on('pageerror',()=>errors.push('Uncaught page error'))
    page.on('request',request=>{
      const {origin:host,pathname,search}=new URL(request.url())
      if (host!==origin || pathname==='/trap' || pathname==='/commit') errors.push('Unexpected request')
      if (pathname==='/login') {
        logins++
        if (request.method()!=='POST' || search || !request.postDataJSON()?.password) errors.push('Unsafe login')
      }
      if (secrets.some(s=>request.url().includes(s))) errors.push('Credential in URL')
    })
    const item=name=>page.locator('[data-part="'+name+'"]')
    const password=page.locator('#password')
    const message=pattern=>page.locator('#error').filter({hasText:pattern}).waitFor()
    const storage=()=>page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]))
    async function checkSecrets() {
      const stored=await storage()
      assert.ok(!secrets.some(s=>stored.includes(s)),'Unexpected saved credential')
      assert.ok(!stored.includes('fieldday:session'),'Remote session must be memory-only')
      assert.ok(!await password.inputValue(),'The password field must be cleared')
      assert.equal((await page.context().cookies()).length,0)
    }
    async function submit(account,secret) {
      await page.locator('#account').fill(account)
      await password.fill(secret)
      await page.locator('#sign-in').click()
    }
    async function login(account,secret) {
      const loggedIn=page.waitForResponse(origin+'/login')
      await submit(account,secret)
      const response=await loggedIn
      assert.equal(response.status(),200,'Expected a successful login')
      const {token}=await response.json()
      secrets.push(token)
      await page.waitForSelector('#status[data-state=live]')
      await checkSecrets()
      return token
    }
    async function signedOut() {
      await password.waitFor()
      assert.equal(await page.locator('#app *').count(),0)
      assert.equal(await page.locator('#who').textContent(),'')
      assert.equal(await page.locator('#demo').isVisible(),false)
      assert.equal(await page.locator('#local-desk').isVisible(),false)
      await checkSecrets()
    }

    await page.route('**/auth-mode',r=>r.fulfill({json:{mode:'demo'}}),{times:1})
    await page.goto(origin)
    await page.locator('#check-access').waitFor()
    assert.equal(await password.count(),0)
    assert.equal(await page.locator('#demo').isVisible(),false)
    await page.locator('#check-access').click()
    await signedOut()
    assert.equal(await password.getAttribute('type'),'password')
    for (const [account,secret] of [['desk?',randomUUID()],['desk','short'],['desk','🔑'.repeat(129)]]) {
      await submit(account,secret)
      await message(/check your account/i)
      await checkSecrets()
    }
    assert.equal(logins,0,'Invalid input must not reach the service')
    await page.route('**/login',r=>r.fulfill({status:307,headers:{Location:'/trap'}}),{times:1})
    await submit('desk',randomUUID())
    await message(/could not sign in/i)
    await page.route('**/login',r=>r.fulfill({status:429}),{times:1})
    await submit('desk',randomUUID())
    await message(/too many/i)
    const denied=page.waitForResponse(origin+'/login')
    await submit('desk',randomUUID())
    assert.equal((await denied).status(),401)
    await message(/check your account/i)
    await signedOut()
    console.log('HTTPS rejected demo mode, invalid input, redirects and wrong credentials. Rate-limit feedback verified.')

    // The identity is otherwise valid. Reject the entire response instead
    // of guessing a missing duration or clamping an invalid server limit.
    for (const [expiresInSeconds,idleSeconds] of [
      [undefined,60],[3600,undefined],[0,1],[60,0],['60',20],[3600,1.5],
      [43201,1800],[43200,1801],[59,60]
    ]) {
      const invalid={id:'desk',name:'Organizer',organizer:true,token:'a'.repeat(48),
        event:'b'.repeat(48),expiresInSeconds,idleSeconds}
      await page.route('**/login',r=>r.fulfill({json:invalid}),{times:1})
      await page.route('**/logout',r=>r.fulfill({status:204}),{times:1})
      const revoke=page.waitForResponse(origin+'/logout')
      await submit('desk',randomUUID())
      assert.equal((await revoke).status(),204)
      await message(/could not sign in/i)
      await signedOut()
    }
    console.log('Missing, malformed or inconsistent session limits rejected before opening the workspace.')

    const token=await login('desk',desk)
    await item('organize').click()
    await item('editSession').click()
    await page.locator('#pause').click()
    await page.waitForSelector('#status[data-state=offline]')
    const draft='Pending check '+randomUUID().slice(0,8)
    const location=page.getByLabel('Location',{exact:true})
    await location.fill(draft)
    await item('offline').waitFor()
    await page.waitForFunction(value=>JSON.stringify(localStorage).includes(value),draft)
    const saved=await storage()
    assert.ok(saved.includes('fieldday:password:v1:desk:') && saved.includes(draft))
    await checkSecrets()
    // Revoke server-side while the tab is paused. A real 401 must unmount
    // the whole workspace, preserving only the organizer's unpublished draft.
    assert.equal(await page.evaluate(async token=>(await fetch('/logout',{
      method:'POST',headers:{Authorization:'Bearer '+token}
    })).status,token),204)
    await page.locator('#retry').click()
    await message(/session ended/i)
    await signedOut()
    await page.evaluate(()=>sessionStorage.setItem('fieldday:session',JSON.stringify({account:'desk',local:true})))
    await page.reload()
    await signedOut()
    assert.ok(!(await page.locator('body').innerText()).includes(draft))
    console.log('Revocation removed private UI. Reload ignored stored identity and required fresh credentials.')

    if (mira) {
      await login('mira',mira)
      assert.equal(await item('organize').count(),0)
      assert.equal(await item('resume').count(),0)
      await page.locator('#logout').click()
      await signedOut()
      console.log('Guest could not use organizer controls or resume organizer drafts.')
    }
    // Each mismatch arrives via a background poll after a real login. The
    // actual server must accept revocation and the private draft must survive.
    for (const identity of [{id:'studio',organizer:true},{id:'desk',organizer:false}]) {
      await login('desk',desk)
      await item('resume').waitFor()
      const revoke=page.waitForResponse(origin+'/logout')
      await page.route('**/snapshot?after=*',r=>r.fulfill({json:{cursor:2,value:identity}}),{times:1})
      assert.equal((await revoke).status(),204)
      await message(/access changed/i)
      await signedOut()
      assert.ok((await storage()).includes(draft))
    }
    console.log('A changed account or role during polling revoked the affected session and preserved its draft.')

    await login('desk',desk)
    await item('resume').click()
    assert.equal(await location.inputValue(),draft)
    let warning
    page.once('dialog',dialog=>{ warning=dialog.message(); return dialog.dismiss() })
    await page.locator('#logout').click()
    assert.match(warning,/remove.*drafts/i)
    assert.equal(await location.inputValue(),draft)
    assert.ok((await storage()).includes(draft))
    const logout=page.waitForResponse(origin+'/logout')
    page.once('dialog',dialog=>dialog.accept())
    await page.locator('#logout').click()
    assert.equal((await logout).status(),204)
    await signedOut()
    assert.ok(!(await storage()).includes(draft),'Sign-out left a draft behind')
    assert.deepEqual(errors,[])
    console.log('Organizer reauthenticated, recovered the draft and signed out. No credentials in browser storage.')

    // Advance only the browser clock. Even a successful poll 20 minutes
    // later must not keep an otherwise idle, unattended device signed in.
    await page.clock.install()
    const idleToken=await login('desk',desk)
    const passive=page.waitForResponse(r=>r.url().startsWith(origin+'/snapshot?after='))
    await page.clock.fastForward(20*60*1000)
    assert.ok((await passive).ok())
    await page.clock.fastForward(11*60*1000)
    await message(/session ended/i)
    await signedOut()
    // The test server still uses real time, so retire the idle test token.
    await page.evaluate(token=>fetch('/logout',{method:'POST',headers:{Authorization:'Bearer '+token}}),idleToken)
    assert.deepEqual(errors,[])
    console.log('Background polls did not extend the 30-minute idle limit.')
  } finally {
    await browser.close()
  }
})().catch(error=>{
  // Playwright can include typed secrets in its action logs.
  console.error(error.stack?.match(/remote\.cjs:\d+/)?.[0],String(error.message).split('\n')[0]
    .replaceAll(desk||'\0','[password]').replaceAll(mira||'\0','[password]').replace(/[a-f0-9]{48}/gi,'[token]'))
  process.exitCode=1
})
