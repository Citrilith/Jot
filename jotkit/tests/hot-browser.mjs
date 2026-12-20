// Live file edits against the actual native CLI. The only browser requests
// allowed are read-only loopback requests to the temporary development server.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const source = `>> script:
  state draft = "North"
  state clicks = 0
  action increment() { clicks += 1 }
<< script
>> document:
  > heading.1: Places &clicks <
  !> field [label="Place" bind=&draft]
  > button [on.press=@increment]: Add <
  > text: Reading &draft <
<< document
`

async function run(browser,target) {
  const dir = mkdtempSync(join(tmpdir(),'jot-hot-'))
  const entry = join(dir,'main.jot')
  const save = text=>writeFileSync(entry,text)
  save(source)
  writeFileSync(join(dir,'jotkit.json'),'{"edition":"0.6","profile":"local"}')
  const cargo = process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../cli/target',import.meta.url))
  const cli = process.env.JOT_BIN || resolve(cargo,'release',process.platform==='win32'?'jot.exe':'jot')
  const server = spawn(cli,['dev','main.jot','--target',target,'--offline','--port','0'],{cwd:dir,stdio:['ignore','pipe','pipe']})
  const ctx = await browser.newContext({viewport:{width:390,height:700},serviceWorkers:'block'})
  let log = ''
  server.stderr.on('data',data=>{log+=data})
  const errors=[],requests=[]
  const page=await ctx.newPage()
  page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(12000)
  try {
    const origin = await new Promise((ok,fail)=>{
      const timeout=setTimeout(()=>fail(new Error('Development server timeout.')),45000)
      timeout.unref()
      server.once('exit',()=>{clearTimeout(timeout);fail(new Error(log))})
      server.once('error',fail)
      server.stdout.on('data',data=>{
        const address=String(data).match(/http:\/\/127\.0\.0\.1:\d+/)
        if (address) {clearTimeout(timeout);ok(address[0])}
      })
    })
    await ctx.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url())
      if (url.pathname==='/favicon.ico') return route.fulfill({status:204})
      if (req.method()!=='GET' || url.origin!==origin || url.search || !['/','/_jot/status','/_jot/update'].includes(url.pathname)) {
        errors.push(req.method()+' '+url.pathname)
        return route.abort()
      }
      requests.push(url.pathname)
      return route.continue()
    })
    await page.goto(origin)
    const button = page.getByRole('button',{name:'Add',exact:true})
    const field = page.getByRole('textbox')
    const issue = page.locator('pre[role=alert]')
    await button.click()
    await field.fill('Local-only draft')
    await page.evaluate(()=>{
      window.firstInput = document.querySelector('input')
      window.firstButton = document.querySelector('button')
      firstInput.setSelectionRange(2,8,'backward')
    })
    const edited=source.replace('Places','Visits').replace('clicks += 1','clicks += 2')
    save(edited)
    await page.getByText('Visits 1',{exact:true}).waitFor()
    assert.deepEqual(await page.evaluate(()=>[
      firstInput===document.activeElement,firstInput===document.querySelector('input'),
      firstInput.value,firstInput.selectionStart,firstInput.selectionEnd,firstInput.selectionDirection,
      firstButton===document.querySelector('button'),localStorage.length,sessionStorage.length,
    ]),[true,true,'Local-only draft',2,8,'backward',true,0,0])
    await button.click()
    assert.equal(await page.locator('h1').innerText(),'Visits 3')
    save(edited.replace('@increment','@missing'))
    await issue.filter({hasText:'missing'}).waitFor()
    await page.evaluate(()=>firstButton.click())
    assert.equal(await page.locator('h1').innerText(),'Visits 5')
    save(edited.replace('Visits','Repaired'))
    await page.getByText('Repaired 5',{exact:true}).waitFor()
    await issue.waitFor({state:'hidden'})
    save(source.replaceAll('clicks','count'))
    await issue.filter({hasText:'state changed'}).waitFor()
    await page.evaluate(()=>firstButton.click())
    assert.equal(await page.locator('h1').innerText(),'Repaired 7')
    save(edited.replace('Visits','Recovered'))
    await page.getByText('Recovered 7',{exact:true}).waitFor()
    assert.equal(await field.inputValue(),'Local-only draft')
    assert.equal(requests.filter(r=>r==='/').length,1)
    assert.ok(requests.includes('/_jot/update'))
    assert.deepEqual(errors,[])
  } catch (e) {
    const info=await page.locator('body').innerText({timeout:500}).catch(()=>'')
    throw new Error([target,log.slice(-900),errors.join('\n'),info.slice(-400),e.message].join('\n'),{cause:e})
  } finally {
    await ctx.close()
    if (server.exitCode===null && !server.signalCode && server.pid) {
      const stopped=once(server,'exit')
      server.kill('SIGINT')
      await stopped
    }
    rmSync(dir,{recursive:true,force:true})
  }
}

export async function testHot(browser) {
  for (const target of ['preview','web']) await run(browser,target)
}
