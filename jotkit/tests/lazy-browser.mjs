// Pass a Playwright browser. Everything, including Wasm, comes from local
// fixtures. No live submission or navigation leaves this browser context.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildFixture } from './hydration-fixture.mjs'

const origin = 'https://jot.localhost'
export async function testLazy(browser, bundled = false) {
  const pieces = {
    home:buildFixture('home',bundled ? ['--shared-host'] : []),
    note:buildFixture('note',['--field-scope','entry']),
  }
  for (const width of [390,1280]) {
    const ctx = await browser.newContext({viewport:{width,height:750},serviceWorkers:'block'})
    try { await visit(ctx,pieces) } finally { await ctx.close() }
  }
}

async function visit(ctx,pieces) {
  const requests = [], unexpected = [], exceptions = []
  const page = await ctx.newPage()
  page.setDefaultTimeout(6000)
  page.on('pageerror',e=>exceptions.push(e.message))
  let allow
  const gate = new Promise(resolve=>{allow=resolve})
  await ctx.route('**/*',async route=>{
    const req = route.request(), url = new URL(req.url()), path = url.pathname
    if (url.origin !== origin || req.method() !== 'GET' || url.search) {
      unexpected.push(req.method())
      return route.abort()
    }
    requests.push(path)
    if(path === '/') return route.fulfill({contentType:'text/html',body:
      '<!doctype html><meta charset=utf-8><title>Two sections</title>' +
      '<div id=home>' + pieces.home.html + '</div><div style="height:2000px"></div>' +
      '<aside id=note>' + pieces.note.html + '</aside><div style="height:800px"></div>'})
    if(path === '/home.wasm' || path === '/note.wasm') {
      if (path === '/note.wasm') {
        if (requests.filter(p=>p===path).length === 1) return route.fulfill({status:503})
        await gate
      }
      return route.fulfill({contentType:'application/wasm',body:pieces[path.slice(1,-5)].wasm})
    }
    if(/^\/host\/[a-z-]+\.mjs$/.test(path)) {
      const body = pieces.home.host ? pieces.home.host[path] : readFileSync(new URL('..'+path,import.meta.url))
      if (!body) { unexpected.push(path); return route.abort() }
      return route.fulfill({body,contentType:'text/javascript'})
    }
    if (path !== '/favicon.ico') unexpected.push(path)
    return route.fulfill({status:204})
  })
  await page.goto(origin+'/#projects')
  await page.evaluate(async()=>{
    const {hydrateWhen,wasmScreen} = await import('/host/lazy.mjs')
    const home = document.querySelector('#home'), note = document.querySelector('#note')
    window.nodes = [...document.querySelectorAll('#home *,#note *')]
    window.H = hydrateWhen(home,wasmScreen('/home.wasm'),{when:'interaction'})
    window.N = hydrateWhen(note,wasmScreen('/note.wasm'),{when:'visible',rootMargin:'0px'})
  })
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
  assert.deepEqual(requests.filter(p=>p.endsWith('.mjs')||p.endsWith('.wasm')),['/host/lazy.mjs'])
  assert.equal(new URL(page.url()).hash,'#projects')
  await page.locator('#home summary').first().click()
  await page.waitForFunction(()=>H.state==='ready')
  assert.equal(await page.locator('#home details').first().evaluate(el=>el.open),true)
  assert.equal(requests.filter(p=>p==='/home.wasm').length,1)
  assert.equal(requests.filter(p=>p==='/note.wasm').length,0)
  assert.ok(await page.evaluate(()=>nodes.every(n=>n.isConnected)))
  await page.locator('#home [data-part=filters] button').last().click()
  assert.equal(await page.locator('#home article').count(),1)
  const note = page.locator('#note')
  await note.scrollIntoViewIfNeeded()
  await page.waitForFunction(()=>N.state==='failed')
  const editor = note.getByLabel('Note',{exact:true})
  await editor.fill('A private draft')
  await note.locator('summary').click()
  await editor.focus()
  await page.evaluate(()=>{
    window.scrollBefore = scrollY
    window.draft = document.activeElement
    draft.setSelectionRange(1,6,'backward')
    window.ready = N.start()
  })
  assert.equal(await note.locator('button').isDisabled(),true)
  allow()
  await page.evaluate(async()=>{await ready})
  assert.ok(await page.evaluate(()=>document.activeElement===draft && draft.selectionStart===1 &&
    draft.selectionEnd===6 && draft.selectionDirection==='backward' && Math.abs(scrollBefore-scrollY)<=1))
  assert.equal(await note.locator('details').evaluate(el=>el.open),true)
  assert.equal(await note.locator('[data-part=draft]').textContent(),'A private draft')
  assert.equal(await note.locator('[data-part=count]').textContent(),'Saves 0')
  await note.locator('button').click()
  assert.equal(await note.locator('[data-part=count]').textContent(),'Saves 1')
  assert.equal(requests.filter(p=>p==='/note.wasm').length,2)
  for (const path of ['/host/dom.mjs','/host/wasm.mjs']) assert.equal(requests.filter(p=>p===path).length,1)
  assert.deepEqual(unexpected,[])
  assert.deepEqual(exceptions,[])
  await page.evaluate(()=>{H.dispose();N.dispose()})
}
