import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildFixture } from './hydration-fixture.mjs'

const origin='https://jot.localhost'
export async function testImages(browser) {
  const file=fileURLToPath(new URL('./hydration/images.json',import.meta.url))
  const images=JSON.parse(readFileSync(file,'utf8'))
  const build=buildFixture('photos',['--shared-host','--images',file])
  for(const [width,dpr,expected] of [[390,1,400],[390,2,800],[390,3,1200],[1280,1,800],[1280,2,1600]]) {
    const ctx=await browser.newContext({viewport:{width,height:780},deviceScaleFactor:dpr,serviceWorkers:'block'})
    try {
      const page=await ctx.newPage(), errors=[], hits=[]
      page.on('pageerror',e=>errors.push(e.message))
      await ctx.route('**/*',route=>{
        const req=route.request(),url=new URL(req.url())
        if (url.origin===origin && req.method()==='GET') {
          if (url.pathname==='/') return route.fulfill({contentType:'text/html',body:
            '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'+
            '<style>body{margin:0}img{max-width:100%}</style>'+
            '<div id="root">'+build.html+'</div>'})
          if (url.pathname==='/screen.wasm') return route.fulfill({body:build.wasm,contentType:'application/wasm'})
          if (build.host[url.pathname]) return route.fulfill({body:build.host[url.pathname],contentType:'text/javascript'})
          if (url.pathname==='/favicon.ico') return route.fulfill({status:204})
          if (url.pathname.endsWith('.svg')) {
            hits.push(url.pathname+url.search)
            return route.fulfill({contentType:'image/svg+xml',body:
              '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><path fill="#21626a" d="M0 0h800v450H0z"/></svg>'})
          }
        }
        errors.push(req.url())
        return route.abort()
      })
      await page.goto(origin)
      const src=images['/coast.svg'].sources.find(x=>x.width===expected).src
      const before=await page.evaluate(async()=>{
        window.image=document.querySelector('img')
        await image.decode()
        return [image.currentSrc,image.getBoundingClientRect().width,Math.round(image.getBoundingClientRect().height)]
      })
      assert.deepEqual(before,[origin+src,Math.min(800,width),Math.round(Math.min(800,width)*9/16)])
      assert.deepEqual(hits,[src])
      const after=await page.evaluate(async images=>{
        const {hydrateWhen,wasmScreen}=await import('/host/lazy.mjs')
        window.host=hydrateWhen(document.querySelector('#root'),wasmScreen('/screen.wasm'),{when:'now',options:{images}})
        const writes=[]
        const observer=new MutationObserver(changes=>writes.push(...changes.map(x=>x.attributeName)))
        observer.observe(image,{attributes:true,attributeFilter:['src','srcset','sizes']})
        const app=await host.start()
        app.resize()
        await image.decode()
        await new Promise(requestAnimationFrame)
        observer.disconnect()
        return [image.isConnected,image.currentSrc,writes]
      },images)
      assert.deepEqual(after,[true,origin+src,[]])
      assert.deepEqual(hits,[src])
      await page.getByRole('button',{name:'Change photo'}).click()
      const changed=await page.evaluate(async()=>{
        await image.decode()
        return [image.isConnected,image.currentSrc,image.hasAttribute('srcset'),image.hasAttribute('sizes')]
      })
      assert.deepEqual(changed,[true,origin+'/harbor.svg',false,false])
      assert.deepEqual(hits,[src,'/harbor.svg'])
      await page.evaluate(()=>host.dispose())
      assert.deepEqual(errors,[])
    } finally {await ctx.close()}
  }
}
