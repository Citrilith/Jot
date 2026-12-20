// Optional Playwright harness. A static document, two ES modules and no
// service traffic. Use a browser with WebGL2 enabled to check restoration.
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'

export async function testRenderers(browser) {
  const context = await browser.newContext({
    viewport:{width:390,height:844}, deviceScaleFactor:3,
    serviceWorkers:'block', reducedMotion:'reduce',
  })
  const page = await context.newPage()
  const failures = []
  page.on('pageerror',error=>failures.push(String(error)))
  const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}header,footer{height:120vh}section{width:100%;aspect-ratio:2/1}</style>
    <header></header><section><p data-part="poster">Terrain, still view</p></section><footer></footer>`
  try {
    await context.route('**/*',route=>{
      const request=route.request(), url=new URL(request.url())
      if (request.method()==='GET' && url.origin==='https://example.test') {
        if (url.pathname==='/') return route.fulfill({body:html,contentType:'text/html'})
        if (['/renderers.mjs','/canvas.mjs'].includes(url.pathname)) {
          const module = new URL('../host'+url.pathname,import.meta.url)
          return route.fulfill({body:readFileSync(module),contentType:'text/javascript'})
        }
      }
      failures.push('Unexpected request')
      return route.abort()
    })
    await page.goto('https://example.test/')
    for (const kind of ['2d','webgl2']) {
      await page.evaluate(async context=>{
        window.scrollTo(0,0)
        const {mountRenderer} = await import('/renderers.mjs')
        const {canvasRenderer} = await import('/canvas.mjs')
        const scene = document.querySelector('section')
        const state = window.testState = {draws:0,released:0,errors:[],sizes:[]}
        window.owner = mountRenderer(scene,canvasRenderer({
          context, label:'Terrain', props:{bright:'boolean'}, maxDpr:1.5,
          create(host) {
            state.original ??= host.canvas
            const gl=host.context
            return {
              frame({pixelWidth,pixelHeight}) {
                state.draws++
                state.sizes.push([pixelWidth,pixelHeight])
                if (context==='webgl2') {
                  gl.clearColor(host.props.bright ? 1 : 0,0,0,1)
                  gl.clear(gl.COLOR_BUFFER_BIT)
                  const pixel=new Uint8Array(4)
                  gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
                  state.value=pixel[0]
                } else {
                  gl.fillStyle=host.props.bright ? '#ff0000' : '#000000'
                  gl.fillRect(0,0,pixelWidth,pixelHeight)
                  state.value=gl.getImageData(0,0,1,1).data[0]
                }
                return true
              },
              dispose() { state.released++; state.aborted=host.signal.aborted },
            }
          },
        }),{props:{bright:false},onError:({error})=>state.errors.push(String(error))})
      },kind)
      const tick = () => page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
      await tick()
      assert.equal(await page.locator('canvas').count(),0)
      await page.locator('section').scrollIntoViewIfNeeded()
      await page.waitForFunction(()=>testState.draws || testState.errors.length)
      assert.deepEqual(await page.evaluate(()=>testState.errors),[])
      assert.deepEqual(await page.evaluate(()=>testState.sizes.at(-1)),[585,292])
      assert.equal(await page.evaluate(()=>testState.value),0)
      assert.ok(await page.locator('p').isHidden())
      await page.evaluate(()=>owner.update({bright:true}))
      await page.waitForFunction(()=>testState.value===255)
      const draws=await page.evaluate(()=>testState.draws)
      await tick()
      assert.equal(await page.evaluate(()=>testState.draws),draws)
      if (kind==='webgl2') {
        await page.evaluate(()=>{
          window.loss=testState.original.getContext('webgl2').getExtension('WEBGL_lose_context')
          if (!loss) throw new Error('Use a browser supporting WEBGL_lose_context.')
          loss.loseContext()
        })
        await page.waitForFunction(()=>testState.released===1 && !document.querySelector('p').hidden)
        await page.evaluate(()=>loss.restoreContext())
        await page.waitForFunction(before=>testState.draws>before && document.querySelector('p').hidden,draws)
        assert.ok(await page.evaluate(()=>testState.original===document.querySelector('canvas')))
      }
      await page.evaluate(()=>owner.dispose())
      assert.ok(await page.locator('p').isVisible())
      assert.equal(await page.locator('canvas').count(),0)
      assert.equal(await page.evaluate(()=>testState.released),kind==='webgl2' ? 2 : 1)
      assert.ok(await page.evaluate(()=>testState.aborted))
      assert.deepEqual(await page.evaluate(()=>testState.errors),[])
    }
    assert.deepEqual(failures,[])
  } finally { await context.close() }
}
