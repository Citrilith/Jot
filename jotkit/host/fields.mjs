import { HydrationMismatch } from './mismatch.mjs'

// Text/selection belong to the live browser. Verify defaults from the
// generated attributes, then collect only actual edits for one Rust update.
export function optionEntries(options) {
  return (options ?? []).map(item => typeof item === 'string' ? { value: item, label: item } : item)
}

export function editorShape(type, name, choices) {
  return JSON.stringify([type, name, choices.map(x => x.value)])
}

export function readField(editor, attrs) {
  const { input, controls, offset } = editor
  switch (attrs.type) {
    case 'radio':
    case 'select': {
      const index = attrs.type === 'radio' ? controls.findIndex(control => control.checked) : input.selectedIndex - offset
      return optionEntries(attrs.options)[index]?.value ?? null
    }
    case 'checkbox': return input.checked
    case 'number': return input.value && Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : null
    default: return input.value
  }
}

export function autocomplete(node) {
  if (typeof node.data?.autocomplete === 'string') return node.data.autocomplete
  const type = node.attrs?.type
  return ['email','tel','url'].includes(type) ? type : null
}

function sameDefault(input, value) {
  const raw = input.getAttribute('value')
  if (typeof value === 'number') {
    // serde_json can emit 1.0 or 1e-7 where JS spells the same number differently.
    return raw != null && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw) && Number(raw) === value
  }
  return raw === (value == null ? null : String(value))
}

function references(ids,value) {
  return typeof value === 'string' && value.split(/[\t\n\f\r ]+/).filter(id=>ids.has(id)).join(' ') || null
}

export function matchField(el, node, disabled, drafts, path, scope, a11yIds) {
  const a = node.attrs ?? {}
  const type = a.type ?? 'text'
  const group = type === 'radio', select = type === 'select'
  const choices = optionEntries(a.options)
  const id = 'jot-initial-' + (scope ? scope + '-' : '') + node.field
  const [label, box, help, issue] = el.childNodes
  const check = (ok, name) => {
    if (!ok) throw new HydrationMismatch(path + ' field ' + name)
  }
  check(el.childNodes.length === 4 && el.dataset.editor === type, 'structure')
  check((group ? label.localName === 'div' && label.id === id + '-label'
    : label.localName === 'label' && label.htmlFor === id) &&
    label.textContent === (a.label ?? a.name ?? '') && !label.children.length, 'label')
  check(help.localName === 'small' && help.id === id + '-help' && !help.children.length &&
    help.textContent === (a.help ?? '') && issue.localName === 'small' &&
    issue.id === id + '-error' && issue.classList.contains('jot-issue') && !issue.childNodes.length, 'help')
  if (select) check(box.localName === 'span' && box.dataset.piece === 'select' && box.childNodes.length === 1, 'select')
  const input = select ? box.firstChild : box
  check(input.id === id && input.localName === (group ? 'div' : select || type === 'textarea' ? type : 'input'), 'control')
  const controls = group ? [] : [input]
  const offset = select && a.value == null ? 1 : 0
  if (group || select) {
    if (group) {
      check(input.getAttribute('role') === 'radiogroup' && input.getAttribute('aria-labelledby') === (references(a11yIds,node.aria?.labelledby) ?? label.id), 'group')
    } else {
      check(!input.multiple, 'multiple')
      if (offset) {
        const empty = input.firstElementChild
        check(empty?.hasAttribute('data-jot-empty') && empty.defaultSelected && empty.disabled && empty.hidden, 'empty')
      }
    }
    check(input.childNodes.length === choices.length + offset, 'option count')
    choices.forEach(({value, label}, i) => {
      const row = input.childNodes[i + offset]
      const control = group ? row.firstChild : row
      check(row.localName === (group ? 'label' : 'option') && row.textContent === label, 'option label')
      if (group) {
        check(row.childNodes.length === 2 && row.lastChild.nodeType === 3 &&
          control.localName === 'input' && control.type === 'radio' && control.name === id, 'radio')
        controls.push(control)
      }
      check(sameDefault(control, value) &&
        (group ? control.defaultChecked : control.defaultSelected) === (value === a.value), 'option value')
    })
  } else if (type === 'textarea') {
    check(input.defaultValue === a.value.replace(/\r\n?/g,'\n'), 'text')
  } else {
    check(input.type === type, 'type')
    if (type === 'checkbox') check(input.defaultChecked === a.value, 'checked')
    else check(sameDefault(input, type === 'password' ? null : a.value), 'value')
  }
  if (!group) {
    check(input.getAttribute('name') === (a.name ?? null), 'name')
    check(input.getAttribute('autocomplete') === autocomplete(node), 'autocomplete')
  }
  for (const control of controls) {
    check(control.disabled === (disabled || Boolean(a.readonly && (group || select || type === 'checkbox'))) &&
      control.hasAttribute('readonly') === Boolean(a.readonly) && control.required === Boolean(a.required), 'constraints')
    check(!control.hasAttribute('form'), 'owner')
  }
  const editor = { label, input, controls, help, issue, offset, shape:editorShape(type,a.name,choices) }
  if (!disabled && !a.readonly) {
    const value = readField(editor, a)
    if (value !== a.value) drafts.push({ field:node.field, value })
  }
  return editor
}
