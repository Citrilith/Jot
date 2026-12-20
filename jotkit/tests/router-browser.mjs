// Exercise real location/history behavior and the initial native fragment.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildFixture } from './hydration-fixture.mjs'

const origin = 'https://jot.localhost'
const file = name=>fileURLToPath(new URL(name,import.meta.url))
export async function testRouter(browser) {
  const input = file('./hydration/route-props.json')
  const build = buildFixture('route',['--shared-host','--props',input,'--page-meta',file('./hydration/route-meta.json')])
  const note = buildFixture('route-note',['--props',input])
  build.host['/host/router.mjs'] = readFileSync(file('../host/router.mjs'))
  for (const width of [390,1280]) {
    const ctx=await browser.newContext({viewport:{width,height:680},serviceWorkers:'block'})
    try {
      const page = await ctx.newPage()
      const errors=[],unexpected=[]
      page.on('pageerror',e=>errors.push(e.message))
      await ctx.route('**/*',route=>{
        const req=route.request(),u=new URL(req.url())
        if (u.origin===origin && req.method()==='GET') {
          if (u.pathname==='/guides/clouds') return route.fulfill({contentType:'text/html',body:
            '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">'+build.head+
            '<style>body{margin:0}header{min-height:130px}main>a{display:block;width:fit-content}#notes{margin-top:960px;min-height:1200px}</style></head>'+
            '<body><div id="app">'+build.html+'</div></body></html>'})
          if (u.pathname==='/guides/note') return route.fulfill({contentType:'text/html',body:
            '<!doctype html><meta charset="utf-8"><div id="app">'+note.html+'</div>'})
          if (u.pathname==='/note.wasm') return route.fulfill({body:note.wasm,contentType:'application/wasm'})
          if (u.pathname==='/screen.wasm') return route.fulfill({body:build.wasm,contentType:'application/wasm'})
          if (build.host[u.pathname]) return route.fulfill({body:build.host[u.pathname],contentType:'text/javascript'})
          if (u.pathname==='/favicon.ico') return route.fulfill({status:204})
        }
        unexpected.push(req.url())
        return route.abort()
      })
      await page.goto(origin+'/guides/clouds#notes')
      await page.waitForFunction(()=>scrollY>800)
      assert.equal(await page.title(),'Clouds & coastlines | Field notes')
      assert.equal(await page.getByRole('link',{name:'Read about tides'}).getAttribute('href'),'/guides/tides?edition=2#story')
      assert.equal(await page.locator('button').isDisabled(),true)
      const startup=await page.evaluate(async props=>{
        const root=document.querySelector('#app'), nodes=[...root.querySelectorAll('*')]
        const read = root.querySelector('#notes a')
        read.focus({preventScroll:true})
        const y=scrollY
        const {hydrateWhen,wasmScreen}=await import('/host/lazy.mjs')
        const {attachRouter}=await import('/host/router.mjs')
        window.host=hydrateWhen(root,wasmScreen('/screen.wasm'),{when:'now',options:{props}})
        const app=await host.start()
        window.loads=[]
        window.originalMenu=root.querySelector('button')
        window.router=attachRouter(root,{
          routes:[{path:'/guides',name:'guides',children:[{path:':slug',name:'guide'}]}],app,
          load({params,url}) {
            loads.push(url.pathname+url.search)
            if(params.slug==='clouds') return {props,meta:{title:'Clouds & coastlines | Field notes',canonical:url.origin+url.pathname,image:url.origin+'/clouds.jpg'}}
            const title=(params.slug || 'Guides')+' '+(url.searchParams.get('edition')||'1')
            return {props:{...props,title,page:params.slug||'index'},meta:{title,lang:'en-US',canonical:url.origin+url.pathname}}
          },
          onError(e){throw e},
        })
        return {nodes:nodes.every(el=>el.isConnected),focus:read===document.activeElement,scroll:y===scrollY,loads:loads.length,enabled:!originalMenu.disabled}
      },JSON.parse(readFileSync(input,'utf8')))
      assert.deepEqual(startup,{nodes:true,focus:true,scroll:true,loads:0,enabled:true})
      await page.locator('button').click()
      await page.getByRole('link',{name:'Jump to notes'}).click()
      await page.waitForFunction(()=>scrollY>800)
      const previousY=await page.evaluate(()=>scrollY)
      await page.getByRole('link',{name:'Read about tides'}).click()
      await page.waitForFunction(()=>location.pathname==='/guides/tides')
      const tide=()=>page.evaluate(()=>({
        focus:document.activeElement.id,top:Math.abs(document.querySelector('#story').getBoundingClientRect().top)<2,
        canonical:document.querySelector('[rel=canonical]').href,image:!!document.querySelector('[property="og:image"]'),
        menu:originalMenu===document.querySelector('button') && originalMenu.textContent==='Close',title:document.title,
        address:location.pathname+location.search+location.hash,
        anchor:document.querySelectorAll('main>a')[1].href,
      }))
      const expected={focus:'story',top:true,canonical:origin+'/guides/tides',image:false,menu:true,title:'tides 2',anchor:origin+'/guides/tides?edition=2#notes',address:'/guides/tides?edition=2#story'}
      assert.deepEqual(await tide(),expected)
      await page.goBack()
      await page.waitForFunction(()=>document.title.startsWith('Clouds'))
      assert.deepEqual(await page.evaluate(()=>({
        focus:document.activeElement.href,y:scrollY,header:originalMenu.isConnected,lang:document.documentElement.lang,
      })),{focus:origin+'/guides/tides?edition=2#story',y:previousY,header:true,lang:'en-GB'})
      await page.goForward()
      await page.waitForFunction(()=>document.title==='tides 2')
      assert.deepEqual(await tide(),expected)
      await page.getByRole('link',{name:'Next guide'}).click()
      await page.waitForFunction(()=>document.title==='stars 1')
      assert.deepEqual(await page.evaluate(()=>[scrollY,document.activeElement.tagName,loads]),[0,'MAIN',
        ['/guides/tides?edition=2','/guides/clouds','/guides/tides?edition=2','/guides/stars']])
      assert.equal(await page.evaluate(()=>{router.dispose();host.dispose();return history.scrollRestoration}),'auto')
      await page.goto(origin+'/guides/note')
      const textarea=page.getByLabel('Note',{exact:true})
      await textarea.fill('Local draft')
      assert.deepEqual(await page.evaluate(async props=>{
        const field=document.querySelector('textarea')
        field.setSelectionRange(2,6,'backward')
        const {hydrateWhen,wasmScreen}=await import('/host/lazy.mjs')
        const host=hydrateWhen(document.querySelector('#app'),wasmScreen('/note.wasm'),{when:'now',options:{props}})
        const app=await host.start()
        const result=[app.value.revision,document.activeElement===field,field.selectionStart,field.selectionEnd,field.selectionDirection,
          document.querySelector('[data-part=draft]').textContent,document.querySelector('[data-part=count]').textContent]
        host.dispose()
        return result
      },JSON.parse(readFileSync(input,'utf8'))),[2,true,2,6,'backward','Local draft','Saves 0'])
      assert.deepEqual(errors,[])
      assert.deepEqual(unexpected,[])
    } finally {await ctx.close()}
  }
}
