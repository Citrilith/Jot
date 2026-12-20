import { expect, it } from 'vitest'
import { compileExample, compileLocal } from '../../src/jotscript'
import { compileTemplate } from '../../src/v06'

const file = (body: string, script = '') => (script ? '>> script:\n' + script + '\n<< script\n' : '') +
  '>> document:\n' + body + '\n<< document'
const model = 'type Task = { id:Int, title:String }\nstate tasks:Task[]=[]\naction move(lane:String, task:Task) {}'
const layout = (tag: string, attrs: string) => '> ' + tag + ' [' + attrs + ']:\n< ' + tag
const zone = layout('card', 'aria.label="Done" on.drop=@move("Done")')
const cards = '~ for (&tasks as $task):\n' + layout('flex', 'drag=$task aria.label=$task.title') + '\n~<'

it('checks the drop action and drag type before loops run in both compilers', () => {
  const src = file(cards + '\n' + zone, model)
  const app = compileLocal(src)
  expect(app.diagnostics).toEqual([])
  expect(app.rust).toContain('"_drag"')
  expect(app.rust).toContain('"kind", ("Record_Task")')
  const demo = compileExample(src)
  expect(demo.diagnostics).toEqual([])
  expect(demo.program?.document).toMatchObject({children:[
    { children:[{_drag:{kind:'Record_Task',value:{$expr:{name:'task'}}}}] },
    { on:{drop:{kind:'Record_Task',action:'move',args:['Done']}} },
  ]})
})

it.each([
  [cards, 'No drop action accepts Task'],
  [zone, 'No drag source supplies Task'],
  [cards.replace('drag=$task','drag=$task.id') + '\n' + zone, 'No drop action accepts Int'],
  [cards + '\n' + zone.replace('@move("Done")','@move'), 'expects 2 arguments'],
  [cards + '\n' + zone.replace('@move("Done")','@nav.back'), 'final parameter'],
  [cards + '\n' + zone.replace('aria.label="Done"',''), 'destination'],
  [cards + '\n' + zone.replace('aria.label="Done"', 'aria.label=1'), 'String'],
  [cards + '\n' + zone.replace('on.drop', 'aria.hidden on.drop'), 'hidden'],
  [cards + '\n' + zone.replace('on.drop','on.press=@nav.back on.drop'), 'button inside'],
  [cards.replace('drag=', 'drag^tablet=') + '\n' + zone, 'breakpoint'],
  [layout('popover','label=" "'), 'label'],
  [layout('drawer','label="Options" edge=north'),'north'],
  [layout('dialog','label="Open" on.press=@nav.back'),'button inside'],
  [layout('popover','label="Open" aria.expanded=true'),'expanded'],
  [layout('disclosure','label="More" open=&tasks'),'Bool'],
])('refuses incompatible interaction %s', (markup, message) => {
  const src = file(markup, model)
  const invalid = compileLocal(src)
  expect(invalid.rust).toBeNull()
  expect(invalid.diagnostics.map(x=>x.message).join(' ')).toContain(message)
  expect(compileExample(src).program).toBeNull()
})

it.each(['drawer', 'dialog', 'popover', 'disclosure'])('supports accessible %s triggers only in local apps', tag => {
  const body = '> ' + tag + '.ghost [label="Open" title="More" size=sm]:\n> button [on.press=@go]: Save <\n< ' + tag
  expect(compileLocal(file(body, 'action go() {}')).diagnostics).toEqual([])
  expect(compileExample(file(body, 'action go() {}')).program).toBeTruthy()
  expect(compileTemplate(file(body)).diagnostics.map(x => x.code)).toContain('profile-mismatch')
})

it('checks child types on accordions and accepts keyed disclosures', () => {
  const body = '> accordion [multiple]:\n' + layout('disclosure', 'label="More" open') + '\n< accordion'
  expect(compileLocal(file(body)).diagnostics).toEqual([])
  expect(compileLocal(file(body.replaceAll('disclosure','popover'))).rust).toBeNull()
})

it('allows a custom label or actions slot but not an unknown, repeated or interactive trigger', () => {
  const trigger = '> slot.trigger:\n> text: Filters <\n< slot'
  const popup = (slot: string) => file('> popover [label="Pick"]:\n' + slot + '\n< popover')
  expect(compileLocal(popup(trigger)).diagnostics).toEqual([])
  for (const bad of [trigger.replace('trigger','actions'), trigger + '\n' + trigger, trigger.replace('> text:', '> button:')]) {
    expect(compileLocal(popup(bad)).diagnostics.map(d => d.code)).toContain('invalid-slot')
  }
  expect(compileLocal(file(trigger)).rust).toBeNull()
})

it('links a page binding and a typed final page argument', () => {
  const script = 'state page=1\naction go(name:String, index:Int) { page=index }'
  for (const input of ['bind=&page', 'value=&page on.change=@go("team")', 'bind=&page on.change=@go("team")']) {
    const src = file('!> pagination [pages=6 ' + input + ']',script)
    expect(compileLocal(src).diagnostics).toEqual([])
    expect(compileExample(src).program).not.toBeNull()
  }
})

it.each([1,2,3,7])('keeps a fixed window of %i in both targets', width=>{
  const src = file('!> pagination [pages=24 window=' + width + ' bind=&page]','state page=1')
  const app = compileLocal(src)
  expect(app.diagnostics).toEqual([])
  expect(app.rust).toContain('"window"')
  expect(compileExample(src).program?.document).toMatchObject({children:[{attrs:{window:width}}]})
})

it.each([
  'pages=24 window=0 bind=&page', 'pages=24 window=8 bind=&page', 'pages=24 window=1.5 bind=&page',
  'pages=24 window=&page bind=&page', 'pages=24 sm:window=1 bind=&page',
  'pages=0 bind=&page','pages=4 value=0 on.change=@show','pages=4 value=7 on.change=@show',
  'pages=&flag bind=&page','pages=4 bind=&flag','pages=4 value=1',
  'pages=4 bind=&page value=1','pages=4 bind=&page on.change=@noop',
  'pages=4 value=&page on.change=@bad','pages=4 bind=&page on.change=@show(1)',
])('rejects invalid pagination %s', attrs=>{
  const script = 'state page=1\nstate flag=true\naction show(index:Int) {}\naction bad(name:String) {}\naction noop() {}'
  expect(compileLocal(file('!> pagination [' + attrs + ']',script)).rust).toBeNull()
})

it('preserves tooltip headings, help, placement and delay without changing a press action', () => {
  const src=file('> button [tooltip="Only locally" tooltip.title=&name tooltip.delay=240ms tooltip.placement=start tooltip.help on.press=@save]: Pin <',
    'state name="Saved walks"\naction save() {}')
  const app=compileLocal(src)
  expect(app.diagnostics).toEqual([])
  expect(app.rust).toContain('"tooltip.title"')
  const preview=compileExample(src)
  expect(preview.diagnostics).toEqual([])
  expect(preview.program?.document).toMatchObject({children:[{attrs:{
    'tooltip':'Only locally','tooltip.help':true,'tooltip.delay':240,'tooltip.placement':'start',
  }}]})
})

it.each([
  'tooltip.help','tooltip.title="Hint"','tooltip.delay=0ms',
  'tooltip="Tip" tooltip.placement=right','tooltip="Tip" tooltip.delay=3',
  'tooltip="Tip" tooltip.title="  "','tooltip="Tip" tooltip.title=&count',
  'tooltip="Tip" tooltip.help=&flag','tooltip="Tip" tooltip.placement=&side',
  'tooltip="Tip" tooltip.delay=2147483648ms','tooltip="Tip" tooltip.delay=&count',
  'tooltip="Tip" tooltip.unknown="x"','tooltip="Tip" tooltip.delay=1s tooltip.delay=0ms',
])('rejects invalid tooltip configuration %s', attrs => {
  const src = file('> button [' + attrs + ']: Tip <','state count=5\nstate flag=true\nstate side="top"')
  expect(compileLocal(src).rust).toBeNull()
  expect(compileExample(src).program).toBeNull()
})

it('requires a current crumb, named tabs and valid notification timing', () => {
  for (const source of ['> breadcrumbs:\n> button: Last <\n< breadcrumbs',
    '> tabs:\n> tab [label="A" selected]: A <\n> tab [label="B" selected]: B <\n< tabs',
    '> tab [label="Orphan"]: Text <','> toast [duration=5]: Msg <','> button [tooltip=" "]: No <']) {
    expect(compileLocal(file(source)).rust, source).toBeNull()
  }
})

it.each([
  ['carousel.gallery', 'controls indicators', 'carousel', 'gallery'],
  ['carousel.spotlight', 'controls indicators', 'carousel', 'spotlight'],
  ['tabs.pills', 'aria.label="Packing"', 'tabs', 'pills'],
  ['tabs.underline', 'aria.label="Packing"', 'tabs', 'underline'],
  ['tabs.tiles', 'aria.label="Packing"', 'tabs', 'tiles'],
  ['accordion.cards', 'multiple', 'accordion', 'cards'],
  ['accordion.plain', 'multiple', 'accordion', 'plain'],
])('supports the %s layout in both compilers', (tag,attrs,base,variant) => {
  const src = file('> '+tag+' ['+attrs+']:\n< '+base)
  const result = compileExample(src)
  expect(result.diagnostics).toEqual([])
  expect(result.program?.document).toMatchObject({children:[{tag:base,variant}]})
  expect(compileLocal(src).rust).toContain('"'+variant+'"')
})

it('keeps the drawer trigger, placement, size and selection behavior independent', () => {
  const src = file('> drawer.primary [label="Filters" keepOpen edge=start presentation=floating width=328px cancel="Done"]:\n< drawer')
  const result = compileExample(src)
  expect(result.diagnostics).toEqual([])
  expect(result.program?.document).toMatchObject({children:[
    {tag:'drawer',variant:'primary',attrs:{keepOpen:true,edge:'start',presentation:'floating',width:328,cancel:'Done'}}
  ]})
  expect(compileLocal(src).rust).toBeTruthy()
})

it.each([
  '> drawer [label="Filters" presentation=full width=340px]:\n< drawer',
  '> drawer [label="Filters" presentation=unknown]:\n< drawer',
  '> drawer [label="Filters" keepOpen="yes"]:\n< drawer',
  '> drawer [label="Filters" width=0px]:\n< drawer',
  '> carousel.gallery [item-width=200px]:\n< carousel',
  '> tabs.pill:\n< tabs',
  '!> pagination.compact [pages=10 bind=&page window=2]',
])('rejects incompatible control settings in %s', body => {
  const src = file(body,'state page = 1')
  expect(compileExample(src).program).toBeNull()
  expect(compileLocal(src).rust).toBeNull()
})

it('makes image viewing an opt-in carousel behavior for all layouts', () => {
  for (const variant of ['slideshow','gallery','snap','spotlight','paged']) {
    const example = file(layout('carousel.'+variant,'fullscreen controls'))
    expect(compileExample(example).program?.document).toMatchObject({
      children:[{tag:'carousel',attrs:{fullscreen:true,controls:true}}]
    })
    expect(compileLocal(example).rust).toBeTruthy()
    expect(compileTemplate(example).render({},{targetIR:'0.5'}).ir).toBeNull()
  }
  for (const viewer of ['lightbox','full','filmstrip','details']) {
    const sample = file(layout('carousel.snap','viewer='+viewer))
    expect(compileExample(sample).program?.document).toMatchObject({
      children:[{tag:'carousel',attrs:{viewer}}]
    })
    expect(compileLocal(sample).rust).toBeTruthy()
    expect(compileTemplate(sample).render({},{targetIR:'0.5'}).ir).toBeNull()
  }
  const invalid = file(layout('carousel.gallery','viewer=unknown'))
  expect(compileExample(invalid).program).toBeNull()
  expect(compileLocal(invalid).rust).toBeNull()
  const wrong = file(layout('carousel.gallery','fullscreen="maybe"'))
  expect(compileExample(wrong).program).toBeNull()
  expect(compileLocal(wrong).rust).toBeNull()
  const images = file('> carousel.gallery [fullscreen]:\n  !> image [src="coast.jpg" alt="Sailboat"]\n< carousel')
  expect(compileLocal(images).rust).toBeTruthy()
  // The live editor remains offline even with the viewer enabled.
  expect(compileExample(images).program).toBeNull()
})
