// Run the CSS before activating any model, then resize without remounting.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildFixture } from './hydration-fixture.mjs'

const origin = 'https://jot.localhost'
export async function testLayouts(browser) {
  const style = name=>readFileSync(new URL(name,import.meta.url),'utf8')
  const theme = style('../citrilith/tokens.css')+style('../host/theme.css')
  for (const container of [false,true]) {
    const build = buildFixture('layout',['--shared-host',...container?['--container']:[]])
    const ctx = await browser.newContext({viewport:{width:1280,height:720},serviceWorkers:'block'})
    try {
      const page = await ctx.newPage()
      const errors=[], unexpected=[]
      page.on('pageerror',e=>errors.push(e.message))
      await ctx.route('**/*',route=>{
        const req=route.request(), u=new URL(req.url())
        if (u.origin===origin && req.method()==='GET' && !u.search) {
          if(u.pathname==='/') return route.fulfill({contentType:'text/html',body:
            '<!doctype html><meta charset="utf-8"><style>'+theme+build.css+
            'body{margin:0}#panel{width:390px}[data-part=defaults]{flex-direction:row;align-items:end;justify-content:center}</style>'+
            '<main id="panel">'+build.html+'</main>'})
          if(u.pathname==='/screen.wasm') return route.fulfill({body:build.wasm,contentType:'application/wasm'})
          if(build.host[u.pathname]) return route.fulfill({body:build.host[u.pathname],contentType:'text/javascript'})
          if(u.pathname==='/favicon.ico') return route.fulfill({status:204})
        }
        unexpected.push(u.pathname)
        return route.abort()
      })
      await page.goto(origin)
      await page.evaluate(()=>{
        window.checkNodes = [...document.querySelectorAll('main *')]
        window.measure = ()=>{
          const el = part=>document.querySelector('[data-part="'+part+'"]')
          const row=el('row'), style=getComputedStyle(row), implicit=getComputedStyle(el('defaults'))
          const grid=el('covers'), btn=getComputedStyle(el('action'))
          return {
            dir:style.flexDirection, gap:style.gap, align:style.alignItems, wrap:style.flexWrap,
            justify:style.justifyContent, pad:style.paddingLeft, size:getComputedStyle(row.firstElementChild).fontSize,
            implicit:[implicit.flexDirection,implicit.alignItems,implicit.justifyContent],
            fits:grid.scrollWidth<=grid.clientWidth,
            button:parseFloat(btn.flexBasis)/parseFloat(btn.fontSize),
            rowHeight:grid.firstElementChild.getBoundingClientRect().height,
            columns:[...grid.children].filter(c=>c.getBoundingClientRect().top===grid.firstElementChild.getBoundingClientRect().top).length,
            same:window.checkNodes.every(el=>el.isConnected),
          }
        }
      })
      const widths=[390,639.75,640,1023,1024,224,870]
      const read=async width=>{
        if (!container) await page.setViewportSize({width:Math.floor(width),height:720})
        return page.evaluate(async w=>{
          document.getElementById('panel').style.width=w+'px'
          await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
          return window.measure()
        },width)
      }
      const samples = []
      for (const width of widths) {
        const before=await read(width), large=width>=640, desktop=width>=1024
        assert.deepEqual(before,{
          dir:large?'row':'column',gap:desktop?'24px':large?'16px':'8px',
          align:large?'center':'stretch',wrap:desktop?'wrap':'nowrap',
          justify:large?'space-between':'start',pad:large?'16px':'8px',size:large?'18px':'14px',
          implicit:['row','end','center'],fits:true,rowHeight:44,button:desktop?7:0,columns:width>=496?3:width>=328?2:1,same:true,
        },'initial width '+width)
        samples.push(before)
      }
      await page.evaluate(async()=>{
        const {hydrateWhen,wasmScreen}=await import('/host/lazy.mjs')
        window.controller = hydrateWhen(document.querySelector('main'),wasmScreen('/screen.wasm'),{when:'now'})
        await window.controller.start()
      })
      for (const [i,width] of widths.entries()) assert.deepEqual(await read(width),samples[i],
        (container?'container':'viewport')+' after hydration at '+width)
      await page.evaluate(()=>controller.dispose())
      assert.deepEqual(errors,[])
      assert.deepEqual(unexpected,[])
    } finally { await ctx.close() }
  }
}
