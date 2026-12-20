import { openModel } from '../host/wasm.mjs'

// Anchors help readers find a line. Only model behavior can pass an exercise.
export const anchors = {
  water: [/state\s+glasses\s*=\s*\d+/, /on.press\s*=\s*@drink/, /let\s+goal\s*=\s*\d+/],
  market: [/products\s*=\s*products\.map[^\n]+/, /derive\s+subtotal[^\n]+/, /let\s+freeAt\s*=\s*\d+/],
  registration: [/required\s+persist/, /if\s+value\.contains[^\n]+/, /fn\s+username[^\n]+/],
  pairs: [/moves\s*=\s*moves\.append[^\n]+/, /disabled=\{&selected[^\n}]*\}/, /on\.press\s*=\s*@restart/],
  launch: [/action\s+toggle[^\n]+/, /work\.reduce[^\n]+/, /fn\s+credit[^\n]+/],
}

function flat(node) {
  const children = node.children ?? node.content ?? []
  return [node, ...children.filter(v => typeof v === 'object').flatMap(flat)]
}
function text(node) {
  if (typeof node === 'string') return node
  return (node.content || node.children || []).map(text).join('')
}
function expect(condition, message) {
  if (!condition) throw new Error(message)
}

// Every check begins on a fresh Wasm instance with the learner's compiled
// program. No browser clicks, source text matching, storage or active-model writes.
export async function assess(module, program, id) {
  const send = await openModel(module)
  try {
    let out = send({ op:'load', program })
    expect(out.ok, 'Run this version successfully before checking it.')
    const nodes = () => flat(out.view)
    const part = name => nodes().find(n => n.attrs?.part === name)
    function read(name) {
      const node = part(name)
      expect(node, 'Keep the ' + name + ' part so the result can be read.')
      return text(node)
    }
    function invoke(message, allowError = false) {
      const next = send({ ...message, revision:out.revision })
      if (next.view) out = next
      if (!allowError) expect(next.ok, 'An action failed. Run the example and check its message.')
      return next
    }
    function button(name, predicate = () => true) {
      const b = nodes().find(n => n.on?.press?.action === name && predicate(n.on.press.args || []))
      expect(b, 'Keep the button connected to @' + name + ' for this exercise.')
      return b
    }
    const press = (name, predicate) => {
      const b = button(name, predicate)
      expect(!b.attrs?.disabled, 'The ' + name + ' action was unexpectedly disabled.')
      invoke({ op:'press', event:b.on.press.event })
    }
    const edit = value => invoke({ op:'edit', field:0, value })
    const progress = (label, value, max) => {
      const bar = nodes().find(n => n.tag === 'progress' && n.aria?.label === label)
      return bar?.attrs?.value === value && bar?.attrs?.max === max
    }
    if (id === 'water') {
      const at = count => read('water').replace(/\s/g,'') === count + '/10'
      expect(at(5), 'Start at 5 / 10. Change the goal and keep the starting count.')
      for (let n = 6; n <= 10; n++) {
        press('drink')
        expect(at(n), 'Each tap should add one glass, all the way to 10.')
      }
      if (!button('drink').attrs?.disabled) press('drink')
      expect(at(10), 'The count should stop at 10.')
      press('undo')
      expect(at(9), 'Undo should remove the last glass.')
      return 'The gauge starts at 5 / 10, stops at 10 and responds to Undo.'
    }
    if (id === 'market') {
      expect(progress('Free delivery',850,1000), 'The starting subtotal is 850 cents. Use a delivery threshold of 1000 cents.')
      expect(read('receipt').includes('$11.50'), 'Keep the $3 fee on the original $8.50 basket.')
      press('adjust', a => a[0] === 2 && a[1] === 1)
      expect(read('receipt').includes('$10.50') && read('receipt').includes('Free'), 'One more bag of apples should remove the delivery fee.')
      press('adjust', a => a[0] === 2 && a[1] === -1)
      expect(read('receipt').includes('$11.50'), 'Removing the apples should bring back the fee.')
      return 'One extra bag now costs $2 and saves $3 on delivery. The total falls by $1.'
    }
    if (id === 'registration') {
      edit('hello@example.org')
      invoke({ op:'submit', form:0 })
      const submit = name => {
        edit(name)
        return invoke({ op:'submit', form:0 }, true)
      }
      const invalidName = reply => !reply.ok && reply.error?.code === 'validation' &&
        reply.error.detail.some(i => i.name === 'username' && i.error.code === 'custom')
      expect(invalidName(submit('North/West')), 'North/West still got through. Return Err when the name contains a slash.')
      expect(invalidName(submit('North West')), 'Keep the existing rule that rejects spaces, too.')
      expect(submit('North').ok && text(out.view).includes('Welcome, North'), 'The name North should pass validation.')
      expect(text(out.view).includes('hello@example.org'), 'Keep the original email between steps.')
      return 'The form rejected a slash and a space, accepted North, and kept the email.'
    }
    if (id === 'pairs') {
      const locked = () => Boolean(button('restart').attrs?.disabled)
      expect(locked(), 'Restart should be disabled on a fresh board.')
      press('choose', a => a[1] === 6)
      expect(locked(), 'A selected tile is not a matched pair yet.')
      press('choose', a => a[1] === 4)
      expect(!locked(), 'After matching 6 and 4, enable Restart.')
      press('undo')
      expect(locked(), 'Recompute the guard when Undo removes the only pair.')
      press('choose', a => a[1] === 6)
      press('choose', a => a[1] === 4)
      press('restart')
      expect(locked() && text(out.view).includes('Pairs left 6'), 'Restart must restore the original six pairs and disable itself.')
      return 'Restart now follows the move history through selection, matching, Undo and restart.'
    }
    if (id === 'launch') {
      expect(progress('Launch progress',12,28), 'Count high-priority work twice. The board should start at 12 of 28 points.')
      const team = () => press('show', a => a[0] === 'Team')
      team()
      expect(progress('Maya',5,12), 'Maya should start at 5 of 12 points. Both views need the same rule.')
      press('filter', a => a[0] === 'Maya')
      press('toggle', a => a[0]?.id === 1)
      expect(progress('Launch progress',18,28), 'Completing Polish the board should add six points.')
      team()
      expect(progress('Maya',11,12), 'After that change Maya should have 11 of 12 points.')
      press('undo')
      expect(progress('Maya',5,12) && progress('Launch progress',12,28), 'Undo should restore both totals.')
      return 'The same rule passed on Board and Team. Completing a priority task added six points and Undo restored both totals.'
    }
    throw new Error('Choose a lesson to check.')
  } finally {
    send.close()
  }
}
