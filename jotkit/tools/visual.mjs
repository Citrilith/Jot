// Optional developer tooling. A normal Jot build never imports Playwright.
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const origin = 'https://jot.localhost'
const defaultSizes = [[320,640],[390,760],[768,960],[1280,800]]

// Decode in a separate blank page. PNG encoders can produce different bytes
// for the same pixels. A size change is a failure in its own right.
async function difference(browser, current, expected) {
  if (current.equals(expected)) return 0
  const page = await browser.newPage()
  try {
    return await page.evaluate(async pair => {
      const [a,b] = await Promise.all(pair.map(data => createImageBitmap(
        new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))],{type:'image/png'})
      )))
      if (a.width !== b.width || a.height !== b.height) return 'size'
      const canvas = document.createElement('canvas')
      canvas.width = a.width
      canvas.height = a.height
      const ctx = canvas.getContext('2d',{willReadFrequently:true})
      const [x,y] = [a,b].map(img => {
        ctx.clearRect(0,0,a.width,a.height)
        ctx.drawImage(img,0,0)
        return new Uint32Array(ctx.getImageData(0,0,a.width,a.height).data.buffer)
      })
      let count = 0
      for (let i=0; i<x.length; i++) if (x[i] !== y[i]) count++
      return count
    }, [current.toString('base64'),expected.toString('base64')])
  } finally { await page.close() }
}

// Supply only local fixtures. The default denies every subrequest, including
// same-origin network traffic. Asset callbacks return Playwright fulfill options.
export async function captureScreens(browser, {
  html, output, baseline, sizes = defaultSizes, beforeCapture, asset, preserveHover = false
}) {
  if (typeof html !== 'string' || !html.includes('<html ')) throw Error('Expected a standalone Jot index.html')
  if (!Array.isArray(sizes) || !sizes.length || sizes.some(pair => !Array.isArray(pair) ||
      pair.length !== 2 || !pair.every(n => Number.isInteger(n) && n >= 1 && n <= 4096))) {
    throw Error('Provide viewport sizes as [width, height] pairs between 1 and 4096')
  }
  // An existing directory, even an empty one, is never overwritten.
  mkdirSync(output)
  const cases = [], failures = []
  for (const [width,height] of sizes) for (const theme of ['light','dark']) {
    const name = width+'x'+height+'-'+theme+'.png'
    const context = await browser.newContext({
      viewport:{width,height},deviceScaleFactor:1,colorScheme:theme,
      reducedMotion:'reduce',locale:'en-US',timezoneId:'UTC',serviceWorkers:'block'
    })
    try {
      const page = await context.newPage(), errors = []
      page.on('pageerror',error=>errors.push(error.message))
      await context.route('**/*', async route=>{
        const request = route.request(), url = new URL(request.url())
        if (url.origin === origin && request.method() === 'GET') {
          if (url.pathname === '/' && request.isNavigationRequest()) {
            return route.fulfill({contentType:'text/html',body:html.replace('<html ','<html data-theme="'+theme+'" ')})
          }
          if (url.pathname === '/favicon.ico') return route.fulfill({status:204})
          if (asset) {
            const response = await asset(url)
            if (response) return route.fulfill(response)
          }
        }
        errors.push('Blocked '+request.method()+' '+url.origin+url.pathname)
        return route.abort()
      })
      await context.routeWebSocket('**/*', socket => {
        errors.push('Blocked a WebSocket')
        void socket.close()
      })
      await page.goto(origin)
      await beforeCapture?.(page,{width,height,theme})
      // A click may leave the pointer over a control. Park it before capture
      // unless the scenario is specifically exercising a hover style.
      if (!preserveHover) await page.mouse.move(0,0)
      const issue = await page.evaluate(async () => {
        await document.fonts.ready
        await Promise.all([...document.images].filter(i=>i.loading!=='lazy' || i.getBoundingClientRect().top<innerHeight).map(i=>i.decode()))
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
        return document.getElementById('notice')?.textContent ||
          (document.documentElement.scrollWidth > innerWidth ? 'Horizontal overflow' : '')
      })
      if (issue) errors.push(issue)
      const current = await page.screenshot({fullPage:true,animations:'disabled',caret:'hide',scale:'css'})
      writeFileSync(join(output,name),current,{flag:'wx'})
      let changed
      if (baseline) {
        const expected = readFileSync(join(baseline,name))
        changed = await difference(browser,current,expected)
        if (changed) errors.push(changed === 'size' ? 'Image dimensions changed' : changed+' pixels changed')
      }
      cases.push({name,changed,errors})
      for (const message of errors) failures.push(name+' — '+message)
    } finally { await context.close() }
  }
  writeFileSync(join(output,'results.json'),JSON.stringify(cases,null,2)+'\n',{flag:'wx'})
  if (failures.length) throw Error(failures.join('\n'))
  return cases
}

async function run() {
  const [file,output,baseline,...extra] = process.argv.slice(2)
  if (!file || !output || extra.length) throw Error('Usage: node visual.mjs index.html new-folder [reference-folder]')
  const { chromium } = createRequire(import.meta.url)('playwright')
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH})
  try {
    const cases = await captureScreens(browser,{html:readFileSync(file,'utf8'),output,baseline})
    console.log(cases.length+' screenshots '+(baseline?'matched':'captured')+' in '+resolve(output))
  } finally { await browser.close() }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  run().catch(error => {console.error(error.message);process.exitCode=1})
}
