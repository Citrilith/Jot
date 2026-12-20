import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export async function testAuto(browser) {
  const temp = mkdtempSync(join(tmpdir(), 'jot-auto-'))
  const target = process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../cli/target',import.meta.url))
  const cli = process.env.JOT_BIN || resolve(target,'release',process.platform==='win32'?'jot.exe':'jot')
  const origin = 'https://jot.localhost'
  try {
    for (const name of ['gallery','home','note']) {
      const file = fileURLToPath(new URL('./hydration/'+name+'.jot',import.meta.url))
      const out = join(temp,name)
      execFileSync(cli,['build',file,'--target','auto','--release','--offline','--report','-o',out])
      const html = readFileSync(join(out,'index.html'),'utf8')
      const plan = JSON.parse(readFileSync(join(out,'bundle.json'),'utf8')).selection
      assert.equal(plan.mode, name==='gallery'?'html':'hydrate')
      for (const [width,enabled] of [[390,false],[390,true],[1280,true]]) {
        const ctx = await browser.newContext({viewport:{width,height:810},javaScriptEnabled:enabled,serviceWorkers:'block'})
        try {
          const errors = [], page = await ctx.newPage()
          page.on('pageerror',e=>errors.push(e.message))
          page.setDefaultTimeout(6000)
          await ctx.route('**/*',route=>{
            const req = route.request()
            if (req.method()==='GET' && req.url()===origin+'/') return route.fulfill({body:html,contentType:'text/html'})
            if (req.url()===origin+'/favicon.ico') return route.fulfill({status:204})
            errors.push(req.method()+' '+req.url())
            return route.abort()
          })
          await page.goto(origin+(name==='home'?'/#projects':'/'))
          if (name==='gallery') {
            await page.locator('summary').click()
            assert.ok(await page.locator('details[open]').count())
            assert.equal(await page.locator('a').first().getAttribute('href'),'/coast.webp')
            assert.equal(await page.locator('script').count(),0)
          } else if (name==='home') {
            const select = page.getByRole('button',{name:'Games'})
            assert.equal(await page.locator('article').count(),2)
            assert.equal(await select.isEnabled(),enabled)
            if (enabled) {
              await select.click()
              assert.equal(await page.locator('article').count(),1)
              assert.equal(await page.locator('article a').getAttribute('href'),'/puzzle')
            }
          } else {
            const save = page.getByRole('button',{name:'Save'})
            await page.locator('textarea').fill('A note')
            assert.equal(await save.isEnabled(),enabled)
            if (enabled) {
              await save.click()
              await page.getByText('Saves 1',{exact:true}).waitFor()
              assert.equal(await page.locator('textarea').inputValue(),'A note')
            }
          }
          assert.deepEqual(errors,[])
        } finally { await ctx.close() }
      }
    }
  } finally { rmSync(temp,{recursive:true,force:true}) }
}
