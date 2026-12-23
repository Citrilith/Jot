import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { checkModule, compileExample, compileLocal, type ModuleOptions } from '../../src/jotscript'
import { compileTemplate } from '../../src/v06'
import { compileTemplate as old } from '../../src/v05'
import { formatJot } from '../../src/tooling/format'
import { outline } from '../../src/tooling/symbols'
import { compileProjectFile, resolveProject, scriptSettings } from '../../src/project'

const api = {
  module:'app/api', service:'api', lifetime:'session',
  types: { User:{name:'String',id:'Int'}, Failure:{message:'String'} },
  operations: {
    me: { effect:'read', params:[], async:true, returns:'Result<User,Failure>' },
    list: { effect:'read', params:['Int'], async:true, returns:'Result<User[],Failure>' },
    rename: { effect:'write', params:[{ name:'String' }], async:true, returns:'Result<User,Failure>' },
  },
}
const store = `import { api, User, Failure } from "app/api"
@session
export store account {
  resource user: Result<User, Failure> = await api.me()
  derive name = user.name
  resource friends: Result<User[], Failure> = await api.list(user.id)
}`

function options(contract: unknown = api): ModuleOptions {
  return {
    filename:'main.jot',
    readService: name => name === 'app/api' ? {file:'api.json',source:JSON.stringify(contract)} : undefined,
    readScript: path => path === './account.jots' ? { file:'account.jots',source:store } : undefined,
  }
}
const screen = (body: string, extra = '') => `>> script:
import { account } from "./account.jots"
import { Failure } from "app/api"
${extra}
<< script
>> document:
${body}
<< document`
const arms = `~ boundary:
> text: &account.name <
~ loading:
> text: Loading <
~ refreshing:
> text: Pending <
~ catch (issue: Failure):
> text: $issue.message <
> button [on.press=@retry]: Retry <
~<`

it('uses one mirrored closer across all four boundary arms, including a typed catch', () => {
  const preview = screen(arms)
  const canonical = screen(arms.replaceAll('~ ', '~> ').replace('~<', '<~'))
  const result = compileLocal(canonical, options())
  expect(result.diagnostics).toEqual([])
  expect(result.rust).toBe(compileLocal(preview, options()).rust)
  expect(formatJot(preview).source).toEqual(formatJot(canonical).source)
  const guarded = canonical.replaceAll(/(~> (?:boundary|loading|refreshing|catch.*):|<~)\n/g, '$1 %{ sample\n<< document\n}%\n')
  expect(compileLocal(guarded, options()).diagnostics).toEqual([])
})

it('links a named service once, checks resource types and exposes successful values to the editor', () => {
  const source = screen(arms)
  expect(checkModule(store,options())).toEqual([])
  const result = compileLocal(source,options())
  expect(result.diagnostics).toEqual([])
  expect(result.dependencies).toEqual(['api.json','account.jots'])
  expect(result.rust).toContain('app/api.list')
  expect(result.rust).toContain('fn render_with')
  expect(result.rust).not.toContain('app/api.rename')
  expect(result.actions).not.toHaveProperty('account.user')
  const members = outline(source,{...options(),profile:'local'}).symbols.find(s=>s.name==='account')!.members
  expect(members?.map(m=>m.detail)).toEqual(['resource user: User','derive name: String','resource friends: User[]'])
})

it.each([
  ['api.me()', 'api.rename({ name:"Ada" })', /only call a read/],
  ['api.me()', 'api.unknown()', /Unknown service/],
  ['api.me()', 'api.me(1)', /expects 0/],
  ['api.list(user.id)', 'api.list(user.name)', /Int/],
  ['Result<User, Failure>', 'Result<User, String>', /Failure/],
  ['Result<User, Failure>', 'User', /Result/],
  ['@session', '@app', /lifetime/],
  ['await api.me()', 'api.me()', /await/],
  ['await api.me()', 'await other.me()', /Import a service/],
  ['user.name','wrong.name',/Unknown value/],
])('rejects invalid loader %s → %s', (part, change, expected) => {
  expect(checkModule(store.replace(part, change),options())[0]?.message).toMatch(expected)
})

it('does not suspend a synchronous action, initializer or pure function', () => {
  for (const code of ['state copy = account.name', 'action copy() { let a = account.name }',
    'fn copy() -> String { account.name }']) {
    expect(compileLocal(screen(arms,code),options()).rust,code).toBeNull()
  }
  const good = compileLocal(screen('> button [on.press=@use(&account.name)]: Save <',
    'state draft = ""\naction use(name: String) { draft = name }'), options())
  expect(good.diagnostics).toEqual([])
  expect(good.rust).toContain('self.store_account.get_name(reads, boundary)')
})

const wireScreen = (code: string) => screen('> button [on.press=@save]: Save <',
  `import { wire } from "jot/wire"
type Draft = { id: String, name: String }
state row: Draft = {id:"local",name:"Ada"}
${code}`)

it('reads host status independently of the board and handles multiple typed destinations', () => {
  const source = wireScreen(`derive online = wire.connected(account.user)
derive stateName = wire.status(account.user)
derive total = wire.pendingCount(account.user)
derive pending = wire.pending(account.user, row.id)
derive waiting = wire.queued(account.user, row.id)
derive blocked = wire.blocked(account.user, row.id)
derive confirming = wire.confirming(account.user, row.id)
derive transport = wire.error(account.user) ?? ""
derive reason = wire.error(account.user, row.id) ?? ""
derive extra = wire.pending(account.friends, 0)
action save() { if !wire.connected(account.user) { wire.enqueue(account.user, row) } }`)
  const result = compileLocal(source,options())
  expect(result.diagnostics).toEqual([])
  expect(result.rust).toContain('fn replace_wire_status(')
  expect(result.rust).toContain('status.check_ids("String")')
  expect(result.rust).toContain('status.check_ids("Int")')
  expect(result.rust?.match(/#\[serde\(skip\)\] wire_\d+: jotkit::WireStatus/g)).toHaveLength(2)
  expect(result.rust).toContain('if mount != jotkit::Mount::Identity { self.wire_0 = old.wire_0.clone(); }')
  expect(result.rust).toContain('fn get_pending(&self) -> bool')
  expect(compileLocal(screen(arms),options()).rust).not.toContain('WireStatus')
})

it('type checks reusable pure review functions and requires handling the unresolved case', () => {
  const source = wireScreen(`fn resolve(a: Draft, b: Draft, c: Draft) -> Draft? {
  wire.resolve(a,b,c,[],wire.conflicts(a,b,c))
}
derive combined = resolve(row,row,row) ?? row
action save() { wire.draft(account.user,combined) }`)
  const result = compileLocal(source,options())
  expect(result.diagnostics).toEqual([])
  expect(result.rust).toContain('jotkit::wire_conflicts(')
  expect(result.rust).toContain('jotkit::wire_resolve(')
  expect(result.rust).not.toContain('WireStatus')
})

it.each([
  'state online = wire.connected(account.user)',
  'fn check() -> Bool { wire.connected(account.user) }',
  'let initial = [1].some(i => wire.pending(account.user, i))',
  'derive mixed = wire.pending(account.user, 1) && wire.queued(account.user, "1")',
  'derive invalid = wire.blocked(account.name, "1")',
  'derive invalid = wire.status("account.user")',
  'derive invalid = wire.confirming(account.user, false)',
  'derive invalid = wire.pendingCount(account.user, "id")',
  'derive invalid = wire.resolve(row,row,row,[true],[])',
  'derive invalid = wire.resolve(row,row,row,[],[]).name',
  'derive invalid = wire.conflicts(row,row,1)',
  'derive invalid = wire.conflicts("base","mine","theirs")',
  'type Other = {id: String, name: String}\nfn mismatch(other: Other) -> String[] { wire.conflicts(row,row,other) }',
  'derive invalid = wire.enqueue(account.user, row)',
  'derive invalid = [1].some(wire => wire.pending(account.user, "1"))',
])('rejects unsafe status or review calls in %s', code => {
  const result = compileLocal(wireScreen(code+'\naction save() {}'),options())
  expect(result.rust,code).toBeNull()
  expect(result.diagnostics[0]?.severity).toBe('error')
})

it('checks JotWire destinations without requiring a successful read or a package lookup', () => {
  const source = wireScreen(`action record() { wire.draft(account.user, row) }
action save() { wire.enqueue(account.user, row) }
action remove() { wire.discard(account.user, row.id) }
action back() { wire.leave(account.user) }`)
  const result = compileLocal(source,options())
  expect(result.diagnostics).toEqual([])
  expect(result.dependencies).toEqual(['api.json','account.jots'])
  expect(result.rust).toContain('#[serde(skip)] pending_wire')
  expect(result.rust).toContain('fn take_wire(')
  expect(result.rust).toContain('"action":"enqueue","resource":"account.user"')
  expect(compileLocal(screen(arms,'state wire = 1'),options()).rust).not.toContain('pending_wire')
  expect(compileLocal(formatJot(source).source,options()).diagnostics).toEqual([])
})

it.each([
  ['wire.draft(account.name, row)', /store resource/],
  ['wire.enqueue(account.missing, row)', /store resource/],
  ['wire.draft("account.user", row)', /store.resource/],
  ['wire.enqueue(account.user, "Ada")', /draft record/],
  ['wire.discard(account.user, true)', /Int or String/],
  ['wire.draft(account.user, row)\nwire.discard(account.user, 1)', /String/],
  ['wire.enqueue(account.user)', /expects 2/],
  ['wire.retry(account.user)', /wire.draft/],
  ['let wire = 2', /shadow/],
])('rejects invalid JotWire statement %s', (statement, message) => {
  const result = compileLocal(wireScreen(`action save() { ${statement} }`),options())
  expect(result.rust).toBeNull()
  expect(result.diagnostics[0]?.message).toMatch(message)
})

it('limits JotWire to explicit imports, synchronous screen actions and matching record identities', () => {
  const source = wireScreen('action save() { wire.enqueue(account.user, row) }')
  for (const invalid of [
    source.replace('import { wire } from "jot/wire"',''),
    source.replace('import { wire }','import { other }'),
    source.replace('import { wire }','import { wire, wire }'),
    source.replace('action save()', 'fn pure() -> String { wire.leave(account.user)\n "x" }\naction save()'),
    source.replace('action save()', 'action save(wire: Int)'),
    source.replace('id: String','key: String').replace('id:"local"','key:"local"'),
    source.replace('action save()', 'type Other = { id: String, name: String }\naction edit(other: Other) { wire.draft(account.user, other) }\naction save()'),
  ]) expect(compileLocal(invalid,options()).rust,invalid).toBeNull()
})

it('rejects malformed or untrusted contracts before linking a model', () => {
  for (const contract of [{}, null, {...api,module:'app/unrelated'}, {...api, lifetime:'request'},
    {...api, types:{'Injected()':{}}}, {...api, operations:{me:{...api.operations.me,returns:'Result<User,Failure> let x = 1'}}},
    {...api, operations:{me:{...api.operations.me,returns:'String'}}},
    {...api, operations:{me:{...api.operations.me,async:false}}}]) {
    const result = compileLocal(screen(arms),options(contract))
    expect(result.rust).toBeNull()
    expect(result.diagnostics[0]?.file).toBe('api.json')
  }
  expect(checkModule(store, { readScript(){ throw new Error('unexpected script import') } })[0]?.code).toBe('missing-module')
  expect(checkModule(store.replace('app/api','app/../other'),options())[0]?.code).toBe('invalid-import')
})

it('keeps error bindings local and enforces the order and number of arms', () => {
  for (const body of [
    '~ loading:\n> text: Wait <',
    arms.replace('~ loading:', '~ loading:\n~ loading:'),
    arms.replace('~ loading:', '~ refreshing:\n~ loading:'),
    arms.replace('~ refreshing:', '~ refreshing:\n~ refreshing:'),
    arms.replace('~<', '~ loading:\n~<'),
    arms.replace('~<', '~ catch (err: Failure):\n~<'),
    arms.replace('issue: Failure', 'issue: Unknown'),
    arms.replace('issue: Failure', 'issue'),
    arms.replace('$issue.message', '$issue.name'),
    arms.replace('@retry', '@retry(42)'),
    arms + '\n> text: $issue.message <',
    arms + '\n> button [on.press=@resource.retry]: Retry <',
  ]) {
    for (const checkOnly of [true,false]) {
      const result = compileLocal(screen(body),{...options(),checkOnly})
      expect(result.diagnostics.some(d=>d.severity==='error'), body).toBe(true)
    }
  }
})

it('preserves the template and 0.5 boundaries, local formatter and single-file preview limits', () => {
  const source = '>> document:\n~ boundary:\n> text: Hi <\n~ loading:\n> text: Wait <\n~<\n<< document'
  expect(compileTemplate(source).diagnostics.some(d=>d.code==='profile-mismatch')).toBe(true)
  expect(old(source).diagnostics.length).toBeGreaterThan(0)
  expect(compileExample(source).program).toBeNull()
  const result = formatJot(source)
  expect(result.diagnostics).toEqual([])
  expect(result.source).toContain('  ~> boundary:\n    > text: Hi <\n  ~> loading:\n    > text: Wait <\n  <~')
  expect(formatJot(result.source).source).toBe(result.source)
  expect(compileLocal(result.source).diagnostics).toEqual([])
})

it('resolves only manifest-mapped JSON at the project root, including unsaved editor buffers', () => {
  const root = mkdtempSync(join(tmpdir(),'jot service '))
  try {
    const project = join(root,'app')
    const nested = join(project,'ui')
    mkdirSync(nested,{recursive:true})
    const file = join(nested,'profile.jot')
    writeFileSync(file,screen(arms))
    writeFileSync(join(nested,'account.jots'),store)
    const manifest = (path: string) => writeFileSync(join(project,'jotkit.json'), JSON.stringify({
      edition:'0.6',profile:'local',services:{'app/api':path},
    }))
    manifest('./api.json')
    const contract = join(project,'api.json')
    writeFileSync(contract,JSON.stringify(api))
    expect(compileProjectFile(file,{check:true}).diagnostics).toEqual([])
    expect(compileProjectFile(file,{check:true, buffer:name=>name===contract?'{}':undefined}).diagnostics[0]?.file).toBe(contract)
    const read = scriptSettings(file,resolveProject(file)).readService!
    expect(read('app/other')).toBeUndefined()
    expect(read('app/api')?.file).toBe(contract)
    manifest('./../api.json')
    expect(()=>resolveProject(file)).toThrow(/inside the project/)
    if (process.platform !== 'win32') {
      manifest('./linked.json')
      symlinkSync(contract,join(project,'linked.json'))
      expect(scriptSettings(file,resolveProject(file)).readService?.('app/api')).toBeUndefined()
    }
  } finally { rmSync(root,{recursive:true,force:true}) }
})

it('links nested service records independently of JSON ordering and diagnoses cycles', () => {
  const User = { ...api.types.User, address:'Address?', previous:'Address[]' }
  const Address = { city:'City' }
  const City = { name:'String' }
  const Failure = api.types.Failure
  for (const types of [{User, Address, City, Failure},{Failure, City, Address, User}]) {
    const model = compileLocal(screen(arms), options({...api,types}))
    expect(model.diagnostics).toEqual([])
    expect(model.rust).toContain('Record_Address::input_shape')
    expect(model.rust).toContain('Record_City::input_shape')
  }
  const types = { User, Address, City:{ more:'User[]' }, Failure }
  const bad = compileLocal(screen(arms), options({...api,types}))
  expect(bad.rust).toBeNull()
  expect(bad.diagnostics[0]).toMatchObject({file:'api.json',message:expect.stringMatching(/Recursive service/)})
})

it('lets reactive callbacks read the store, while keeping actions and initializers synchronous', () => {
  const mapper = '[1, 2].map(n => if n > 1 { account.name } else { "Other" })'
  const model = compileLocal(screen('> text: &names.length <', 'derive names = ' + mapper),options())
  expect(model.diagnostics).toEqual([])
  expect(model.rust).toContain('OnceCell::new()')
  for (const extra of ['state names = '+mapper,'action select() { let names = '+mapper+' }',
    'fn select() -> String[] { '+mapper+' }']) {
    expect(compileLocal(screen(arms,extra), options()).rust).toBeNull()
  }
})

const writeStore = store.slice(0, -1) + `  async action rename(nextName: String) -> Result<User, Failure> {
    let clean = nextName.trim()
    let updated = try await api.rename({ name:clean })
    user.set(updated)
    updated
  }
}`
const editor = `state draft = ""
state saving = false
state issue: Failure? = null
async action save() {
  if saving { return }
  let submitted = draft
  saving = true
  let response = await account.rename(submitted) catch err {
    issue = err
    saving = false
    return
  }
  if draft == submitted { draft = response.name }
  saving = false
}`
const saveButton = '> button [on.press=@save]: Save <'
const saveOptions = { ...options(), readScript: () => ({ file:'account.jots', source:writeStore }) }

it('checks the owner, typed caller and editor signatures of a confirmed write', () => {
  const source = screen(arms + '\n' + saveButton, editor)
  const result = compileLocal(source, saveOptions)
  expect(result.diagnostics).toEqual([])
  expect(result.rust).toContain('app/api.rename')
  expect(result.rust).toContain('self.store_account.plan_rename')
  expect(result.rust).toContain('fn resume(')
  expect(result.rust).toContain('WriteReply::Uncertain')
  const symbols = outline(source,{ ...saveOptions, profile:'local' }).symbols
  expect(symbols.find(s=>s.name==='account')?.members?.at(-1)?.detail).toMatch(/^async action rename\(nextName: String\) -> Result/)
  expect(symbols.find(s=>s.name==='save')?.detail).toBe('async action save() -> Unit')
  for (const tail of ['Ok(updated)','return updated','return Ok(updated)']) {
    expect(checkModule(writeStore.replace('\n    updated\n','\n    '+tail+'\n'),options())).toEqual([])
  }
  const direct = compileLocal(screen(arms+'\n> button [on.press=@account.rename(&draft)]: Save <','state draft = "Alex"'),saveOptions)
  expect(direct.diagnostics).toEqual([])
  expect(direct.rust).toContain('self.store_account.plan_rename')
})

it.each([
  ['api.rename({ name:clean })','api.me()', /write operation/],
  ['api.rename({ name:clean })','api.rename()', /expects 1/],
  ['api.rename({ name:clean })','api.rename({ name:42 })', /String/],
  ['api.rename({ name:clean })','api.unknown()', /write operation/],
  ['try await','await', /try await/],
  ['user.set(updated)','friends.set(updated)', /Result/],
  ['user.set(updated)','other.set(updated)', /own declared resource/],
  ['user.set(updated)','user.set({ name:clean,id:0 })', /unchanged/],
  ['user.set(updated)','user.patch(updated)', /own declared resource/],
  ['let updated','let user', /shadows/],
  ['let updated','let updated: Int', /Int/],
  ['-> Result<User, Failure>','-> Result<User, String>', /Failure/],
  ['    updated\n','    updated.name\n', /confirmed record/],
  ['let clean = nextName.trim()', 'let api = nextName', /Import the write service/],
])('checks invalid store write %s → %s', (part, change, expected) => {
  const diagnostics = checkModule(writeStore.replace(part, change),options())
  expect(diagnostics[0]?.message).toMatch(expected)
})

it.each([
  ['async action save', 'action save'],
  ['async action save', 'async fn save'],
  ['save() {', 'save() -> String {'],
  ['await account.rename(submitted)', 'account.rename(submitted)'],
  ['account.rename(submitted)', 'account.rename(12)'],
  ['account.rename(submitted)', 'account.unknown(submitted)'],
  ['account.rename(submitted)', 'other.rename(submitted)'],
  ['let response = await', 'let submitted = await'],
  ['let response = await', 'let draft = await'],
  ['catch err', 'catch saving'],
  ['catch err', 'catch submitted'],
  ['issue = err', 'issue = err.message'],
  ['saving = true', 'return'],
  ['saving = true', 'account.rename(draft)'],
  ['let submitted = draft', 'let account = draft'],
  ['response.name', 'response.missing'],
])('diagnoses an invalid screen continuation %s → %s', (part,change) => {
  const source = screen(arms + '\n' + saveButton, editor.replace(part,change))
  for (const checkOnly of [false,true]) {
    const result = compileLocal(source,{...saveOptions,checkOnly})
    expect(result.rust).toBeNull()
    expect(result.diagnostics.some(d=>d.severity==='error')).toBe(true)
  }
})

it('keeps async operations out of pure expressions, synchronous handlers and input events', () => {
  for (const extra of ['fn f() -> String { account.rename("Ada") }',
    'action f() { let value = account.rename("Ada") }', 'derive title = account.rename("Ada")',
    'action f() { save() }', 'action f() { account.user.set("Ada") }']) {
    const result = compileLocal(screen(arms, editor+'\n'+extra), saveOptions)
    expect(result.rust,extra).toBeNull()
    expect(result.diagnostics.length).toBeGreaterThan(0)
  }
  for (const name of ['save', 'account.rename(&draft)']) {
    const result = compileLocal(screen('!> field [name="name" label="Name" bind=&draft on.input=@'+name+']',editor),saveOptions)
    expect(result.rust).toBeNull()
    expect(result.diagnostics[0]?.message).toMatch(/press or form submit/)
  }
})

it('links only reachable async calls, including calls forwarded by a component', () => {
  const readOnly = compileLocal(screen(arms,editor), saveOptions)
  expect(readOnly.diagnostics).toEqual([])
  expect(readOnly.rust).toContain('app/api.me')
  expect(readOnly.rust).not.toContain('app/api.rename')
  expect(readOnly.rust).not.toContain('fn launch')
  expect(readOnly.rust).not.toContain('fn resume')
  const component = '>> script:\nevent send()\n<< script\n>> document:\n> button [on.press=@send]: Save <\n<< document'
  const settings = {...saveOptions, readView:()=>({file:'Save.jot',source:component})}
  for (const call of ['save','account.rename(&draft)']) {
    const source = screen(arms + '\n> Save [on.send=@' + call + ']: <','import Save from "./Save.jot"\n'+editor)
    const result = compileLocal(source,settings)
    expect(result.diagnostics).toEqual([])
    expect(result.rust).toContain('app/api.rename')
    expect(result.rust?.includes('fn resume(')).toBe(call === 'save')
    expect(result.rust?.includes('"account.rename" if args.len()')).toBe(call !== 'save')
  }
})
