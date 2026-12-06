/**
 * 表格格子里的编辑（Vditor 即时渲染）。Vditor 每次在表格里输入都把整张表格转成 Markdown 再画一遍（Lute 的 SpinVditorIRDOM），
 * 格子里的字就是 Markdown 原文，所以：
 * - 格子里打的「|」在原文里是分隔格子的竖线：这一格从那里断开，后面的格子往右挪，最后一格被挤掉（字没了）。
 *   keepCellPipes：重画、转回 Markdown 之前把格子里没转义的「|」写成「\|」（GitHub 上也显示成 |；编辑器里光标不在旁边时 \ 不显示）。
 *   Lute 把行内代码里的 `a\|b` 画成 a|b、转回 Markdown 时写成 `a|b`（改了这张表格的别处再保存，这一格就断开了），也一起写回 \|。
 *   打的「|」又删掉（Backspace、Delete）、选中换成别的字时，Lute 画的 \| 只剩下「\」（dropLostEscapes）：一起去掉，不然格子里多出一个「\」，存进文件。
 * - Lute 转出的 Markdown 里表格前面总多一个空行（`段落\n\n\n| a |`，引用里多一行「>」）：keepCellPipes 换的转换里去掉（oneGapBeforeTables）。
 * - 粘贴多行的字：换行在原文里是表格的下一行，这一格断成两行、后面的格子挪到下一行；粘贴几段、网页上的表格时整块插到表格后面。
 *   格子里粘贴的字都当成纯文字（cellPasteText）：一行一行之间放 <br>（和格子里按回车一样，存成 <br />，GitHub 上格子里也换行），Tab 换成空格，
 *   AI 回答里的公式（\( \)、\[ \]）写成行内的 $…$（markdownPasteMath.ts；要不要换先看设置、问用户）。
 *   粘贴图片、只有一行的字（网页上复制的一个链接、加粗的字）照旧交给 Vditor；Lute 读成块的一行（「1. 步骤」「- 项」「# 标题」「> 引用」「---」）
 *   Vditor 也整块插到表格后面，当成纯文字放进这一格（格子里的字只按行内的读，存成 `| - 项 |`）。
 * - Tab / ⇧Tab：Vditor 选中下一格 / 上一格里的字，接着打的字把它们换掉；改成光标放到那一格的字的最后（moveToCell）。
 * - 回车、⇧↵（照旧插入 <br>）：打开文件后第一次修改就是它、马上接着打字时，字跑到上一行、换的行没了（freshCaret）。
 * 依赖 Vditor 内部的 `vditor.vditor.lute`、`undo.recordFirstPosition` 和 IR 的 input 事件（vditor 固定在 3.11.3，升级时要重新核对）。
 */
import { decidePasteMath } from './markdownPaste'
import { htmlMathSources, mathConvert, ownCopy } from './markdownPasteMath'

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

/** 一个表格格子（格子里不会再有格子） */
const CELL_HTML = /<(t[dh])\b[^>]*>[\s\S]*?<\/\1>/gi
/** Lute 画的转义：<span data-type="backslash"><span class="vditor-ir__marker">\</span>|</span>，光标 <wbr> 可能在「\」后面、「|」前后 */
const ESCAPE = /<span data-type="backslash"[^>]*><span class="vditor-ir__marker[^"]*">\\(<wbr>)?<\/span>((?:<wbr>|[^<])*)<\/span>/g
/** 能转义的字（ASCII 标点；& < > " ' 在 HTML 里写成 &amp; 等） */
const ESCAPABLE = /^(?:&(?:amp|lt|gt|quot|#39);|[\x21-\x25\x27-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e])/

/**
 * html 里表格格子中转义的「\」后面的字被删掉、换成了不能转义的字（格子里打的「|」又按了 Backspace、Delete，选中它打了别的字）：
 * 「\」一起去掉，光标留着。不然 Lute 把它当成格子里的字「\」，显示出来、存进文件（`x\q`）
 */
export function dropLostEscapes(html: string): string {
  if (!html.includes('data-type="backslash"')) return html
  return html.replace(CELL_HTML, (cell) =>
    cell.replace(ESCAPE, (all, wbr: string | undefined, rest: string) => (ESCAPABLE.test(rest.replace(/<wbr>/g, '')) ? all : (wbr ?? '') + rest))
  )
}

/** 一行开头的引用、列表项标记和空格（和 markdownMathLines.ts 的一样） */
const PREFIX = /^(?:[ \t]*(?:>[ \t]?|(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)[ \t]*))*[ \t]*/
/** 代码块（``` 或 ~~~）、公式块（单独一行的 $$）的开头、结尾 */
const FENCE = /^(`{3,}|~{3,}|\$\$(?=[ \t]*$))/
/** 只有空格、「>」的一行（引用里的空行） */
const BLANK = /^[ \t>]*$/
/** Lute 写的表格的第一行、分隔行（| - | :-: |），前面可以有「>」、缩进 */
const TABLE_ROW = /^[ \t>]*\|/
const DELIMITER = /^[ \t>]*\|(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*$/

/**
 * Lute 转出的 Markdown（md）里，表格（以 | 开头的一行，下一行是分隔行）前面连着两行一样的空行时去掉一行：
 * Lute 在段落、标题、代码块、公式块、另一张表格……后面的表格前面都写两个空行（`段落\n\n\n| a |`），引用里是两行「>」。代码块、公式块里的不动
 */
export function oneGapBeforeTables(md: string): string {
  if (!/\n[ \t>]*\n[ \t>]*\n[ \t>]*\|/.test(md)) return md
  const lines = md.split('\n')
  let fence = ''
  return lines
    .filter((line, i) => {
      const inner = line.slice(PREFIX.exec(line)?.[0].length ?? 0)
      const f = FENCE.exec(inner)?.[1]
      if (fence) {
        if (f && f[0] === fence[0] && f.length >= fence.length && !inner.slice(f.length).trim()) fence = ''
        return true
      }
      if (f) {
        fence = f
        return true
      }
      return !(i && BLANK.test(line) && line.trimEnd() === lines[i - 1].trimEnd() && TABLE_ROW.test(lines[i + 1] ?? '') && DELIMITER.test(lines[i + 2] ?? ''))
    })
    .join('\n')
}

/**
 * 给编辑器的 Lute 换上：重画、转回 Markdown 之前格子里的「|」写成「\|」，丢了字的「\」去掉；转出的 Markdown 里表格前面只空一行（见文件开头）。
 * 要在 keepSourceBlocks 之前换（它记下的打开时的样子也要这样转）
 */
export function keepCellPipes(lute: CellLute): void {
  const spin = lute.SpinVditorIRDOM.bind(lute)
  const toMd = lute.VditorIRDOM2Md.bind(lute)
  // 先去掉丢了字的「\」再转义：不然它后面的「|」被当成转义了的，去掉「\」后这一格从那里断开
  const fix = (html: string): string => {
    const h = dropLostEscapes(html)
    return mayHavePipes(h) ? escapeCellPipes(h) : h
  }
  lute.SpinVditorIRDOM = (html) => spin(fix(html))
  lute.VditorIRDOM2Md = (html) => oneGapBeforeTables(toMd(fix(html)))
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

/** 编辑器的 Lute 里粘贴时要用的 */
export interface PasteLute {
  Md2VditorIRDOM(md: string): string
}

/**
 * Vditor 粘贴一行字（text）时会不会插在光标处：Lute 画成一个段落的才是（insertHTML 只把这样的拆开），
 * 别的（「1. 步骤」「- 项」「# 标题」「> 引用」「---」「$$…$$」……）整块插到表格后面
 */
export const pastesInline = (lute: PasteLute, text: string): boolean => lute.Md2VditorIRDOM(text).startsWith('<p data-block="0">')

/**
 * 粘贴到格子里的字：有好几行、是块级的 HTML、Lute 读成块的一行时返回要插进去的纯文字（\r\n 换成 \n、Tab 换成空格、去掉前后的空白）；
 * 有图片、只有一行的字返回 null，照旧交给 Vditor（图片存到 assets/，网页上的链接、加粗照样保留）。
 * 有 HTML 时 Vditor 转的是 HTML，也按纯文字看：别的编辑器复制的「1. 步骤」HTML 里也是这几个字
 */
function cellPasteText(data: DataTransfer, lute: PasteLute): string | null {
  if (data.files.length) return null
  const html = data.getData('text/html')
  const raw = data.getData('text/plain') || (html ? htmlText(html) : '')
  const text = raw.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').trim()
  return text.includes('\n') || BLOCK_HTML.test(html) || (text && !pastesInline(lute, raw)) ? text : null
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
  /** 编辑器的 Lute：看粘贴的一行字会不会被 Vditor 插成块 */
  lute: PasteLute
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
    // 格子里的行内公式的原文里：交给 markdownPaste.ts（只放公式原文，换行写成空格）
    const sel = getSelection()
    if (sel?.rangeCount && elementOf(sel.getRangeAt(0).startContainer)?.closest('code[data-type="math-inline"]')) return
    const data = e.clipboardData
    const text = cellPasteText(data, ed.lute)
    if (text === null) return
    const insert = (t: string): void => {
      if (t) ed.edit(() => insertIntoCell(t))
    }
    // AI 回答里的公式写成行内的 $…$（markdownPasteMath.ts）；要不要换先看设置、问用户（decidePasteMath）。编辑器自己复制的照原样
    const converted = ownCopy(data) ? null : mathConvert(text, { sources: htmlMathSources(data.getData('text/html')), cell: true })
    if (!converted) {
      e.preventDefault()
      e.stopPropagation()
      return insert(text)
    }
    decidePasteMath(e, converted.count, false, ed.root, (convert, later) => {
      if (!later) {
        e.preventDefault()
        e.stopPropagation()
      }
      insert(convert ? converted.text : text)
    })
  }
  el.addEventListener('keydown', onKey, true)
  el.addEventListener('paste', onPaste, true)
  return () => {
    el.removeEventListener('keydown', onKey, true)
    el.removeEventListener('paste', onPaste, true)
  }
}
