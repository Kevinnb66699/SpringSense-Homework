/**
 * 表格格子里的编辑（Vditor 即时渲染）。Vditor 每次在表格里输入都把整张表格转成 Markdown 再画一遍（Lute 的 SpinVditorIRDOM），
 * 格子里的字就是 Markdown 原文，所以：
 * - 格子里打的「|」在原文里是分隔格子的竖线：这一格从那里断开，后面的格子往右挪，最后一格被挤掉（字没了）。
 *   keepCellPipes：重画、转回 Markdown 之前把格子里没转义的「|」写成「\|」（GitHub 上也显示成 |；编辑器里光标不在旁边时 \ 不显示）。
 *   Lute 把行内代码里的 `a\|b` 画成 a|b、转回 Markdown 时写成 `a|b`（改了这张表格的别处再保存，这一格就断开了），也一起写回 \|。
 * - 粘贴多行的字：换行在原文里是表格的下一行，这一格断成两行、后面的格子挪到下一行；粘贴几段、网页上的表格时整块插到表格后面。
 *   格子里粘贴的字都当成纯文字（cellPasteText）：一行一行之间放 <br>（和格子里按回车一样，存成 <br />，GitHub 上格子里也换行），Tab 换成空格。
 *   粘贴图片、只有一行的字（网页上复制的一个链接、加粗的字）照旧交给 Vditor。
 * - Tab / ⇧Tab：Vditor 选中下一格 / 上一格里的字，接着打的字把它们换掉；改成光标放到那一格的字的最后（moveToCell）。
 * - 回车、⇧↵（照旧插入 <br>）：打开文件后第一次修改就是它、马上接着打字时，字跑到上一行、换的行没了（freshCaret）。
 * 依赖 Vditor 内部的 `vditor.vditor.lute`、`undo.recordFirstPosition` 和 IR 的 input 事件（vditor 固定在 3.11.3，升级时要重新核对）。
 */

/** 编辑器 Lute 里换掉的两个函数 */
export interface CellLute {
  SpinVditorIRDOM(html: string): string
  VditorIRDOM2Md(html: string): string
}

// 开始 / 结束标签（属性值里可以有 >），或一段文字（和 markdownBreaks.ts 的一样）
const TOKEN = /<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+/g
/** 没有结束标签的元素 */
const VOID = new Set(['br', 'wbr', 'img', 'input', 'hr', 'area', 'base', 'col', 'embed', 'link', 'meta', 'source', 'track'])
const CELL = new Set(['td', 'th'])

/**
 * html（编辑区的 HTML）里表格格子的字中没转义的「|」前面加上「\」：前面连着偶数个「\」（0 个也算）的「|」没转义。
 * 公式、HTML 的预览（vditor-ir__preview）里的字不是原文，不动；格子外面的不动
 */
export function escapeCellPipes(html: string): string {
  if (!html.includes('|')) return html
  const re = new RegExp(TOKEN.source, 'g')
  const open: { name: string; cell: boolean; mute: boolean }[] = []
  let out = ''
  let from = 0
  // 前面连着几个「\」（跨过标签，如 Lute 画的 \| 是 <span>…\</span>|</span>）
  let slashes = 0
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const top = open[open.length - 1]
    if (!m[2]) {
      if (!top?.cell || top.mute) continue
      let text = ''
      for (const ch of m[0]) {
        if (ch === '|' && slashes % 2 === 0) text += '\\'
        slashes = ch === '\\' ? slashes + 1 : 0
        text += ch
      }
      if (text.length === m[0].length) continue
      out += html.slice(from, m.index) + text
      from = re.lastIndex
      continue
    }
    const name = m[2].toLowerCase()
    if (CELL.has(name) || name === 'br') slashes = 0
    if (m[1]) {
      const i = open.map((o) => o.name).lastIndexOf(name)
      if (i >= 0) open.length = i
    } else if (!VOID.has(name) && !m[3].trimEnd().endsWith('/'))
      open.push({ name, cell: CELL.has(name) || Boolean(top?.cell), mute: Boolean(top?.mute) || /\bvditor-ir__preview\b/.test(m[3]) })
  }
  return from ? out + html.slice(from) : html
}

/** 有表格格子、有「|」的才要看 */
const mayHavePipes = (html: string): boolean => html.includes('|') && /<t[dh][\s>]/i.test(html)

/** 给编辑器的 Lute 换上：重画、转回 Markdown 之前格子里的「|」写成「\|」（见文件开头）。要在 keepSourceBlocks 之前换（它记下的打开时的样子也要这样转） */
export function keepCellPipes(lute: CellLute): void {
  const spin = lute.SpinVditorIRDOM.bind(lute)
  const toMd = lute.VditorIRDOM2Md.bind(lute)
  lute.SpinVditorIRDOM = (html) => spin(mayHavePipes(html) ? escapeCellPipes(html) : html)
  lute.VditorIRDOM2Md = (html) => toMd(mayHavePipes(html) ? escapeCellPipes(html) : html)
}

/** 块级的 HTML（网页、Excel 里复制的表格、列表、标题……）：Vditor 会把它们插成表格后面的新块 */
const BLOCK_HTML = /<(?:table|tr|li|ul|ol|h[1-6]|pre|blockquote|hr)\b/i

/** 只有 HTML、没有纯文字时（很少见）：按块、<br> 分行，格子之间空一格 */
function htmlText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('script, style').forEach((el) => el.remove())
  doc.querySelectorAll('br').forEach((br) => br.replaceWith('\n'))
  doc.querySelectorAll('td, th').forEach((el) => el.append(' '))
  doc.querySelectorAll('p, div, li, tr, h1, h2, h3, h4, h5, h6, pre, blockquote').forEach((el) => el.append('\n'))
  return doc.body.textContent ?? ''
}

/**
 * 粘贴到格子里的字：有好几行、或者是块级的 HTML 时返回要插进去的纯文字（\r\n 换成 \n、Tab 换成空格、去掉前后的空白）；
 * 有图片、只有一行的字返回 null，照旧交给 Vditor（图片存到 assets/，网页上的链接、加粗照样保留）
 */
function cellPasteText(data: DataTransfer): string | null {
  if (data.files.length) return null
  const html = data.getData('text/html')
  const text = (data.getData('text/plain') || (html ? htmlText(html) : ''))
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .trim()
  return text.includes('\n') || BLOCK_HTML.test(html) ? text : null
}

const elementOf = (n: Node): Element | null => (n instanceof Element ? n : n.parentElement)

/** 选区开头所在的格子，不在 root 的表格里返回 null；whole：选区的另一头也要在这一格里 */
function selectedCell(root: Element, whole: boolean): HTMLTableCellElement | null {
  const sel = getSelection()
  const r = sel?.rangeCount ? sel.getRangeAt(0) : null
  const cell = r ? elementOf(r.startContainer)?.closest('td, th') : null
  return cell instanceof HTMLTableCellElement && root.contains(cell) && (!whole || cell.contains(r?.endContainer ?? null)) ? cell : null
}

/** 把 text 插到格子里的选区（换掉选中的字），行和行之间放 <br>；行内代码、公式的原文里（那里的 <br> 不是换行）换行写成空格。光标放在插进去的字后面 */
function insertIntoCell(text: string): boolean {
  const sel = getSelection()
  if (!sel?.rangeCount) return false
  const r = sel.getRangeAt(0)
  const lines = elementOf(r.startContainer)?.closest('code') ? [text.replace(/\n/g, ' ')] : text.split('\n')
  r.deleteContents()
  const frag = document.createDocumentFragment()
  lines.forEach((line, i) => {
    if (i) frag.append(document.createElement('br'))
    if (line) frag.append(line)
  })
  const last = frag.lastChild
  if (!last) return false
  r.insertNode(frag)
  r.setStartAfter(last)
  r.collapse(true)
  sel.removeAllRanges()
  sel.addRange(r)
  return true
}

/**
 * Tab / ⇧Tab：光标放到 cell 的下一格 / 上一格（一行的最后一格接着下一行的第一格，表头接着表身）的字的最后，不选中，接着打的字接在后面；
 * 已经是整张表格的最后一格 / 第一格时不动（和 Vditor 一样）
 */
function moveToCell(cell: HTMLTableCellElement, back: boolean): void {
  const table = cell.closest('table')
  const cells = table ? Array.from(table.rows).flatMap((row) => Array.from(row.cells)) : []
  const to = cells[cells.indexOf(cell) + (back ? -1 : 1)]
  const sel = getSelection()
  if (!to || !sel) return
  const r = document.createRange()
  r.selectNodeContents(to)
  // 格子最后的 <br>（回车换出来、还没打字的新一行占位的）：光标放在它前面，在看得见的最后一行
  if (to.lastChild instanceof HTMLBRElement) r.setEndBefore(to.lastChild)
  r.collapse(false)
  sel.removeAllRanges()
  sel.addRange(r)
}

/**
 * 格子里回车之后：Vditor 改的是选区自己的 Range（光标在新插入的 <br> 和占位的 <br> 中间），没有重新放光标。打开文件后的第一次修改之前
 * （撤销记录里只有打开时的样子），Vditor 每次按键都在光标处插入又删掉一个 <span> 来记撤销用的光标（undo.recordFirstPosition），
 * 删掉后浏览器把这样的光标挪回上一行的最后，接着打的字跑到上一行、刚换的行没了。用 addRange 重新放一次就不会
 */
function freshCaret(): void {
  const sel = getSelection()
  if (!sel?.rangeCount) return
  const r = sel.getRangeAt(0).cloneRange()
  sel.removeAllRanges()
  sel.addRange(r)
}

export interface TableEditor {
  /** 编辑区（.vditor-reset） */
  root: HTMLElement
  /** 直接改了编辑区的内容：change 之前替 Vditor 记下撤销用的光标，change 返回 true 时让 Vditor 重画这张表格、记一步撤销、报告新内容 */
  edit(change: () => boolean): void
}

/** 编辑器表格格子里的 Tab / ⇧Tab、回车、粘贴（见文件开头）。el：Vditor 挂载的元素；editor()：编辑器准备好了时给出要用的几样。都在捕获阶段先于 Vditor 看。返回取消的函数 */
export function watchTableCells(el: HTMLElement, editor: () => TableEditor | null): () => void {
  const onKey = (e: KeyboardEvent): void => {
    if ((e.key !== 'Tab' && e.key !== 'Enter') || e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
    const root = editor()?.root
    const cell = root ? selectedCell(root, false) : null
    if (!root || !cell) return
    if (e.key === 'Enter') {
      // 回车、⇧↵ 照旧由 Vditor 在格子里插入 <br>，之后把光标重新放一次（见 freshCaret）
      root.addEventListener('keydown', (ev) => ev === e && e.defaultPrevented && freshCaret(), { once: true })
      return
    }
    e.preventDefault()
    e.stopPropagation()
    moveToCell(cell, e.shiftKey)
  }
  const onPaste = (e: ClipboardEvent): void => {
    const ed = editor()
    // 选区跨了几格时照旧交给 Vditor
    if (!ed || e.defaultPrevented || !e.clipboardData || !selectedCell(ed.root, true)) return
    const text = cellPasteText(e.clipboardData)
    if (text === null) return
    e.preventDefault()
    e.stopPropagation()
    if (text) ed.edit(() => insertIntoCell(text))
  }
  el.addEventListener('keydown', onKey, true)
  el.addEventListener('paste', onPaste, true)
  return () => {
    el.removeEventListener('keydown', onKey, true)
    el.removeEventListener('paste', onPaste, true)
  }
}
