// Validate both the portable checkout and the opt-in local font build.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const origin = new URL(process.argv[2]).origin
assert.equal(new URL(origin).hostname,'127.0.0.1')

async function main() {
  const css = await (await fetch(origin+'/style.css')).text()
  const branded = css.includes('Citrilith Text')
  if (process.env.CITRUSCON_FONTS) assert.ok(branded, 'Rebuild with CITRUSCON_FONTS set')
  assert.equal((await fetch(origin+'/fonts/unknown.ttf')).status,404)
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH || undefined})
  try {
    const page = await browser.newPage({reducedMotion:'reduce'})
    const fonts = new Set()
    page.on('response', res => {
      if (res.request().resourceType() === 'font') fonts.add(res.url())
    })
    for (const width of [320,390,768,1280]) {
      await page.setViewportSize({width,height:900})
      for (const query of ['','?page=expo&booth=A02']) {
        await page.goto(origin+'/desk'+query)
        const data = await page.evaluate(async () => {
          await document.fonts.ready
          const font = sel => getComputedStyle(document.querySelector(sel)).fontFamily.split(',')[0].replaceAll('"','')
          return {
            text:font('body'), brand:font('.brand'), title:font('main h1'), link:font('.tabs a'),
            short:document.documentElement.scrollWidth<=innerWidth,
            loaded:[...document.fonts].filter(f=>f.status==='loaded').map(f=>f.family.replaceAll('"',''))
          }
        })
        assert.ok(data.short, 'Page overflows at '+width+'px '+query)
        if (branded) {
          assert.equal(data.text,'Citrilith Text')
          assert.equal(data.brand,'Citrilith Orbit')
          assert.equal(data.title,query ? 'Citrilith Vale Display' : 'Citrilith Orbit')
          assert.equal(data.link,'Citrilith Sprint')
          for (const family of [data.text,data.brand,data.title,data.link]) {
            assert.ok(data.loaded.includes(family),'Missing face '+family)
          }
        }
      }
    }
    const expected = branded ? ['text','sprint','orbit','vale'].map(face=>origin+'/fonts/'+face+'.ttf') : []
    assert.deepEqual(fonts,new Set(expected))
    console.log('PASS '+(branded?'Citrilith variable fonts':'System font fallback')+' and responsive layout at 320, 390, 768 and 1280px.')
  } finally { await browser.close() }
}
main().catch(error=>{console.error(error);process.exitCode=1})
