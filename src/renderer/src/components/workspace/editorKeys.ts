// Markdown 编辑器（Vditor 即时渲染）的按键，在 Vditor 之前处理（#16）：
// Tab 缩进列表、加粗等不跨段、⇧⌘Z 重做、⌥⌘7/8/9 不切换编辑模式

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

/** 点隐藏的原生工具条按钮；force：去掉「不可用」（缩进按钮在光标进了列表约 200ms 后 Vditor 才把它设为可用） */
function clickTool(host: Element, type: string, force = false): void {
  const btn = host.querySelector(`.vditor-toolbar [data-type="${type}"]`)
  if (force) btn?.classList.remove('vditor-menu--disabled')
  btn?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

/** 编辑器的 keydown（捕获阶段，先于 Vditor）。host：Vditor 挂载的元素；tip：Vditor 的小提示 */
export function handleEditorKey(e: KeyboardEvent, host: Element, tip: (text: string) => void): void {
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
  if (e.key !== 'Tab' || e.metaKey || e.ctrlKey || e.altKey) return
  const block = at.closest(VDITOR_TAB)
  if (block && (sel?.isCollapsed || block.matches('td, th'))) return
  // 列表项里光标在哪都能缩进 / 减少缩进；段落、标题、引用里 Tab 什么都不做（Markdown 没有段首缩进，开头的空格会让整段变成代码块），光标留在编辑器里。
  // 代码、公式、HTML 块里选中了文字时也什么都不做：Vditor 会把选中的（可能一直到后面几段）整个换成 4 个空格
  stop()
  if (!block && at.closest('li')) clickTool(host, e.shiftKey ? 'outdent' : 'indent', true)
}
