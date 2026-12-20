import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { captureScreens } from '../tools/visual.mjs'

const origin = 'https://jot.localhost'
const frame = (page,id) => page.frameLocator('#'+id+' iframe').frameLocator('iframe')
const add = f => f.getByRole('button',{name:'Add Honey'})
const total = async f => (await f.locator('[aria-live="polite"][data-variant="lead"]').innerText()).replace(/\s+/g,' ')

async function exercise(browser, preview, width, dpr, colorScheme) {
  const context = await browser.newContext({viewport:{width,height:910},deviceScaleFactor:dpr,hasTouch:width<=390,colorScheme})
  try {
    const page = await context.newPage(), errors = []
    page.setDefaultTimeout(10000)
    page.on('pageerror',error=>errors.push(error.message))
    await context.route('**/*',route=>{
      if (route.request().url() === origin+'/') return route.fulfill({body:preview,contentType:'text/html'})
      if (route.request().url() === origin+'/favicon.ico') return route.fulfill({status:204})
      errors.push(route.request().url())
      return route.abort()
    })
    await page.goto(origin)
    const light = frame(page,'light'), dark = frame(page,'dark')
    for (const [pane,theme] of [[light,'light'],[dark,'dark']]) {
      await add(pane).scrollIntoViewIfNeeded()
      assert.deepEqual(await pane.locator('html').evaluate(el=>{
        let blocked=false
        try { localStorage.setItem('test','must fail') } catch { blocked=true }
        return [innerWidth,innerHeight,el.dataset.theme,blocked,el.scrollWidth]
      }),[390,760,theme,true,390])
      assert.match(await total(pane),/2 items.*11\.50/)
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width)
    // Click the physical point shown by the scaled preview. Cross-origin
    // frame locators can report unscaled boxes under display emulation.
    const box = await page.locator('#dark .surface').evaluate(el=>{
      el.scrollIntoView({block:'center'})
      return el.getBoundingClientRect().toJSON()
    })
    const [x,y] = await add(dark).evaluate(el=>{
      const r=el.getBoundingClientRect()
      return [(r.x+r.width/2)/innerWidth,(r.y+r.height/2)/innerHeight]
    })
    const point = [box.x+x*box.width,box.y+y*box.height]
    if (width<=390) await page.touchscreen.tap(...point)
    else await page.mouse.click(...point)
    await dark.getByText(/3 items/).waitFor()
    assert.match(await total(dark),/3 items.*19\.50/)
    assert.match(await total(light),/2 items.*11\.50/)
    await page.locator('[data-view="light"]').click()
    assert.equal(await page.locator('#dark').isVisible(),false)
    await page.locator('[data-width="1280"]').click()
    const size = async (pane,w) => {
      await pane.locator('body').evaluate((_,w)=> new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Width '+innerWidth+' instead of '+w)),2000)
        const check=()=>{ if (innerWidth===w) {clearTimeout(timer);resolve()} else requestAnimationFrame(check) }
        check()
      }),w)
    }
    await size(light,1280)
    await page.locator('#width').fill('639')
    await page.locator('#width').press('Enter')
    await page.locator('[data-view="both"]').click()
    await size(light,639)
    await size(dark,639)
    assert.match(await total(dark),/3 items/)
    await page.locator('#reset').click()
    await dark.getByText(/2 items/).waitFor()
    await size(dark,639)
    assert.match(await total(dark),/2 items.*11\.50/)
    assert.deepEqual(errors,[])
  } finally { await context.close() }
}

export async function testPreviews(browser) {
  const dir = mkdtempSync(join(tmpdir(),'jot-previews-'))
  try {
    const target = process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../cli/target',import.meta.url))
    const cli = process.env.JOT_BIN || resolve(target,'release',process.platform==='win32'?'jot.exe':'jot')
    const run = args=>execFileSync(cli,args,{cwd:dir,stdio:'pipe'})
    run(['init','market','--example','market'])
    run(['build','market','--target','web','--release','--offline','--prerender','--previews','-o','out'])
    const read = file=>readFileSync(join(dir,'out',file),'utf8')
    // Use the physical density for pointer tests. Overriding it in a
    // cross-process iframe can shift the Chromium protocol's hit coordinates.
    const probe = await browser.newPage({viewport:null})
    const physical = await probe.evaluate(()=>devicePixelRatio)
    await probe.close()
    for (const [width,dpr,theme] of [[320,physical,'dark'],[1280,physical,'light']]) {
      await exercise(browser,read('previews.html'),width,dpr,theme)
    }
    const html = read('index.html'), baseline = join(dir,'reference'), sizes = [[390,760],[1280,800]]
    const beforeCapture = page => page.getByRole('button',{name:'Add Honey'}).click()
    const capture = options=>captureScreens(browser,{html,sizes,beforeCapture,...options})
    assert.equal((await capture({output:baseline})).length,4)
    const match = await capture({output:join(dir,'match'),baseline})
    assert.deepEqual(match.map(entry=>entry.changed),[0,0,0,0])
    await assert.rejects(capture({output:baseline,baseline}),{code:'EEXIST'})
    await assert.rejects(capture({output:join(dir,'different'),baseline,sizes:[sizes[0]],beforeCapture:async(page,{theme})=>{
      await beforeCapture(page)
      if (theme==='dark') await page.addStyleTag({content:'h1{color:magenta!important}'})
    }}),/390x760-dark\.png — [1-9]\d* pixels changed/)
    const differences = JSON.parse(readFileSync(join(dir,'different','results.json'),'utf8'))
    assert.equal(differences[0].changed,0)
    assert.ok(differences[1].changed>10)
  } finally { rmSync(dir,{recursive:true,force:true}) }
}
