// Markdown 编辑器（Vditor 即时渲染）的按键，在 Vditor 之前处理（#16）：
// Tab 缩进列表、加粗等不跨段、⇧⌘Z 重做、⌥⌘7/8/9 不切换编辑模式、⇧↵ 换行不分段

const IS_MAC = navigator.userAgent.includes('Mac')

/** macOS 上的 ⌘、Windows 上的 Ctrl（和 Vditor 认的一样：另一个也按着时不算）。macOS 上的 Ctrl+D、Ctrl+K 是系统的编辑键，不能当成 ⌘ */
export function isMod(e: KeyboardEvent | MouseEvent): boolean {
  return IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
}

export const MULTI_LINE_TIP = '加粗、斜体等只能用在同一段文字里'

/** 加粗 ⌘B、斜体 ⌘I、删除线 ⌘D、行内代码 ⌘G、链接 ⌘K */
const FORMAT_KEYS = new Set(['b', 'i', 'd', 'g', 'k'])
/** 「一段」：段落、列表项、标题、表格的一格；别的（代码块、公式块…）按 Vditor 的块算 */
const LINE = 'p, li, h1, h2, h3, h4, h5, h6, td, th'
/** 这些地方的 Tab 交给 Vditor：代码、公式、HTML 块里插入 4 个空格（选项 tab，没选中文字时），表格里跳到下一格 */
const VDITOR_TAB = '[data-type="code-block"], [data-type="math-block"], [data-type="html-block"], td, th'
/** 这些地方的 ⇧↵ 交给 Vditor（和回车一样）：代码、公式、HTML 块里是普通的换行，表格的格子里插入 <br>（存成 <br />，GitHub 上格子里也换行） */
const VDITOR_BREAK = VDITOR_TAB
/** 行内元素里能换行的地方：加粗、斜体、删除线、链接文字（行内代码、公式、** 等标记里不能） */
const BREAK_INSIDE = 'strong, em, s, .vditor-ir__link'
/** 列表项里的子列表等：⇧↵ 时光标后面先遇到它们，说明这一行后面没有字了 */
const BLOCK_TAGS = new Set(['UL', 'OL', 'P', 'BLOCKQUOTE', 'DIV', 'PRE', 'TABLE'])

const elementOf = (n: Node): Element | null => (n instanceof Element ? n : n.parentElement)
const lineOf = (n: Node): Element | null => {
  const el = elementOf(n)
  return el?.closest(LINE) ?? el?.closest('[data-block]') ?? null
}

/**
 * 加粗、斜体等之前检查编辑器 root 里的选区：Vditor 把选中的文字拼起来再包上 **，选区跨了几段时这几段会被并成一段。
 * 三击选中一行（选区结尾落在下一段的最开头）收回到这一行，返回 true；真的跨了几段返回 false（不要加格式）。没选中文字时不管。
 * 标题的「## 」、任务的勾选框不算这一行的文字：选区从它们前面开始时挪到后面（不然它们被包进 ** 里，标题、任务就没了）
 */
export function clampToLine(root: Element): boolean {
  const sel = getSelection()
  if (!sel?.rangeCount) return true
  const r = sel.getRangeAt(0)
  if (r.collapsed || !root.contains(r.commonAncestorContainer)) return true
  const a = lineOf(r.startContainer)
  const b = lineOf(r.endContainer)
  if (!a || !b) return false
  let changed = false
  if (a !== b) {
    // 列表项里套着的子列表不算这一行
    const nested = Array.from(a.children).find((c) => c.tagName === 'UL' || c.tagName === 'OL')
    // 这一行结尾到选区结尾之间没有字才是三击（一直选到第三段开头的，中间整段都选上了）
    const gap = document.createRange()
    if (nested) gap.setStartBefore(nested)
    else gap.setStartAfter(a)
    gap.setEnd(r.endContainer, r.endOffset)
    if (gap.toString().replace(/[​\s]/g, '')) return false
    if (nested) r.setEndBefore(nested)
    else r.setEnd(a, a.childNodes.length)
    changed = true
  }
  const lead = a.querySelector(':scope > .vditor-ir__marker--heading, :scope > input[type="checkbox"]')
  if (lead && r.intersectsNode(lead)) {
    // 勾选框后面的空格也跳过（** 后面紧跟空格就不是加粗了）
    const next = lead.nextSibling
    if (next instanceof Text) r.setStart(next, next.data.length - next.data.trimStart().length)
    else r.setStartAfter(lead)
    changed = true
  }
  if (changed) {
    sel.removeAllRanges()
    sel.addRange(r)
  }
  return true
}

/** el 开头到光标有几个字 */
function offsetIn(el: Element, r: Range): number {
  const before = document.createRange()
  before.setStart(el, 0)
  before.setEnd(r.startContainer, r.startOffset)
  return before.toString().length
}

/** 光标在行内代码、公式、** 等标记里（那里不能换行）时，挪到这个行内元素的前面（光标在它最前面时）或后面 */
function outOfInline(r: Range, line: Element): void {
  let node: Element | null = null
  for (let n = elementOf(r.startContainer)?.closest('.vditor-ir__node'); n && n !== line && line.contains(n); n = n.parentElement?.closest('.vditor-ir__node'))
    node = n
  if (!node) return
  const holder = elementOf(r.startContainer)?.closest(`${BREAK_INSIDE}, .vditor-ir__marker, code`) ?? null
  const at = offsetIn(holder ?? node, r)
  if (holder?.matches(BREAK_INSIDE) && at > 0 && at < (holder.textContent?.length ?? 0)) return
  if (at === 0) r.setStartBefore(node)
  else r.setStartAfter(node)
  r.collapse(true)
}

/** 光标后面这一行还有没有东西（字、图片、别的 <br>）：没有时换行后要放一个占位的 <br> */
function lineEndsAt(r: Range, line: Element): boolean {
  const rest = document.createRange()
  rest.setStart(r.endContainer, r.endOffset)
  rest.setEnd(line, line.childNodes.length)
  const walker = document.createTreeWalker(rest.cloneContents(), NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Text) {
      if (/[^\s​]/.test(n.data)) return false
    } else if (n instanceof Element) {
      if (n.tagName === 'BR' || n.tagName === 'IMG') return false
      if (BLOCK_TAGS.has(n.tagName)) return true
    }
  }
  return true
}

/**
 * ⇧↵：在 line（段落、列表项的这一段）里光标处换行，不分段。插入 <br>（Vditor 画硬换行也用 <br>），保存成行尾两个空格（见 markdownBreaks.ts）。
 * 选中了这一段里的字时换掉它们；选区跨了几段时什么都不做。光标在这一段最前面时只删掉选中的字：Markdown 的段落不能以换行开头。
 * 行内代码、公式、** 等标记里不能换行，换到这个行内元素的前面或后面（加粗、链接文字的中间可以，见 outOfInline）。
 * 这一行后面没有字了时再放一个 <br> 占位：结尾的 <br> 浏览器不显示成新的一行，光标会留在上一行（转 Markdown 时占位的去掉）。
 * 返回有没有改内容
 */
export function insertLineBreak(line: Element): boolean {
  const sel = getSelection()
  if (!sel?.rangeCount) return false
  const r = sel.getRangeAt(0).cloneRange()
  if (!line.contains(r.startContainer) || !line.contains(r.endContainer) || lineOf(r.startContainer) !== lineOf(r.endContainer)) return false
  const deleted = !r.collapsed
  if (deleted) r.deleteContents()
  outOfInline(r, line)
  const before = document.createRange()
  before.setStart(line, 0)
  before.setEnd(r.startContainer, r.startOffset)
  if (before.toString().replace(/[\s​]/g, '')) {
    const br = document.createElement('br')
    r.insertNode(br)
    r.setStartAfter(br)
    r.collapse(true)
    if (lineEndsAt(r, line)) {
      r.insertNode(document.createElement('br'))
      r.collapse(true)
    }
  } else if (!deleted) return false
  sel.removeAllRanges()
  sel.addRange(r)
  return true
}

/** 点隐藏的原生工具条按钮；force：去掉「不可用」（缩进按钮在光标进了列表约 200ms 后 Vditor 才把它设为可用） */
function clickTool(host: Element, type: string, force = false): void {
  const btn = host.querySelector(`.vditor-toolbar [data-type="${type}"]`)
  if (force) btn?.classList.remove('vditor-menu--disabled')
  btn?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

/**
 * 编辑器的 keydown（捕获阶段，先于 Vditor）。host：Vditor 挂载的元素；tip：Vditor 的小提示；
 * edit：这里直接改内容（⇧↵）时用它包着 change（返回有没有改），让 Vditor 记撤销、报告新内容
 */
export function handleEditorKey(e: KeyboardEvent, host: Element, tip: (text: string) => void, edit: (change: () => boolean) => void): void {
  // 输入法正在输入时（拼音还没上屏）的按键不管
  if (e.isComposing) return
  const sel = getSelection()
  const at = sel?.rangeCount ? elementOf(sel.getRangeAt(0).startContainer) : null
  if (!at || !host.contains(at) || !at.closest('.vditor-ir .vditor-reset')) return
  const mod = isMod(e)
  const stop = (): void => {
    e.preventDefault()
    e.stopPropagation()
  }
  // ⌥⌘7 / 8 / 9：Vditor 用来切到所见即所得 / 即时渲染 / 分屏，切走了就回不来
  if (mod && e.altKey && !e.shiftKey && /^Digit[789]$/.test(e.code)) return stop()
  // ⇧⌘Z 重做（Vditor 只认 ⌘Y；交给系统的「重做」会绕过 Vditor 的撤销记录）
  if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
    stop()
    clickTool(host, 'redo')
    return
  }
  if (mod && !e.shiftKey && !e.altKey && FORMAT_KEYS.has(e.key.toLowerCase())) {
    if (!clampToLine(host)) {
      stop()
      tip(MULTI_LINE_TIP)
    }
    return
  }
  // ⇧↵：段落、列表项、引用里换行不分段（insertLineBreak）。Vditor 的回车都不管 ⇧↵，交给浏览器时插入的换行存成软换行（GitHub 上两行连成一行），
  // 在一段最后按还看不见（光标留在这一行，接着打的字也在这一行）。代码、公式、HTML 块和表格的格子照旧交给 Vditor；
  // 标题只能有一行（# 标题的下一行就是正文了），什么都不做。输入法正在输入（keyCode 229）时不管
  if (e.key === 'Enter' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
    if (e.keyCode === 229 || at.closest(VDITOR_BREAK)) return
    const line = at.closest('p, li, h1, h2, h3, h4, h5, h6')
    if (!line) return
    stop()
    if (!/^H\d$/.test(line.tagName)) edit(() => insertLineBreak(line))
    return
  }
  if (e.key !== 'Tab' || e.metaKey || e.ctrlKey || e.altKey) return
  const block = at.closest(VDITOR_TAB)
  if (block && (sel?.isCollapsed || block.matches('td, th'))) return
  // 列表项里光标在哪都能缩进 / 减少缩进；段落、标题、引用里 Tab 什么都不做（Markdown 没有段首缩进，开头的空格会让整段变成代码块），光标留在编辑器里。
  // 代码、公式、HTML 块里选中了文字时也什么都不做：Vditor 会把选中的（可能一直到后面几段）整个换成 4 个空格
  stop()
  if (!block && at.closest('li')) clickTool(host, e.shiftKey ? 'outdent' : 'indent', true)
}
