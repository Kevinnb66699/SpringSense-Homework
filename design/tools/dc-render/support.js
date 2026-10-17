// 极简 .dc.html 静态渲染器：只为本地截图对照设计，不追求完整语义（事件处理器被丢弃）
window.DCLogic = class {
  constructor(props) { this.props = props || {}; this.state = {} }
  setState(p) { this.state = Object.assign({}, this.state, typeof p === 'function' ? p(this.state, this.props) : p) }
  forceUpdate() {}
}
function lookup(path, scopes) {
  path = path.trim()
  if (path === 'true') return true
  if (path === 'false') return false
  if (path === 'null') return null
  if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path)
  if (/^(['"]).*\1$/.test(path)) return path.slice(1, -1)
  const [head, ...rest] = path.split('.')
  for (let i = scopes.length - 1; i >= 0; i--) {
    if (scopes[i] && head in scopes[i]) {
      let v = scopes[i][head]
      for (const r of rest) v = v == null ? undefined : v[r]
      return v
    }
  }
  return undefined
}
function interp(str, scopes) {
  const whole = /^\s*\{\{([^}]*)\}\}\s*$/.exec(str)
  if (whole) return { whole: true, value: lookup(whole[1], scopes) }
  return { whole: false, value: str.replace(/\{\{([^}]*)\}\}/g, (_, p) => { const v = lookup(p, scopes); return v == null ? '' : String(v) }) }
}
function expandInto(children, scopes) {
  const w = document.createElement('div')
  w.append(...children)
  render(w, scopes)
  return [...w.childNodes]
}
function render(node, scopes) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === 3) {
      if (child.textContent.includes('{{')) { const r = interp(child.textContent, scopes); child.textContent = r.whole ? (r.value == null ? '' : String(r.value)) : r.value }
      continue
    }
    if (child.nodeType !== 1) continue
    const tag = child.tagName.toLowerCase()
    if (tag === 'sc-for') {
      const list = interp(child.getAttribute('list') || '', scopes).value || []
      const as = child.getAttribute('as') || 'item'
      const out = []
      list.forEach((item, i) => out.push(...expandInto([...child.cloneNode(true).childNodes], [...scopes, { [as]: item, $index: i }])))
      child.replaceWith(...out)
      continue
    }
    if (tag === 'sc-if') {
      const v = interp(child.getAttribute('value') || '', scopes).value
      if (v) child.replaceWith(...expandInto([...child.childNodes], scopes))
      else child.remove()
      continue
    }
    for (const attr of [...child.attributes]) {
      if (!attr.value.includes('{{')) continue
      if (attr.name.startsWith('on') || attr.name === 'ref') { child.removeAttribute(attr.name); continue }
      const r = interp(attr.value, scopes)
      if (r.whole && (r.value === false || r.value == null)) child.removeAttribute(attr.name)
      else child.setAttribute(attr.name === 'classname' ? 'class' : attr.name, r.whole ? (r.value === true ? '' : String(r.value)) : r.value)
    }
    render(child, scopes)
  }
}
document.addEventListener('DOMContentLoaded', () => {
  try {
    const script = document.querySelector('script[data-dc-script]')
    const spec = JSON.parse(script.getAttribute('data-props') || '{}')
    const props = {}
    for (const [k, v] of Object.entries(spec)) if (k[0] !== '$' && v && 'default' in v) props[k] = v.default
    const Component = new Function('DCLogic', script.textContent + '\nreturn Component')(window.DCLogic)
    const inst = new Component(props)
    inst.props = props
    if (!inst.state) inst.state = {}
    const vals = inst.renderVals() || {}
    const root = document.querySelector('x-dc')
    root.querySelectorAll('helmet').forEach((h) => { document.head.append(...h.childNodes); h.remove() })
    render(root, [vals])
    root.style.display = 'contents'
    document.body.dataset.rendered = '1'
  } catch (e) {
    document.body.dataset.rendered = 'error: ' + e.message
  }
})
