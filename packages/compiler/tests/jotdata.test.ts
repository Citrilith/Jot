import { describe, expect, it } from 'vitest'
import { JotDataError, parseJotData, parseJotManifest, type JotDataObject, type JotDataValue } from '../src/jotdata'

describe('JotData 0.1', () => {
  it('reads one object, array or scalar without creating a wrapper for the display name', () => {
    const obj = parseJotData('\uFEFF>> "import"\r\n\t# ui [mode: off]\r\t> empty\n\t# buttons\n\t"app/id": "007"')
    expect(obj.name).toBe('import')
    expect(obj.project()).toStrictEqual({ui: {mode: 'off'}, empty: [], buttons: {}, 'app/id': '007'})
    expect(parseJotData('> pairs\n  > | "[" | "]"\n  > | false | "false" | 0 | null | ""\n  #\n  # [id: ""]')
      .project()).toEqual([['[', ']'], [false, 'false', 0, null, ''], {}, {id: ''}])
    expect(parseJotData('| "a | b"').root).toBe('a | b')
    expect(parseJotData('| null').root).toBeNull()
  })

  it('keeps punctuation, unusual keys and exact numeric strings intact', () => {
    const doc = parseJotData(`>> [version: 1.0.3 name: "A | B" mark: "9:00, [now]"]
  "top\u2028bottom": "left\u2029right"
  __proto__: literal
  constructor: &__proto__
  quoted: &["top\u2028bottom"]
  > values | "007Bond" | "007" | -9007199254740991 | 9007199254740991 | 1.25e-4 | 0e999`)
    expect(doc.project()).toStrictEqual({
      version: '1.0.3', name: 'A | B', mark: '9:00, [now]', ['top\u2028bottom']: 'left\u2029right',
      ['__proto__']: 'literal', constructor: 'literal', quoted: 'left\u2029right',
      values: ['007Bond', '007', -9007199254740991, 9007199254740991, 1.25e-4, 0],
    })
  })

  it('resolves a forward path, array index, explicit label and import to shared objects', () => {
    const files = { 'data/effects.jd': '>> effects\n  # Burn [duration: 5 damage: 15]' }
    const doc = parseJotData(`>> import [effects: "./effects.jd"]
>> spellbook
  selected: &spells["Water Jet"]
  > spells
    # Fireball [cost: 8]
      > onHit | &effects.Burn | &effects.Burn
    # Water Jet [cost: 10 cooldown: 4]
  price: &spells[1].cost`, { filename: 'data/spells.jd', files })
    const book = doc.root as JotDataObject
    const spells = book.spells as JotDataObject[]
    expect(book.selected).toBe(spells[1])
    expect(doc.labels.get(spells)?.['Water Jet']).toBe(spells[1])
    expect(book.price).toBe(10)
    const effects = spells[0]!.onHit as JotDataObject[]
    expect(effects[0]).toBe(effects[1])
    expect(effects[1]?.damage).toBe(15)
    const copy = doc.project() as JotDataObject
    expect(copy.selected).toEqual({cost: 10, cooldown: 4})
    expect(copy.selected).not.toBe((copy.spells as JotDataValue[])[1])
  })

  it('keeps shared concrete cycles and rejects tree projection', () => {
    const doc = parseJotData('>>\n  # a [next: &b]\n  # b [next: &a]\n  value: &a.next.next')
    const root = doc.root as JotDataObject
    expect(root.value).toBe(root.a)
    expect((root.a as JotDataObject).next).toBe(root.b)
    expect(() => doc.project()).toThrow(/graph-cycle/)
  })

  it('preserves null, labels local to each list, and numeric labels distinct from positions', () => {
    const doc = parseJotData(`>>
  > a
    # 0176 [id: 1]
    # 0 [id: 2]
  > b
    # 0 [id: 3]
  > pick | &a[0].id | &a["0"].id | &b["0"].id | &end
  end: null`)
    expect((doc.root as JotDataObject).pick).toEqual([1,2,3,null])
    const a = parseJotData('> root\n  # Local [x: 4]\n  | &Local.x | &[0].x')
    expect(a.project()).toEqual([{x:4}, 4, 4])
  })

  it('requests only relative files from the supplied namespace, once per read', () => {
    const loaded: string[] = []
    const doc = parseJotData('>> import [first: "./lib/a.jd" second: "./lib/a.jd"]\n| &second', {
      readFile: path => {
        loaded.push(path)
        if (path === 'lib/a.jd') return '>> import\n  b: ./b.jd\n| &b.answer'
        if (path === 'lib/b.jd') return '>>\n  answer: 42'
      },
    })
    expect(doc.root).toBe(42)
    expect(loaded).toEqual(['lib/a.jd', 'lib/b.jd'])
    for (const path of ['../other.jd', './.jd', './x//f.jd', './a/../b.jd', '././b.jd', '/etc/f.jd', './%2e/f.jd',
      './a.json', './a.jd?x', 'https://host/f.jd']) {
      expect(() => parseJotData(`>> import [x: "${path}"]\n>>`, { readFile(p) { loaded.push(p); return undefined } }))
        .toThrow(/import-path/)
    }
    expect(loaded).toEqual(['lib/a.jd', 'lib/b.jd'])
  })

  it('reports the originating path and both duplicate lines, including imported declarations', () => {
    expect(() => parseJotData('>> import [extra: "./a.jd"]\n>>', {
      files: {'a.jd': '>>\r\n  # x [cost: 2]\r\n    "c\\u006fst": 4'},
    })).toThrow(/a\.jd:3 .*duplicate.*cost.*line 2/)
    expect(() => parseJotData('>> import [x: "./a.jd"]\n>>', {
      readFile() { throw new Error('Denied by host') },
    })).toThrow(/main\.jd:1 .*import-read.*Denied by host/)
  })

  it('rejects circular imports and import collisions even when unused', () => {
    const source = '>> import [x: "./a.jd"]\n'
    const files = {'a.jd': '>> import [parent: "./main.jd"]\n>>'}
    expect(() => parseJotData(source + '>>', {files})).toThrow(/import-cycle/)
    for (const root of ['>>\n  x: 3', '>\n  # "x"']) {
      expect(() => parseJotData(source + root, {files: {'a.jd': '>>'}})).toThrow(/alias-collision/)
    }
  })

  it.each([
    ['duplicate', '>>\n  # a\n  > a'],
    ['duplicate', '>>\n  > list\n    # a\n    # a'],
    ['duplicate', '>> [name: a name: b]'],
    ['bad-key', '>> [key=value]'],
    ['leading-zero', '| -007'],
    ['leading-zero', '| 007Bond'],
    ['number-range', '| 9007199254740992'],
    ['number-range', '| 1e999'],
    ['number-range', '| 1e-400'],
    ['bad-path', '>>\n  x: &list[01]'],
    ['bad-path', '>>\n  x: &a[9007199254740992]'],
    ['missing-target', '>>\n  > list\n  n: &list.length'],
    ['missing-target', '>>\n  x: &toString'],
    ['missing-target', '>>\n  > list\n    # [name: y]\n  n: &list.y'],
    ['index-type', '>>\n  # list\n  x: &list[0]'],
    ['link-cycle', '>>\n  x: &y\n  y: &x'],
    ['indent', '>>\n   x: bad'],
    ['indent', '>>\n  a: off\n    x: bad'],
    ['indent', '>>\n  a: off\n\tb: bad'],
    ['missing-value', '> list | 1 |'],
    ['missing-value', '>>\n  a:'],
    ['bad-quote', '| "unfinished'],
    ['brackets', '>> name [x: 8'],
    ['quote-text', '>> [x: 8]]'],
    ['quote-text', '>> [x: 8, b: 4]'],
    ['quote-text', '>> [x: 8b:4]'],
    ['quote-text', '| 1 | 2'],
    ['extra-root', '>>\n>>'],
    ['named-array-item', '>\n  > inner'],
    ['missing-file', '>> import [x: "./a.jd"]\n>>'],
    ['empty-import', '>> import\n>>'],
    ['missing-root', ''],
    ['root', '>>bad'],
  ])('rejects %s in %j', (code, source) => {
    expect(() => parseJotData(source)).toThrow(JotDataError)
    expect(() => parseJotData(source)).toThrow(new RegExp(`\\[${code}\\]`))
  })

  it('stops before requesting a file beyond the input budget', () => {
    const seen: string[] = []
    const input = '>> import\n' + Array.from({length: 64}, (_,i) => `  file${i}: ./a${i}.jd`).join('\n') + '\n>>'
    expect(() => parseJotData(input, {readFile(path) { seen.push(path); return '>>' }})).toThrow(/limit/)
    expect(seen).toHaveLength(63)
    expect(() => parseJotData('| ' + 'x'.repeat(65536))).toThrow(/limit/)
  })

  it('limits depth and expanding graphs independently', () => {
    const deep = '>>\n' + Array.from({length: 65}, (_, i) => '  '.repeat(i+1) + '# x').join('\n')
    expect(() => parseJotData(deep)).toThrow(/limit/)
    const shared = '>>\n  x0: "' + 'x'.repeat(8192) + '"\n'
      + Array.from({length: 11}, (_, i) => `  > x${i+1} | &x${i} | &x${i}`).join('\n')
    const doc = parseJotData(shared)
    expect(() => doc.project()).toThrow(/limit/)
  })
})

describe('jotkit.jd manifests', () => {
  it('keeps literal values, arrays and package names, leaving domain checks to JotKit', () => {
    const app = parseJotManifest(`>> jotkit
  edition: "0.6"
  profile: local
  strict: true
  # package [name: scoreboard version: "0.1.0"]
  # dependencies
    # controls [workspace: "@workshop/controls"]
  # exports
    ".": ./score.jots
    "style/score": ./score.joss
  > examples | "007" | false | null`)
    expect(app).toEqual({
      edition: '0.6', profile: 'local', strict: true, package: {name:'scoreboard',version:'0.1.0'},
      dependencies: {controls: {workspace:'@workshop/controls'}},
      exports: {'.':'./score.jots','style/score':'./score.joss'}, examples:['007',false,null],
    })
    expect(parseJotManifest('>>\n  edition: 0.6').edition).toBe(0.6)
  })

  it('reports the actual line for an unsupported manifest root', () => {
    expect(() => parseJotManifest('\r\n\r> list')).toThrow(/jotkit\.jd:3 .*manifest-root/)
  })

  it.each([
    ['manifest-root', '> list | 1'],
    ['manifest-root', '| true'],
    ['manifest-import', '>> import [x: "./x.jd"]\n>> jotkit'],
    ['manifest-reference', '>> jotkit\n  x: &settings'],
    ['manifest-label', '>>\n  > dependencies\n    # controls [workspace: "@workshop/controls"]'],
    ['duplicate', '>>\n  # dependencies\n    # controls [path: "./controls"]\n    # controls [path: "./another"]'],
  ])('rejects %s before manifest mapping', (code, source) => {
    expect(() => parseJotManifest(source)).toThrow(new RegExp(`jotkit\\.jd:\\d+ \\[${code}\\]`))
  })
})
