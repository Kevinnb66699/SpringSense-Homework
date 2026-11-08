// Markdown 编辑器（Vditor 即时渲染）的按键，在 Vditor 之前处理（#16）：
// Tab 缩进列表、加粗等不跨段、加粗等两头的标点挪到外面（#35）、⇧⌘Z 重做、⌥⌘7/8/9 不切换编辑模式、⇧↵ 换行不分段、
// 代码块开头的退格、标题开头（setext 标题的最后）和子列表里空的一项按回车（editorBlocks.ts）
import { blockKey, lineAbove, lineBelow } from './editorBlocks'
import { emphasisSpan, PUNCT_ONLY_TIP, type LineCell } from './markdownEmphasis'
// ⇧↵ 不换行时的提示和「源码 + 预览」模式的一样
import { BREAK_ACROSS_TIP, HEADING_BREAK_TIP } from './markdownSource'

const IS_MAC = navigator.userAgent.includes('Mac')

/** macOS 上的 ⌘、Windows 上的 Ctrl（和 Vditor 认的一样：另一个也按着时不算）。macOS 上的 Ctrl+D、Ctrl+K 是系统的编辑键，不能当成 ⌘ */
export function isMod(e: KeyboardEvent | MouseEvent): boolean {
  return IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
}

export const MULTI_LINE_TIP = '加粗、斜体等只能用在同一段文字里'
const ACROSS_BREAK_TIP = '加粗、斜体等不能跨过 ⇧↵ 的换行，请一行一行分别加'

/** 加粗 ⌘B、斜体 ⌘I、删除线 ⌘D、行内代码 ⌘G、链接 ⌘K */
const FORMAT_KEYS = new Set(['b', 'i', 'd', 'g', 'k'])
/** 其中加粗、斜体、删除线（Vditor 工具条按钮的 data-type）：两头的标点挪到外面（fitEmphasis） */
const EMPHASIS_KEYS: Record<string, Emphasis> = { b: 'bold', i: 'italic', d: 'strike' }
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

/** 选区里有没有 ⇧↵ 的换行（<br> 后面还选中了字） */
function crossesBreak(r: Range): boolean {
  const walker = document.createTreeWalker(r.cloneContents(), NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  let br = false
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Element && n.tagName === 'BR') br = true
    else if (br && n instanceof Text && /[^\s​]/.test(n.data)) return true
  }
  return false
}

/**
 * 加粗、斜体等之前检查编辑器 root 里的选区：Vditor 把选中的文字拼起来再包上 **，选区跨了几段时这几段会被并成一段，跨了 ⇧↵ 的换行时 <br> 被删掉、两行连成一行。
 * 三击选中一行（选区结尾落在下一段的最开头）收回到这一行，返回 null；真的跨了几段、跨了换行返回要给的提示（不要加格式）。没选中文字时不管。
 * 标题的「## 」、任务的勾选框不算这一行的文字：选区从它们前面开始时挪到后面（不然它们被包进 ** 里，标题、任务就没了）
 */
export function clampToLine(root: Element): string | null {
  const sel = getSelection()
  if (!sel?.rangeCount) return null
  const r = sel.getRangeAt(0)
  if (r.collapsed || !root.contains(r.commonAncestorContainer)) return null
  const a = lineOf(r.startContainer)
  const b = lineOf(r.endContainer)
  if (!a || !b) return MULTI_LINE_TIP
  let changed = false
  if (a !== b) {
    // 列表项里套着的子列表不算这一行
    const nested = Array.from(a.children).find((c) => c.tagName === 'UL' || c.tagName === 'OL')
    // 这一行结尾到选区结尾之间没有字才是三击（一直选到第三段开头的，中间整段都选上了）
    const gap = document.createRange()
    if (nested) gap.setStartBefore(nested)
    else gap.setStartAfter(a)
    gap.setEnd(r.endContainer, r.endOffset)
    if (gap.toString().replace(/[​\s]/g, '')) return MULTI_LINE_TIP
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
  // 表格格子里的 <br>（Vditor 在格子里按回车插入的）照旧
  if (!a.matches('td, th') && crossesBreak(r)) return ACROSS_BREAK_TIP
  if (changed) {
    sel.removeAllRanges()
    sel.addRange(r)
  }
  return null
}

export type Emphasis = 'bold' | 'italic' | 'strike'

/**
 * 加粗、斜体、删除线之前（clampToLine 之后）：选区两头的标点会让 GitHub 显示成星号时（`这是**「重点」**内容`），把选区收到标点里面，
 * Vditor 就写成 `这是「**重点**」内容`（规则见 markdownEmphasis.ts）。只选中了标点时返回提示（不要加格式）。
 * 已经是这种格式（工具条按钮亮着，Vditor 要去掉格式）时不管。读的是编辑区里这一行的字：** 等标记也在里面，和 Markdown 原文一样；
 * 公式等的预览不算，标记、行内代码里的字不挪
 */
export function fitEmphasis(root: Element, type: Emphasis): string | null {
  const sel = getSelection()
  if (!sel?.rangeCount) return null
  const r = sel.getRangeAt(0)
  if (r.collapsed || !root.contains(r.commonAncestorContainer)) return null
  if (root.querySelector(`.vditor-toolbar [data-type="${type}"]`)?.classList.contains('vditor-menu--current')) return null
  const line = elementOf(r.startContainer)?.closest(LINE)
  if (!line?.contains(r.endContainer)) return null
  const cells: LineCell[] = []
  const spots: ([Text, number] | null)[] = []
  // 列表项里的子列表等是这一行的结尾
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n instanceof Element && (n.matches('.vditor-ir__preview') || BLOCK_TAGS.has(n.tagName)) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  })
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Element) {
      if (n.tagName === 'BR') {
        cells.push(null)
        spots.push(null)
      }
    } else if (n instanceof Text) {
      const fixed = Boolean(n.parentElement?.closest('.vditor-ir__marker, code'))
      let at = 0
      for (const ch of n.data) {
        cells.push({ ch, fixed })
        spots.push([n, at])
        at += ch.length
      }
    }
  }
  const inside = (i: number): boolean => {
    const s = spots[i]
    return Boolean(s && r.comparePoint(s[0], s[1]) >= 0 && r.comparePoint(s[0], s[1] + (cells[i]?.ch.length ?? 0)) <= 0)
  }
  const start = cells.findIndex((_, i) => inside(i))
  if (start < 0) return null
  const end = cells.findLastIndex((_, i) => inside(i)) + 1
  const span = emphasisSpan(cells, start, end)
  if (!span) return PUNCT_ONLY_TIP
  const a = spots[span.start]
  const b = spots[span.end - 1]
  if ((span.start === start && span.end === end) || !a || !b) return null
  r.setStart(a[0], a[1])
  r.setEnd(b[0], b[1] + (cells[span.end - 1]?.ch.length ?? 0))
  sel.removeAllRanges()
  sel.addRange(r)
  return null
}

/** el 开头到光标有几个字 */
function offsetIn(el: Element, r: Range): number {
  const before = document.createRange()
  before.setStart(el, 0)
  before.setEnd(r.startContainer, r.startOffset)
  return before.toString().length
}

/**
 * 光标在行内代码、公式、** 等标记里（那里不能换行）时，挪到这个行内元素的前面或后面：开头的标记（**、[、`、$）里挪到前面，结尾的标记里挪到后面
 * （点在加粗的第一个字左边时，浏览器给的光标在开头的 ** 的最后）；行内代码、公式里在最前面时挪到前面，别的挪到后面。
 * 加粗、链接文字的中间可以换行，最前面、最后面也挪到外面。套着的行内元素一层一层往外挪
 */
function outOfInline(r: Range, line: Element): void {
  for (;;) {
    const el = elementOf(r.startContainer)
    const node = el?.closest('.vditor-ir__node')
    if (!node || node === line || !line.contains(node)) return
    let holder = el?.closest(`${BREAK_INSIDE}, .vditor-ir__marker, code`) ?? null
    if (holder && !node.contains(holder)) holder = null
    const at = offsetIn(holder ?? node, r)
    if (holder?.matches(BREAK_INSIDE) && at > 0 && at < (holder.textContent?.length ?? 0)) return
    // 标记：在内容（加粗的字、链接文字、代码）前面的是开头的标记
    const content = holder && !holder.matches(`${BREAK_INSIDE}, code`) ? Array.from(node.children).find((c) => c.matches(`${BREAK_INSIDE}, code`)) : undefined
    const front = holder && content ? Boolean(holder.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING) : at === 0
    if (front) r.setStartBefore(node)
    else r.setStartAfter(node)
    r.collapse(true)
  }
}

/** 光标紧挨着段落里的软换行（文件里本来的「\n」）时去掉它：⇧↵ 的 <br> 换掉它（软换行变成硬换行），不然多出一行、存成空行（分段） */
function dropSoftBreak(r: Range): void {
  const { startContainer: c, startOffset: i } = r
  if (c instanceof Text) {
    if (c.data[i] === '\n') c.deleteData(i, 1)
    else if (c.data[i - 1] === '\n') c.deleteData(i - 1, 1)
    return
  }
  const next = c.childNodes[i]
  const prev = c.childNodes[i - 1]
  if (next instanceof Text && next.data.startsWith('\n')) next.deleteData(0, 1)
  else if (prev instanceof Text && prev.data.endsWith('\n')) prev.deleteData(prev.length - 1, 1)
}

/** br 后面新的一行开头的空格、Tab（光标在空格前面按 ⇧↵ 时）删掉：Markdown 里行首的空格不算（Lute 重画时也删），屏幕上和存下来的一样，字不会过一下再往左跳 */
function trimLineStart(br: Element, line: Element): void {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  walker.currentNode = br
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Element) {
      if (n.tagName === 'BR' || n.tagName === 'IMG' || BLOCK_TAGS.has(n.tagName)) return
      continue
    }
    if (!(n instanceof Text)) continue
    const lead = /^[ \t]*/.exec(n.data)?.[0].length ?? 0
    if (lead) n.deleteData(0, lead)
    if (n.data.replace(/​/g, '')) return
  }
}

/** 光标前面这一行是空的、紧跟在一个 <br> 后面（连按第二次 ⇧↵）：返回那个 <br> */
function breakBefore(r: Range, line: Element): Element | null {
  const before = document.createRange()
  before.setStart(line, 0)
  before.setEnd(r.startContainer, r.startOffset)
  const walker = document.createTreeWalker(before.cloneContents(), NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  let last: Node | null = null
  let brs = 0
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const br = n instanceof Element && n.tagName === 'BR'
    if (br) brs++
    if (br || (n instanceof Element && n.tagName === 'IMG') || (n instanceof Text && /[^\s​]/.test(n.data))) last = n
  }
  // 复制出来的第几个 <br> 就是这一段里的第几个
  return last instanceof Element && last.tagName === 'BR' ? (line.querySelectorAll('br')[brs - 1] ?? null) : null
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

/** insertLineBreak 改了什么：没改；插入了换行（这一段不用重画）；连按两次要分段（让 Vditor 重画这一段，马上分成两段） */
export type LineBreak = false | 'break' | 'split'

/**
 * ⇧↵：在 line（段落、列表项的这一段）里光标处换行，不分段。插入 <br>（Vditor 画硬换行也用 <br>），保存成行尾两个空格（见 markdownBreaks.ts）。
 * 选中了这一段里的字时换掉它们；选区跨了几段时什么都不做。光标在这一段最前面时只删掉选中的字：Markdown 的段落不能以换行开头。
 * 行内代码、公式、** 等标记里不能换行，换到这个行内元素的前面或后面（加粗、链接文字的中间可以，见 outOfInline）。
 * 光标紧挨着文件里本来的软换行时把它换成 <br>；新的一行开头的空格删掉。
 * 这一行后面没有字了时再放一个 <br> 占位：结尾的 <br> 浏览器不显示成新的一行，光标会留在上一行（转 Markdown 时占位的去掉）。
 * 连按两次（光标在刚换出来的空行上）：段落里不能有空行，存下来就是分段，返回 'split' 让 Vditor 马上重画成两段；在加粗等里面时什么都不做（分段了加粗就断了）
 */
export function insertLineBreak(line: Element): LineBreak {
  const sel = getSelection()
  if (!sel?.rangeCount) return false
  const r = sel.getRangeAt(0).cloneRange()
  if (!line.contains(r.startContainer) || !line.contains(r.endContainer) || lineOf(r.startContainer) !== lineOf(r.endContainer)) return false
  const deleted = !r.collapsed
  if (deleted) r.deleteContents()
  outOfInline(r, line)
  dropSoftBreak(r)
  const before = document.createRange()
  before.setStart(line, 0)
  before.setEnd(r.startContainer, r.startOffset)
  let done: LineBreak = deleted && 'break'
  const filled = Boolean(before.toString().replace(/[\s​]/g, ''))
  const prev = filled ? breakBefore(r, line) : null
  if (filled && !line.contains(prev?.closest('.vditor-ir__node') ?? null)) {
    // 分段时前一行行尾的空格也去掉：Vditor 看光标前面是空格时不重画
    const text = prev?.previousSibling
    if (text instanceof Text) text.data = text.data.replace(/[ \t\n]+$/, '')
    const br = document.createElement('br')
    r.insertNode(br)
    r.setStartAfter(br)
    r.collapse(true)
    trimLineStart(br, line)
    if (!prev && lineEndsAt(r, line)) {
      r.insertNode(document.createElement('br'))
      r.collapse(true)
    }
    done = prev ? 'split' : 'break'
  }
  if (!done) return false
  sel.removeAllRanges()
  sel.addRange(r)
  return done
}

/** 光标所在的一段（段落、列表项、标题、表格的一格）：selectionchange 时和上一次比，离开了那一段就 dropTrailingBreak */
export function caretLine(root: Element): Element | null {
  const sel = getSelection()
  const n = sel?.rangeCount ? sel.getRangeAt(0).startContainer : null
  return n && root.contains(n) ? lineOf(n) : null
}

/**
 * 光标离开了 line：⇧↵ 在一行最后放的换行和占位的 <br>（见 insertLineBreak）后面还没打字时去掉它们。
 * 保存时本来就不存（markdownBreaks.ts 的 markBreaks），屏幕上也不留一个空行
 */
export function dropTrailingBreak(line: Element): void {
  const kids = Array.from(line.childNodes)
  // 列表项里的子列表前面是这一行的结尾
  const end = kids.findIndex((n) => n instanceof Element && BLOCK_TAGS.has(n.tagName))
  const brs: Element[] = []
  for (const n of kids.slice(0, end < 0 ? kids.length : end).reverse()) {
    if (n instanceof Text && !/[^\s​]/.test(n.data)) continue
    if (brs.length < 2 && n instanceof Element && n.tagName === 'BR') brs.push(n)
    else {
      // 前面还有字（不是只剩两个 <br> 的一段）才去掉
      if (brs.length === 2 && !(n instanceof Element && n.tagName === 'BR')) brs.forEach((br) => br.remove())
      return
    }
  }
}

/** 点隐藏的原生工具条按钮；force：去掉「不可用」（缩进按钮在光标进了列表约 200ms 后 Vditor 才把它设为可用） */
function clickTool(host: Element, type: string, force = false): void {
  const btn = host.querySelector(`.vditor-toolbar [data-type="${type}"]`)
  if (force) btn?.classList.remove('vditor-menu--disabled')
  btn?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

/**
 * 编辑器的 keydown（捕获阶段，先于 Vditor）。host：Vditor 挂载的元素；tip：Vditor 的小提示；
 * edit：这里直接改内容（⇧↵、标题开头的回车）时用它包着 change（返回改了什么），让 Vditor 记撤销、报告新内容
 */
export function handleEditorKey(e: KeyboardEvent, host: Element, tip: (text: string) => void, edit: (change: () => LineBreak) => void): void {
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
    const emphasis = EMPHASIS_KEYS[e.key.toLowerCase()]
    const why = clampToLine(host) ?? (emphasis ? fitEmphasis(host, emphasis) : null)
    if (why) {
      stop()
      tip(why)
    }
    return
  }
  // 代码块开头的退格、标题开头（setext 标题的最后）的回车、子列表里空的一项按回车（editorBlocks.ts）
  const atStart = sel?.rangeCount ? blockKey(e, sel.getRangeAt(0)) : null
  if (atStart) {
    stop()
    if (atStart.kind === 'above') edit(() => (lineAbove(atStart.heading), 'break'))
    else if (atStart.kind === 'below') edit(() => (lineBelow(atStart.heading), 'break'))
    else if (atStart.kind === 'outdent') clickTool(host, 'outdent', true)
    return
  }
  // ⇧↵：段落、列表项、引用里换行不分段（insertLineBreak）。Vditor 的回车都不管 ⇧↵，交给浏览器时插入的换行存成软换行（GitHub 上两行连成一行），
  // 在一段最后按还看不见（光标留在这一行，接着打的字也在这一行）。代码、公式、HTML 块和表格的格子照旧交给 Vditor；
  // 标题只能有一行（# 标题的下一行就是正文了），选区跨了几段时也不知道换在哪：什么都不做，给个提示。输入法正在输入（keyCode 229）时不管
  if (e.key === 'Enter' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
    if (e.keyCode === 229 || at.closest(VDITOR_BREAK)) return
    const line = at.closest('p, li, h1, h2, h3, h4, h5, h6')
    if (!line) return
    stop()
    const end = sel?.getRangeAt(0).endContainer
    if (!end || !line.contains(end) || lineOf(end) !== lineOf(at)) return tip(BREAK_ACROSS_TIP)
    if (/^H\d$/.test(line.tagName)) return tip(HEADING_BREAK_TIP)
    edit(() => insertLineBreak(line))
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
