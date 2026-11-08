import { isMod } from './editorKeys'
import { LINK_PLACEHOLDER, linkUrl, wordAt } from './markdownFormat'

/**
 * Markdown 编辑器（Vditor 即时渲染）的 ⌘B / ⌘I / ⌘D / ⌘K（工具条的「加粗」按钮和 ⌘B 一样），在 Vditor 和 editorKeys.ts 之前看按键，Vditor 做完之后再收个尾：
 * - ⌘B / ⌘I 没选中文字、光标在一个词中间（markdownFormat.ts 的 wordAt：连着的汉字、连着的字母数字）：先选中整个词，Vditor 照选中了文字那样加，
 *   之后光标放回词里原来那个字前面（原来 Vditor 在光标处插一对空的 **，把词拆开、存成「t****wo」）。光标在加粗的词里再按一次 Vditor 自己去掉；
 * - 在词的开头、结尾、空格旁边照旧插一对空的记号（**** / ** / ~~~~）接着打字。没打字光标就离开了（点别处、方向键……）时去掉它们；
 *   还在记号中间时再按一次同样的键也去掉；按了回车、Tab、退格、⌥⌘1–6 等别的键（typing 以外的）先去掉（退格、Delete 就只是去掉它们）；
 *   保存、取内容时还在的不算（strip）：文件里不会存下落单的「****」；
 * - ⌘K 选中了文字：Vditor 写成 [字](https://)、光标在 https:// 后面，接着粘贴网址就成了 https://https://…。现在选中占位的 https://，
 *   打字、粘贴就换掉它（地址里选中了字再粘贴，就是换掉选中的字）；选中的字本身是网址时直接当地址（[网址](网址)），选中链接的字（可以接着打字换个说法）。没选中文字时照旧（光标在 [] 里先写字）
 * 选区、光标是一下子换的（和 Vditor 自己放光标一样），没有过渡
 */

/** 键 → Vditor 工具条按钮的 data-type */
const TYPES: Record<string, Format> = { b: 'bold', i: 'italic', d: 'strike', k: 'link' }
type Format = 'bold' | 'italic' | 'strike' | 'link'
/** 光标在这种节点里时 Vditor 是去掉格式（工具条按钮亮着），这里不管 */
const NODES: Record<Format, string> = { bold: 'strong', italic: 'em', strike: 's', link: 'a' }
/** 没选中文字时 Vditor 插入的一对空记号（光标在中间） */
const MARKS: Record<Exclude<Format, 'link'>, string> = { bold: '****', italic: '**', strike: '~~~~' }
/** 标记、行内代码、代码块、预览里的字不算词（编辑区本身也是个 pre，不能写 pre） */
const NOT_WORD = '.vditor-ir__marker, .vditor-ir__marker--pre, code, .vditor-ir__preview'
/** 「一段」（和 editorKeys.ts 的一样） */
const LINE = 'p, li, h1, h2, h3, h4, h5, h6, td, th'

const elementOf = (n: Node): Element | null => (n instanceof Element ? n : n.parentElement)

/**
 * 空记号中间按这个键是接着打字：看得见的字、空格、输入法，粘贴、保存，只按下修饰键（⌘S 之前的 ⌘），挪光标（光标离开时 onSelection 去掉）。
 * 别的键（回车、Tab、退格、⌥⌘1–6……）Vditor 会把这一段分开、重画，记号就认不出来了（光标不在中间、这一段换成了新的节点），「****」留下、存进文件
 */
const typing = (e: KeyboardEvent): boolean =>
  e.isComposing ||
  e.keyCode === 229 ||
  /^(Shift|Meta|Control|Alt|CapsLock|Dead|Arrow|Page|Home|End)/.test(e.key) ||
  (isMod(e) ? !e.altKey && /^[sv]$/i.test(e.key) : e.key.length === 1 && !e.ctrlKey && !e.metaKey)

/** el 开头到 (node, offset) 有几个字（UTF-16） */
function offsetIn(el: Node, node: Node, offset: number): number {
  const r = document.createRange()
  r.setStart(el, 0)
  r.setEnd(node, offset)
  return r.toString().length
}

/** el 里第 at 个字（textContent 里数）那里：[文本节点, 节点里的位置] */
function pointAt(el: Node, at: number): [Text, number] | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let left = at
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (left <= n.length) return [n, left]
    left -= n.length
  }
  return null
}

/** 删掉 el 里 textContent 的 [from, to) 这几个字 */
function deleteText(el: Node, from: number, to: number): void {
  const a = pointAt(el, from)
  const b = pointAt(el, to)
  if (!a || !b) return
  const r = document.createRange()
  r.setStart(a[0], a[1])
  r.setEnd(b[0], b[1])
  r.deleteContents()
}

/** 光标放到 el 里第 at 个字（textContent 里数）前面 */
function caretAt(el: Node, at: number): void {
  const p = pointAt(el, at)
  const sel = getSelection()
  if (!p || !sel) return
  const r = document.createRange()
  r.setStart(p[0], p[1])
  r.collapse(true)
  sel.removeAllRanges()
  sel.addRange(r)
}

/** 选中 node（一个元素）里的字 */
function selectText(node: Element): void {
  const text = node.firstChild
  const sel = getSelection()
  if (!(text instanceof Text) || node.childNodes.length !== 1 || !sel) return
  const r = document.createRange()
  r.setStart(text, 0)
  r.setEnd(text, text.length)
  sel.removeAllRanges()
  sel.addRange(r)
}

/** 还没打字的一对空记号：在 line（一段）的 textContent 里从 start 开始的 marks */
interface Pending {
  line: Element
  start: number
  marks: string
}

export interface FormatCtx {
  /** Vditor 的编辑区（ir.element） */
  root: HTMLElement
}

export interface FormatKeys {
  /** 工具条的「加粗」按钮：和 ⌘B 一样（光标在词里加整个词、空记号没打字不存）。run 点 Vditor 的按钮，没加（给了提示）时返回 false */
  apply(type: 'bold', run: () => boolean): void
  /** 取内容时：还没打字的空记号去掉（html 是编辑区现在的 innerHTML） */
  strip(html: string): string
  stop(): void
}

/** el：Vditor 挂载的元素（隐藏的工具条也在里面）；ctx：编辑器准备好了才有 */
export function watchFormatKeys(el: HTMLElement, ctx: () => FormatCtx | null): FormatKeys {
  let pending: Pending | null = null

  /** 还在、记号还没被打字改掉 */
  const alive = (p: Pending): boolean => p.line.isConnected && p.line.textContent?.slice(p.start, p.start + p.marks.length) === p.marks
  /** 光标（没选中文字）在这对记号中间 */
  const inMarks = (p: Pending): boolean => {
    const sel = getSelection()
    const r = sel?.rangeCount ? sel.getRangeAt(0) : null
    return Boolean(r?.collapsed && p.line.contains(r.startContainer) && offsetIn(p.line, r.startContainer, r.startOffset) === p.start + p.marks.length / 2)
  }
  /**
   * 去掉空记号。不告诉 Vditor：内容就回到了插记号之前（取内容时本来就不算它们），不用再记一步撤销、报告一次，标签也不会闪一下「未保存」
   * （插记号后 Vditor 还没记撤销的话，到时候记下的就是去掉之后的）
   */
  const drop = (p: Pending): void => {
    pending = null
    deleteText(p.line, p.start, p.start + p.marks.length)
  }

  /** Vditor 处理完这个按键之后（冒泡回到 el 时）再做 fn；按键被别处拦下了就不做 */
  const after = (e: KeyboardEvent, fn: () => void): void => {
    const once = (ev: Event): void => {
      el.removeEventListener('keydown', once)
      if (ev === e) fn()
    }
    el.addEventListener('keydown', once)
  }

  /**
   * 要加 type 格式了（Vditor 还没动）：光标在词中间时先选中整个词。返回 Vditor 加好之后要做的（光标放回词里、记下插的空记号、⌘K 选中占位）；
   * 'done'：光标还在刚插的空记号中间，这次是去掉它们（和「源码 + 预览」里再按一次一样），已经做完了，不要交给 Vditor
   */
  const before = (type: Format): 'done' | (() => void) | null => {
    const c = ctx()
    const sel = getSelection()
    if (!c || !sel?.rangeCount) return null
    const r = sel.getRangeAt(0)
    if (!c.root.contains(r.startContainer)) return null
    if (pending && type !== 'link' && pending.marks === MARKS[type] && alive(pending) && inMarks(pending)) {
      drop(pending)
      return 'done'
    }
    // Vditor 要去掉这个格式（光标在加粗等里面）：照旧
    const current = el.querySelector(`.vditor-toolbar [data-type="${type}"]`)?.classList.contains('vditor-menu--current')
    if (current || elementOf(r.startContainer)?.closest(`[data-type="${NODES[type]}"]`)) return null
    if (type === 'link') {
      const text = r.toString()
      return text ? () => fitLink(text) : null
    }
    if (!r.collapsed) return null
    const node = r.startContainer
    const word = (type === 'bold' || type === 'italic') && node instanceof Text && !node.parentElement?.closest(NOT_WORD) ? wordAt(node.data, r.startOffset) : null
    if (word && node instanceof Text) {
      // 选中整个词交给 Vditor，加好之后光标放回原来那个字前面
      const at = r.startOffset - word[0]
      const text = node.data.slice(word[0], word[1])
      r.setStart(node, word[0])
      r.setEnd(node, word[1])
      sel.removeAllRanges()
      sel.addRange(r)
      return () => {
        // Vditor 加好之后选中的还是这个词（在 ** 里面）
        const s = getSelection()
        const done = s?.rangeCount ? s.getRangeAt(0) : null
        const line = done ? elementOf(done.startContainer)?.closest(LINE) : null
        if (done && line && done.toString() === text) caretAt(line, offsetIn(line, done.startContainer, done.startOffset) + at)
      }
    }
    const marks = MARKS[type]
    return () => {
      // Vditor 插好了一对空记号、光标在中间：记下来，没打字就离开时去掉
      const s = getSelection()
      const now = s?.rangeCount ? s.getRangeAt(0) : null
      const line = now?.collapsed ? elementOf(now.startContainer)?.closest(LINE) : null
      if (!now || !line || !c.root.contains(line)) return
      const p = { line, start: offsetIn(line, now.startContainer, now.startOffset) - marks.length / 2, marks }
      pending = p.start >= 0 && alive(p) ? p : null
    }
  }

  const onKey = (e: KeyboardEvent): void => {
    const type = !e.isComposing && isMod(e) && !e.shiftKey && !e.altKey ? TYPES[e.key.toLowerCase()] : undefined
    if (!type && pending && !typing(e) && alive(pending) && inMarks(pending)) {
      // 空记号中间按了别的键：先去掉记号再交给 Vditor；退格、Delete 就只是去掉它们（和没按 ⌘B 一样）
      drop(pending)
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault()
        e.stopPropagation()
      }
      return
    }
    const then = type ? before(type) : null
    if (then === 'done') {
      e.preventDefault()
      e.stopPropagation()
    } else if (then) after(e, then)
  }

  /** ⌘K 之后：光标在 Vditor 刚插的链接里；选中的字是网址时当地址、选中链接的字，不然选中地址的占位 */
  const fitLink = (text: string): void => {
    const s = getSelection()
    const a = s?.rangeCount ? elementOf(s.getRangeAt(0).startContainer)?.closest('.vditor-ir__node[data-type="a"]') : null
    const label = a?.querySelector(':scope > .vditor-ir__link')
    const dest = a?.querySelector(':scope > .vditor-ir__marker--link')
    if (!label || !dest || dest.textContent !== LINK_PLACEHOLDER) return
    const url = linkUrl(text)
    if (url) dest.textContent = url
    selectText(url ? label : dest)
  }

  // 链接的地址里选中了一段（⌘K 之后选中的 https://）再粘贴：直接换掉选中的字。Vditor 看到选中了字、粘贴的是网址时写成 [选中的](网址)，
  // 地址里就又套了一个链接（[字]([https://](网址))）
  const onPaste = (e: ClipboardEvent): void => {
    const data = e.clipboardData
    const text = data?.getData('text/plain').trim() ?? ''
    const sel = getSelection()
    const r = sel?.rangeCount ? sel.getRangeAt(0) : null
    if (!r || r.collapsed || !text || text.includes('\n') || data?.files.length) return
    const dest = elementOf(r.startContainer)?.closest('.vditor-ir__marker--link')
    if (!dest?.contains(r.endContainer) || !ctx()) return
    e.preventDefault()
    e.stopPropagation()
    document.execCommand('insertText', false, text)
  }

  // 没打字就离开了空记号（光标挪走、选中了别的）：去掉
  const onSelection = (): void => {
    if (!pending) return
    if (!alive(pending)) pending = null
    else if (!inMarks(pending)) drop(pending)
  }

  el.addEventListener('keydown', onKey, true)
  el.addEventListener('paste', onPaste, true)
  document.addEventListener('selectionchange', onSelection)
  return {
    apply(type, run) {
      const then = before(type)
      if (then !== 'done' && run()) then?.()
    },
    strip(html) {
      const p = pending
      const root = ctx()?.root
      if (!p || !root || !alive(p) || html !== root.innerHTML) return html
      // 在编辑区的副本里去掉（光标还在中间时屏幕上不动，接着打字照样加粗）
      const path: number[] = []
      for (let n: Node = p.line; n !== root; n = n.parentNode!) path.unshift(Array.prototype.indexOf.call(n.parentNode!.childNodes, n))
      const copy = root.cloneNode(true)
      const line = path.reduce<Node>((n, i) => n.childNodes[i], copy)
      deleteText(line, p.start, p.start + p.marks.length)
      return (copy as Element).innerHTML
    },
    stop() {
      el.removeEventListener('keydown', onKey, true)
      el.removeEventListener('paste', onPaste, true)
      document.removeEventListener('selectionchange', onSelection)
    }
  }
}
