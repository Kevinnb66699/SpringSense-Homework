/**
 * 行首打的 $$（Vditor 即时渲染）：打完第二个 $ 时先不变成公式块，还是两个普通的 $——用户可能想先把两个 $ 打好，再回到中间写行内公式 $x$。
 * Vditor 每次输入都让 Lute 重画这一段（SpinVditorIRDOM），Lute 看到一行只有 $$ 就画成公式块、补上结尾的 $$、光标放进去
 * （再按 ← 光标就跳出公式块，到了上一段的最后）。holdDollars 给 Lute 换上的重画：光标紧跟在行首刚打的 $$ 后面、这一行只有它时，
 * 先把这两个 $ 换成占位的字再画，画完换回来，这一段（p、紧凑列表项 li）标上 PENDING；标着 PENDING、还只有 $$ 的一行在光标不在它后面时的重画
 * （整篇、整个列表重画，改这一段的别的行）里也一样先换掉。之后（watchDollars）：
 * - 光标还在 $$ 后面就接着打字（字、空格、回车、Tab）：先照原来那样变成公式块（光标在里面），这个键再打在公式块里，和原来一样；
 *   字没经过正常的按键进来、Vditor 也不重画的（输入法直接上屏的 “ ‘ 《，从别的程序拖进来的字）：进来之后变成公式块；
 * - 光标挪开了（←、→、Home、点一下……）：不变，接着打的字就在光标那里，$x$ 是行内公式；
 * - 这一行还只有 $$ 时光标离开了这一段、编辑区失去焦点（切到别的标签、文件树、查找栏……）、⌘S 保存：变成空公式块（和原来打完 $$ 马上变成的一样）。
 *   取内容（保存、判断有没有改）时也按空公式块算（closeDollarLines）：存下来的文件里不会有落单的 $$ 行
 *   （重新打开时它会开始一个没有结尾的公式块，把后面的内容全吞进去）。
 * 只看标着 PENDING 的段落：文件里本来就有的（段落里缩进的 $$，Lute 画成这一段里的一行字）不动，没改的块保存时照原文。
 * 变成公式块是一下子换掉的，和 Vditor 自己画的一样，没有过渡。
 */

/** 还没变成公式块的 $$ 所在的段落（p、紧凑列表项 li）的标记 */
export const PENDING = 'data-math-pending'
const PENDING_ATTR = new RegExp(`\\s${PENDING}\\b(?:="[^"]*")?`)
/** 重画时临时换掉 $ 的字：Lute 原样留着（私用区的字它会去掉），不认成公式 */
const HOLD = '￼'

// 开始 / 结束标签（属性值里可以有 >），注释，一段文字，或单独的 <
const TOKEN = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+|</g
/** 没有结束标签的元素 */
const VOID = new Set(['br', 'wbr', 'img', 'input', 'hr', 'area', 'base', 'col', 'embed', 'link', 'meta', 'source', 'track'])
/** 块级元素：列表项里遇到它们（子列表、公式块……）这一项开头的字就完了；标题、表格里的字不算段落 */
const BLOCK = new Set(['ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'div', 'pre', 'table'])

/** 段落里的一行（<br>、换行分开） */
interface Line {
  /** 这一行的字：零宽空格不算，图片等算一个字（■）；预览（渲染出来的公式等）、任务的勾选框不算 */
  text: string
  /** 行尾在 html 里的位置（<br>、换行、这一段的字结束的地方） */
  end: number
  /** 直接写在这一段里（不在加粗、公式等里面）的 $ 在 html 里的位置 */
  dollars: number[]
  /** 光标 <wbr> 在 html 里的位置，这一行在它前面有几个字 */
  caret: { at: number; offset: number } | null
}

/** 一个段落：p，或紧凑列表项（字直接写在 <li> 里） */
interface Box {
  tag: string
  /** 开始标签从哪到哪 */
  open: number
  openEnd: number
  pending: boolean
  /** 这一段的字到哪（列表项里遇到子列表等块就完了） */
  inlineEnd: number
  /** 结束标签后面 */
  close: number
  lines: Line[]
}

/** 编辑区 HTML 里的段落和它们的每一行；预览、代码（<pre>）里的不看 */
function scan(html: string): Box[] {
  const re = new RegExp(TOKEN.source, 'g')
  const boxes: Box[] = []
  const open: { name: string; box?: Box; block?: boolean; skip?: boolean }[] = []
  let skip = 0
  const last = (b: Box): Line => b.lines[b.lines.length - 1]
  const newLine = (b: Box): void => void b.lines.push({ text: '', end: -1, dollars: [], caret: null })
  const endInline = (b: Box, at: number): void => {
    if (b.inlineEnd >= 0) return
    b.inlineEnd = at
    if (last(b).end < 0) last(b).end = at
  }
  /** 现在在哪一段的字里（direct：直接写在段落里，不在加粗等里面）；隔着块、这一段的字已经完了的不算 */
  const where = (): { box: Box; direct: boolean } | null => {
    if (skip) return null
    for (let i = open.length - 1; i >= 0; i--) {
      const o = open[i]
      if (o.block) return null
      if (o.box) return o.box.inlineEnd < 0 ? { box: o.box, direct: i === open.length - 1 } : null
    }
    return null
  }
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[0].startsWith('<!--')) continue
    if (!m[2]) {
      const at = where()
      if (!at) continue
      let l = last(at.box)
      for (let k = 0; k < m[0].length; k++) {
        const ch = m[0][k]
        if (ch === '\n') {
          l.end = m.index + k
          newLine(at.box)
          l = last(at.box)
        } else if (ch !== '​') {
          if (ch === '$' && at.direct) l.dollars.push(m.index + k)
          l.text += ch
        }
      }
      continue
    }
    const name = m[2].toLowerCase()
    if (m[1]) {
      const i = open.map((o) => o.name).lastIndexOf(name)
      if (i < 0) continue
      for (const o of open.slice(i).reverse()) {
        if (o.skip) skip--
        if (o.box) {
          endInline(o.box, m.index)
          o.box.close = re.lastIndex
        }
      }
      open.length = i
      continue
    }
    const at = where()
    if (name === 'br' || name === 'wbr' || name === 'input' || VOID.has(name) || m[3].trimEnd().endsWith('/')) {
      if (!at) continue
      const l = last(at.box)
      if (name === 'br') {
        l.end = m.index
        newLine(at.box)
      } else if (name === 'wbr') l.caret = { at: m.index, offset: l.text.length }
      // 任务列表的勾选框不算字
      else if (name !== 'input') l.text += '■'
      continue
    }
    if (skip) {
      skip++
      open.push({ name, skip: true })
      continue
    }
    const box = name === 'p' || name === 'li'
    if (!box && !BLOCK.has(name)) {
      // 行内元素；行内公式等的预览里的字不看
      const preview = /\bvditor-ir__preview\b/.test(m[3])
      if (preview) skip++
      open.push({ name, skip: preview })
      continue
    }
    // 块：外面那个列表项开头的字到这里就完了
    const outer = open.findLast((o) => o.box)?.box
    if (outer) endInline(outer, m.index)
    if (!box) {
      // 代码块、公式块、HTML 块的代码（<pre>）和它们的预览里的不看
      const hidden = name === 'pre' || /\bvditor-ir__preview\b/.test(m[3])
      if (hidden) skip++
      open.push({ name, block: true, skip: hidden })
      continue
    }
    const b: Box = { tag: name, open: m.index, openEnd: re.lastIndex, pending: PENDING_ATTR.test(m[3]), inlineEnd: -1, close: html.length, lines: [] }
    newLine(b)
    boxes.push(b)
    open.push({ name, box: b })
  }
  for (const b of boxes) endInline(b, b.close)
  return boxes
}

/** 一行只有 $$（前后可以有空格） */
const dollarLine = (l: Line): boolean => l.text.trim() === '$$'
/** 一行开头是 $$：只有 $$，或者后面的字没经过 Lute 重画就进来了（见 watchDollars 的 onInput）；存下来都会开始一个公式块 */
const opensMath = (l: Line): boolean => /^\s*\$\$/.test(l.text)

/** 光标紧跟在行首刚打的 $$ 后面：这一行只有直接写在段落里的这两个 $，光标后面没有字了 */
const justTyped = (html: string, l: Line): boolean =>
  dollarLine(l) && l.dollars.length === 2 && !!l.caret && html.slice(l.caret.at - 2, l.caret.at) === '$$' && !l.text.slice(l.caret.offset).trim()

/**
 * 重画前（Vditor 交给 Lute 的 HTML）：行首刚打的 $$（见 justTyped）、标着 PENDING 的段落里还只有 $$ 的一行（光标在别处时整篇、整个列表重画也一样，
 * 不然落单的 $$ 会把后面的段落都吞进公式块）换成占位的字，Lute 就不把它画成公式块。HTML 里本来就有这个字时不换
 */
export function holdTyped(html: string): string {
  if ((!html.includes('$$<wbr>') && !html.includes(PENDING)) || html.includes(HOLD)) return html
  const spots = scan(html)
    .flatMap((b) => b.lines.filter((l) => justTyped(html, l) || (b.pending && dollarLine(l) && l.dollars.length === 2)))
    .flatMap((l) => l.dollars)
    .sort((a, b) => a - b)
  let out = ''
  let from = 0
  for (const at of spots) {
    out += html.slice(from, at) + HOLD
    from = at + 1
  }
  return out + html.slice(from)
}

/** 重画后：占位的字换回 $，所在的段落标上 PENDING（重画出来的段落没有这个标记） */
export function releaseTyped(html: string): string {
  const marks = scan(html)
    .filter((b) => !b.pending && b.lines.some((l) => l.text.includes(HOLD)))
    .map((b) => b.open + 1 + b.tag.length)
  let out = html
  for (const at of marks.reverse()) out = `${out.slice(0, at)} ${PENDING}=""${out.slice(at)}`
  return out.split(HOLD).join('$')
}

/** 编辑器 Lute 里换掉的重画 */
export interface SpinLute {
  SpinVditorIRDOM(html: string): string
}

export interface HeldDollars {
  /** 换之前的重画：变成公式块时用它 */
  spin(html: string): string
  /** run 里 Vditor 的重画照原来的做（行首的 $$ 画成公式块）：接着打字时让 Vditor 自己把它变成公式块 */
  unheld(run: () => void): void
}

/** 给编辑器的 Lute 换上「行首刚打的 $$ 先不变成公式块」的重画（见文件开头）。在 keepHardBreaks 之后调用，它换上的重画照样用 */
export function holdDollars(lute: SpinLute): HeldDollars {
  const spin = lute.SpinVditorIRDOM.bind(lute)
  let bypass = false
  lute.SpinVditorIRDOM = (html) => {
    const held = bypass ? html : holdTyped(html)
    return held === html ? spin(html) : releaseTyped(spin(held))
  }
  return {
    spin,
    unheld(run) {
      bypass = true
      try {
        run()
      } finally {
        bypass = false
      }
    }
  }
}

const count = (s: string, sub: string): number => s.split(sub).length - 1
/** Lute 给空公式块自己放的光标 */
const EMPTY_MATH_CARET = /(<code data-type="math-block"[^>]*>)<wbr>/

/** 一段（<p>…</p>）交给 Lute 画：Lute 给空公式块自己放的光标去掉，原来有光标的留下 */
function spinBox(seg: string, spin: (html: string) => string): string {
  const want = count(seg, '<wbr>')
  let out = spin(seg)
  while (count(out, '<wbr>') > want && EMPTY_MATH_CARET.test(out)) out = out.replace(EMPTY_MATH_CARET, '$1')
  return want ? out : out.split('<wbr>').join('')
}

/** html 从 from 到 to（b 里的一截）：只有 $$ 的那一行里的光标挪到这一行最后，画出来在公式块里（和打完 $$ 马上变成公式块一样） */
function caretToEnd(html: string, b: Box, from: number, to: number): string {
  let seg = html.slice(from, to)
  for (const l of [...b.lines].reverse()) {
    if (!l.caret || !dollarLine(l)) continue
    seg = seg.slice(0, l.end - from) + '<wbr>' + seg.slice(l.end - from)
    seg = seg.slice(0, l.caret.at - from) + seg.slice(l.caret.at - from + '<wbr>'.length)
  }
  return seg
}

/** html 里标着 PENDING、有一行开头是 $$（还只有 $$，或者 $$ 后面的字没经过 Lute 重画）的段落 */
const pendingBoxes = (html: string): Box[] => (html.includes(PENDING) ? scan(html).filter((b) => b.pending && b.lines.some(opensMath)) : [])

/** html 里标着 PENDING 的段落有一行是 $$ 后面接着没经过 Lute 重画的字（不只有 $$ 了）：要照原来那样画成公式块 */
export const typedPast = (html: string): boolean => pendingBoxes(html).some((b) => b.lines.some((l) => opensMath(l) && !dollarLine(l)))

/**
 * html（编辑区的 HTML，或其中一段的 outerHTML）里标着 PENDING、还只有 $$ 的一行变成空公式块（$$ 后面已经有没经过 Lute 重画的字时变成有这些字的公式块）：
 * 这一段交给 Lute 照原来那样画
 * （spin：holdDollars 换之前的重画）。紧凑列表项只画它开头的字（任务的勾选框留着），后面的子列表不动——整个列表一起画时 Lute 会把子列表吞进公式块。
 * 光标在这一行里时放进公式块，在别的地方的不动。别的都不变；没有要变的时返回 html 本身
 */
export function closeDollarLines(html: string, spin: (html: string) => string): string {
  let out = html
  // 从后往前换，前面的位置不变（列表项开头的字和它的子列表里的段落不重叠）
  for (const b of pendingBoxes(html).reverse()) {
    const tag = html.slice(b.open, b.openEnd).replace(PENDING_ATTR, '')
    if (b.tag === 'li') {
      const inner = caretToEnd(html, b, b.openEnd, b.inlineEnd)
      const lead = /^(?:\s|<input\b[^>]*>)*/.exec(inner)?.[0] ?? ''
      out = out.slice(0, b.open) + tag + lead + spinBox(`<p data-block="0">${inner.slice(lead.length)}</p>`, spin) + out.slice(b.inlineEnd)
    } else out = out.slice(0, b.open) + spinBox(tag + caretToEnd(html, b, b.openEnd, b.close), spin) + out.slice(b.close)
  }
  return out
}

/** 光标前后的 HTML（同一段里：这一段开头到光标、光标到这一段结尾）：光标是不是在只有 $$ 的一行的最后（后面这一行没有字了） */
export function atDollarEnd(before: string, after: string): boolean {
  const line = scan(`<p>${before}<wbr>${after}</p>`)[0]?.lines.find((l) => l.caret)
  return !!line?.caret && dollarLine(line) && !line.text.slice(line.caret.offset).trim()
}

const elementOf = (n: Node): Element | null => (n instanceof Element ? n : n.parentElement)

/** 一截 DOM 的 HTML */
function htmlOf(r: Range): string {
  const div = document.createElement('div')
  div.appendChild(r.cloneContents())
  return div.innerHTML
}

/** watchDollars 要用的编辑器的几样 */
export interface DollarEditor {
  /** 编辑区（.vditor-reset） */
  root: HTMLElement
  held: HeldDollars
  /** 画出预览里的公式（Vditor.mathRender） */
  render(preview: HTMLElement): void
  /**
   * 编辑区没有焦点时变成了公式块，光标原来在这一段里：光标现在该在的地方（只有 $$ 的那一行的在公式块里）。选区没动（放不进去），
   * 编辑器记着的光标（焦点回来时放回去）要改成这里，不然按原来数的字放回去是在藏起来的 $$ 里
   */
  caretMoved(at: Range): void
}

/**
 * box（标着 PENDING 的段落）里只有 $$ 的一行变成空公式块（closeDollarLines），换掉这一段；开头已经不是 $$ 了的只去掉标记。
 * focused：编辑区有焦点，光标在这一段里时放回去（只有 $$ 的那一行里的放进公式块）；没有焦点时不碰选区（设选区会把焦点抢回来），告诉编辑器光标该在哪（caretMoved）。
 * 新的公式块的预览马上画出来（Vditor 画的时候也是）
 */
function closeBox(box: Element, ed: DollarEditor, focused: boolean): void {
  if (!pendingBoxes(box.outerHTML).length) {
    box.removeAttribute(PENDING)
    return
  }
  const sel = getSelection()
  const range = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null
  const inside = !!range && box.contains(range.startContainer)
  if (inside && range) {
    range.collapse(true)
    range.insertNode(document.createElement('wbr'))
  }
  const t = document.createElement('template')
  t.innerHTML = closeDollarLines(box.outerHTML, ed.held.spin)
  const nodes = Array.from(t.content.children)
  box.replaceWith(t.content)
  const wbrs = nodes.flatMap((n) => Array.from(n.querySelectorAll('wbr')))
  const wbr = wbrs[0]
  if (inside && wbr && sel) {
    // 和 Vditor 的 setRangeByWbr 一样：放在 <wbr> 旁边的字里
    const r = document.createRange()
    const prev = wbr.previousSibling
    const next = wbr.nextSibling
    if (next instanceof Text) r.setStart(next, 0)
    else if (prev instanceof Text) r.setStart(prev, prev.length)
    else r.setStartBefore(wbr)
    r.collapse(true)
    wbrs.forEach((w) => w.remove())
    if (focused) {
      sel.removeAllRanges()
      sel.addRange(r)
    } else ed.caretMoved(r)
  } else wbrs.forEach((w) => w.remove())
  for (const n of nodes)
    for (const p of Array.from(n.querySelectorAll<HTMLElement>('.vditor-ir__preview[data-render="2"]'))) {
      if (!p.querySelector('.language-math')) continue
      ed.render(p)
      p.setAttribute('data-render', '1')
    }
}

/** 选区碰到了 box：光标所在的段落就是它，或者选中的字里有它 */
function touches(box: Element, sel: Selection | null): boolean {
  if (!sel?.rangeCount) return false
  const r = sel.getRangeAt(0)
  return r.collapsed ? elementOf(r.startContainer)?.closest('p, li') === box : r.intersectsNode(box)
}

/** 会打出字的按键：字、空格、回车、Tab（⌘、Ctrl 组合的不算；输入法正在输入时的不管，上屏时 Lute 自己画成公式块） */
const typesSomething = (e: KeyboardEvent): boolean =>
  !e.isComposing && e.keyCode !== 229 && !e.metaKey && !e.ctrlKey && (e.key.length === 1 || e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey))

/**
 * 编辑器里还没变成公式块的 $$（见文件开头）。el：Vditor 挂载的元素；editor()：编辑器准备好了时给出要用的几样。
 * 按键在捕获阶段先于 Vditor 和 editorKeys.ts 看（要在 handleEditorKey 之前挂上）。返回取消的函数
 */
export function watchDollars(el: HTMLElement, editor: () => DollarEditor | null): () => void {
  const pending = (ed: DollarEditor): Element[] => Array.from(ed.root.querySelectorAll(`[${PENDING}]`))
  const onKey = (e: KeyboardEvent): void => {
    const ed = editor()
    if (!ed) return
    // ⌘S 保存：变成空公式块，光标在 $$ 后面的放进公式块（存下来的内容按 closeDollarLines 算，和这里一样）
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
      pending(ed).forEach((box) => closeBox(box, ed, document.activeElement === ed.root))
      return
    }
    if (!typesSomething(e)) return
    const sel = getSelection()
    if (!sel?.rangeCount || !sel.isCollapsed) return
    const r = sel.getRangeAt(0)
    const box = elementOf(r.startContainer)?.closest('p, li')
    if (!box?.hasAttribute(PENDING) || !ed.root.contains(box)) return
    const before = document.createRange()
    before.selectNodeContents(box)
    before.setEnd(r.startContainer, r.startOffset)
    const after = document.createRange()
    after.selectNodeContents(box)
    after.setStart(r.startContainer, r.startOffset)
    if (!atDollarEnd(htmlOf(before), htmlOf(after))) return
    // 接着打字：照原来那样让 Vditor 画成公式块（光标在里面），这个键再由 Vditor、浏览器打在公式块里
    ed.held.unheld(() => ed.root.dispatchEvent(new Event('input', { bubbles: true })))
    // Vditor 没有重画（它看光标前后都是空格时不画）：自己换
    if (box.isConnected && box.hasAttribute(PENDING)) closeBox(box, ed, true)
  }
  // 字没经过正常的按键进了 $$ 后面（输入法直接上屏的 “ ‘ 《、从别的程序拖进来的字），Vditor 也没重画（Vditor 的 input 先看）：自己照原来那样画成公式块。
  // 输入法正在输入时不管（上屏时 Vditor 会重画）
  const onInput = (e: Event): void => {
    const ed = editor()
    if (!ed || (e instanceof InputEvent && e.isComposing)) return
    const sel = getSelection()
    const box = sel?.rangeCount ? elementOf(sel.getRangeAt(0).startContainer)?.closest('p, li') : null
    if (box?.hasAttribute(PENDING) && ed.root.contains(box) && typedPast(box.outerHTML)) closeBox(box, ed, document.activeElement === ed.root)
  }
  // 光标离开了这一段：变成空公式块
  const onSelection = (): void => {
    const ed = editor()
    if (!ed || document.activeElement !== ed.root) return
    for (const box of pending(ed)) if (!touches(box, getSelection())) closeBox(box, ed, true)
  }
  // 编辑区失去焦点（切到别的标签、文件树、查找栏……）：变成空公式块。切到别的窗口不算（回来时焦点、光标原样还回来）
  const onBlur = (e: FocusEvent): void => {
    const ed = editor()
    if (!ed || e.target !== ed.root || !document.hasFocus()) return
    pending(ed).forEach((box) => closeBox(box, ed, false))
  }
  el.addEventListener('keydown', onKey, true)
  el.addEventListener('input', onInput)
  document.addEventListener('selectionchange', onSelection)
  el.addEventListener('focusout', onBlur)
  return () => {
    el.removeEventListener('keydown', onKey, true)
    el.removeEventListener('input', onInput)
    document.removeEventListener('selectionchange', onSelection)
    el.removeEventListener('focusout', onBlur)
  }
}
