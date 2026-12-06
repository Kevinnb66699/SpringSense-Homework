// 「源码 + 预览」模式（MarkdownSourceEditor）里工具条按钮、按键对原文的改动：都是纯函数，输入整篇原文（换行是 \n，CodeMirror 里的样子）和选区，
// 返回把哪一段换成什么、换完之后选中哪里。和即时渲染模式的按钮效果一样，只是直接往原文里插 Markdown 记号

import { emphasisSpan, PUNCT_ONLY_TIP, type LineCell } from './markdownEmphasis'
import { LINK_PLACEHOLDER, linkUrl, wordAt } from './markdownFormat'

/** 选区：anchor 是开始拖的那头，head 是光标那头（没选中文字时两个一样） */
export interface SourceSel {
  anchor: number
  head: number
}

/** 一次改动：把 [from, to) 换成 insert，之后选中 anchor 到 head */
export interface SourceEdit {
  from: number
  to: number
  insert: string
  anchor: number
  head: number
}

/** 选中的文字跨了几段（中间有空行）时不加粗：加上的 ** 管不到下一段 */
export const BOLD_ACROSS_TIP = '选中的文字跨了几段，请一段一段分别加粗'
/** 选中的文字跨了几段时不加链接 */
export const LINK_ACROSS_TIP = '选中的文字跨了几段，链接只能加在同一段文字里'

/** 表格的样子和即时渲染模式里插入的一样（Vditor 的表格按钮） */
const TABLE_HEAD = 'col1'
const TABLE_REST = ' | col2 | col3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |'

const blank = (line: string): boolean => /^[ \t]*$/.test(line)

/**
 * 选区碰到的每一行（选区停在下一行开头时不算那一行）换掉开头的一段：each 给出每行开头去掉几个字（cut）、换成什么（put）。
 * 光标、选区跟着字走（原来在去掉的那段里的，放到换上的后面；选中了字、选区从行首开始的，还从行首开始，把换上的也选上）
 */
function editLines(doc: string, sel: SourceSel, each: (lines: string[]) => { cut: number; put: string }[]): SourceEdit {
  const from = Math.min(sel.anchor, sel.head)
  let to = Math.max(sel.anchor, sel.head)
  if (to > from && doc[to - 1] === '\n') to--
  // 在开头时不往前找（lastIndexOf 的 -1 当成 0：文件以空行开头时会找到第 0 个字的换行）
  const start = from === 0 ? 0 : doc.lastIndexOf('\n', from - 1) + 1
  const nl = doc.indexOf('\n', to)
  const end = nl < 0 ? doc.length : nl
  const lines = doc.slice(start, end).split('\n')
  const edits = each(lines)
  // 每行在原文里从哪开始、到它为止新旧差了几个字
  const rows: { at: number; cut: number; put: number; shift: number }[] = []
  let at = start
  let shift = 0
  const out = lines.map((line, i) => {
    const { cut, put } = edits[i]
    rows.push({ at, cut, put: put.length, shift })
    shift += put.length - cut
    at += line.length + 1
    return put + line.slice(cut)
  })
  const map = (pos: number): number => {
    let k = rows.length - 1
    while (k > 0 && rows[k].at > pos) k--
    const r = rows[k]
    const off = pos - r.at
    if (!off && pos === from && sel.anchor !== sel.head) return r.at + r.shift
    return r.at + r.shift + (off <= r.cut ? r.put : r.put + off - r.cut)
  }
  return { from: start, to: end, insert: out.join('\n'), anchor: map(sel.anchor), head: map(sel.head) }
}

const HEADING = /^ {0,3}#{1,6}(?:[ \t]+|$)/

/** 标题：选区碰到的行改成 level 级标题（null = 正文：去掉 #）；选了几行时空行不动 */
export function headingEdit(doc: string, sel: SourceSel, level: number | null): SourceEdit {
  return editLines(doc, sel, (lines) =>
    lines.map((line) => {
      if (lines.length > 1 && blank(line)) return { cut: 0, put: '' }
      return { cut: HEADING.exec(line)?.[0].length ?? 0, put: level ? '#'.repeat(level) + ' ' : '' }
    })
  )
}

export type ListKind = 'list' | 'ordered-list' | 'check'

// 缩进、列表记号（- * + 1. 1)）、任务的 [ ] / [x]
const LIST = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\][ \t]+)?/

function listKindOf(line: string): ListKind | null {
  const m = LIST.exec(line)
  if (!m) return null
  if (m[4]) return 'check'
  return /\d/.test(m[2]) ? 'ordered-list' : 'list'
}

/**
 * 列表：选区碰到的行（选了几行时空行不算）都已经是这种列表时去掉记号，不然都换成这种（别的列表记号换掉、缩进不变；有序列表从 1 开始编号）
 */
export function listEdit(doc: string, sel: SourceSel, kind: ListKind): SourceEdit {
  return editLines(doc, sel, (lines) => {
    const skip = (line: string): boolean => lines.length > 1 && blank(line)
    const off = lines.every((line) => skip(line) || listKindOf(line) === kind)
    let n = 0
    return lines.map((line) => {
      if (skip(line)) return { cut: 0, put: '' }
      const m = LIST.exec(line)
      const indent = m ? m[1] : (/^[ \t]*/.exec(line)?.[0] ?? '')
      const cut = m ? m[0].length : indent.length
      if (off) return { cut, put: indent }
      return { cut, put: indent + (kind === 'list' ? '- ' : kind === 'check' ? '- [ ] ' : `${++n}. `) }
    })
  })
}

/**
 * 加粗：选中的文字两边加上 **（选区两头的空格留在外面：** 里面挨着空格不算加粗）；已经加粗了的（两边、或选中的里面两头是 **）去掉。
 * 两头的标点按即时渲染里 ⌘B 的规则挪到 ** 外面（「**重点**」、**重点**：，GitHub 上也是加粗，见 markdownEmphasis.ts）。
 * 没选中文字、光标在一个词中间时（和即时渲染一样，见 markdownFormat.ts 的 wordAt）加粗整个词，光标还在原来那个字前面；这个词已经加粗了（两边紧挨着 **）时去掉。
 * 在词的开头、结尾、空格旁边插入 ****、光标放在中间（光标正在空的 **** 中间时去掉它）。
 * 加不了时返回提示：选中的跨了几段（BOLD_ACROSS_TIP）、只选中了标点（PUNCT_ONLY_TIP）
 */
export function boldEdit(doc: string, sel: SourceSel): SourceEdit | { tip: string } {
  const from = Math.min(sel.anchor, sel.head)
  const to = Math.max(sel.anchor, sel.head)
  if (from === to) {
    if (from >= 2 && doc.slice(from - 2, from + 2) === '****') return { from: from - 2, to: from + 2, insert: '', anchor: from - 2, head: from - 2 }
    const word = wordAt(doc, from)
    if (word) {
      const [a, b] = word
      const text = doc.slice(a, b)
      if (doc.slice(a - 2, a) === '**' && doc.slice(b, b + 2) === '**') return { from: a - 2, to: b + 2, insert: text, anchor: from - 2, head: from - 2 }
      return { from: a, to: b, insert: `**${text}**`, anchor: from + 2, head: from + 2 }
    }
    return { from, to, insert: '****', anchor: from + 2, head: from + 2 }
  }
  const text = doc.slice(from, to)
  if (/\n[ \t]*\n/.test(text)) return { tip: BOLD_ACROSS_TIP }
  if (from >= 2 && doc.slice(from - 2, from) === '**' && doc.slice(to, to + 2) === '**')
    return { from: from - 2, to: to + 2, insert: text, anchor: from - 2, head: to - 2 }
  if (text.length >= 4 && text.startsWith('**') && text.endsWith('**')) {
    const inner = text.slice(2, -2)
    return { from, to, insert: inner, anchor: from, head: from + inner.length }
  }
  if (!text.trim()) return { from: to, to, insert: '****', anchor: to + 2, head: to + 2 }
  const { cells, offs, index } = sourceCells(doc, from, to)
  const span = emphasisSpan(cells, index(from), index(to))
  if (!span) return { tip: PUNCT_ONLY_TIP }
  const a = offs[span.start]
  const b = offs[span.end]
  return { from: a, to: b, insert: `**${doc.slice(a, b)}**`, anchor: a + 2, head: b + 2 }
}

/**
 * ⌘K 链接（和即时渲染一样）：选中的字写成 [字](https://)，选中占位的 https://（打字、粘贴网址就换掉它）；选中的字本身是网址时直接当地址
 * （[网址](网址)），选中链接的字。没选中文字时插入 [](https://)、光标在 [] 里先写字。选中的跨了几段时返回提示（LINK_ACROSS_TIP）
 */
export function linkEdit(doc: string, sel: SourceSel): SourceEdit | { tip: string } {
  const from = Math.min(sel.anchor, sel.head)
  const to = Math.max(sel.anchor, sel.head)
  const text = doc.slice(from, to)
  if (/\n[ \t]*\n/.test(text)) return { tip: LINK_ACROSS_TIP }
  if (!text) return { from, to, insert: `[](${LINK_PLACEHOLDER})`, anchor: from + 1, head: from + 1 }
  const url = linkUrl(text)
  if (url) return { from, to, insert: `[${text}](${url})`, anchor: from + 1, head: from + 1 + text.length }
  const at = from + text.length + 3
  return { from, to, insert: `[${text}](${LINK_PLACEHOLDER})`, anchor: at, head: at + LINK_PLACEHOLDER.length }
}

/**
 * 选区 [from, to) 所在的那几行拆成一个个字（码位）给 emphasisSpan：换行是 null；* _ ~ ` 和行内代码里的字挪不动（fixed），
 * 和即时渲染里的记号、行内代码一样。offs[i] 是第 i 个字在原文里的位置（offs[cells.length] 是行尾），index(pos) 反过来
 */
function sourceCells(doc: string, from: number, to: number): { cells: LineCell[]; offs: number[]; index: (pos: number) => number } {
  const lineStart = doc.lastIndexOf('\n', from - 1) + 1
  const nl = doc.indexOf('\n', to)
  const lineEnd = nl < 0 ? doc.length : nl
  const cells: LineCell[] = []
  const offs: number[] = []
  let pos = lineStart
  let code = false
  for (const ch of doc.slice(lineStart, lineEnd)) {
    offs.push(pos)
    pos += ch.length
    if (ch === '\n') {
      cells.push(null)
      code = false
      continue
    }
    if (ch === '`') code = !code
    cells.push({ ch, fixed: code || ch === '`' || ch === '*' || ch === '_' || ch === '~' })
  }
  offs.push(lineEnd)
  const index = (p: number): number => {
    const i = offs.findIndex((o) => o >= p)
    return i < 0 ? cells.length : i
  }
  return { cells, offs, index }
}

/** 把 text 作为单独的一块插在 at 那里：前后不是空行的话空出一行（在一行中间的话先换行），之后选中 text 里的 [s0, s1) */
function insertBlock(doc: string, at: number, to: number, text: string, s0: number, s1: number): SourceEdit {
  const before = doc.slice(0, at)
  const after = doc.slice(to)
  const lead = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
  const tail = !after || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n'
  const base = at + lead.length
  return { from: at, to, insert: lead + text + tail, anchor: base + s0, head: base + s1 }
}

/** 公式：插入 $$ 公式块，光标放在中间的空行；选中了文字时把它放进公式块里（选中的跨了几段时插在选区后面） */
export function mathEdit(doc: string, sel: SourceSel): SourceEdit {
  const from = Math.min(sel.anchor, sel.head)
  const to = Math.max(sel.anchor, sel.head)
  const text = doc.slice(from, to)
  if (!text.trim() || /\n[ \t]*\n/.test(text)) return insertBlock(doc, to, to, '$$\n\n$$', 3, 3)
  return insertBlock(doc, from, to, `$$\n${text}\n$$`, 3, 3 + text.length)
}

/** 表格：在选区后面插入一张 3 列 2 行的空表格，选中第一个表头（选中的文字不动） */
export function tableEdit(doc: string, sel: SourceSel): SourceEdit {
  const to = Math.max(sel.anchor, sel.head)
  return insertBlock(doc, to, to, `| ${TABLE_HEAD}${TABLE_REST}`, 2, 2 + TABLE_HEAD.length)
}

/** 把选中的换成 text，光标放到它后面（插入图片、⇧↵ 的换行） */
export function replaceEdit(sel: SourceSel, text: string): SourceEdit {
  const from = Math.min(sel.anchor, sel.head)
  const to = Math.max(sel.anchor, sel.head)
  return { from, to, insert: text, anchor: from + text.length, head: from + text.length }
}

/** ⇧↵：行末两个空格再换行，GitHub 上也是换行、不分段（和即时渲染模式里 ⇧↵ 保存出来的一样） */
export const HARD_BREAK = '  \n'
/** ⇧↵ 在表格的一格里：插入 <br />（和即时渲染模式里存出来的一样，GitHub 上格子里也换行） */
export const CELL_BREAK = '<br />'
// ⇧↵ 不换行时的提示（即时渲染模式里也是这两句，见 editorKeys.ts）
export const HEADING_BREAK_TIP = '标题只能有一行，⇧↵ 换行可以用在正文、列表、引用里'
export const BREAK_ACROSS_TIP = '选中的文字跨了几段，⇧↵ 只能在同一段里换行'

// 代码块的开头、结尾（``` / ~~~），$$ 公式块的开头、结尾（和 Lute 一样：结尾是以 $$ 结束的一行，中间可以有空行）
const FENCE = /^[ \t>]*(`{3,}|~{3,})/
// 开头的 $$ 前面可以有引用的 >、列表项的标记（「- $$」「1. $$」：Lute 存列表项里的公式块就这样写）
const MATH_OPEN = /^(?:[ \t]*(?:>[ \t]?|(?:[-+*]|\d{1,9}[.)])[ \t]+))*[ \t]*\$\$/
const MATH_CLOSE = /\$\$[ \t]*$/

/** 一个 $$ 公式块：开头、结尾是第几行；start：开头那一行 $$ 后面是第几个字，end：结尾那一行的 $$ 在第几个字（没有结尾的到最后一行，end 是 Infinity） */
export interface MathBlock {
  open: number
  close: number
  start: number
  end: number
}

/**
 * 第 i 行所在的 $$ 公式块（含开头、结尾那两行），不在公式块里返回 null：CodeMirror 的 Markdown 语法树没有公式块，从头一行一行数，代码块里的 $$ 不算。
 * 一行里写完的 $$E = mc^2$$ 也算
 */
export function mathBlockOf(lines: string[], i: number): MathBlock | null {
  let fence = ''
  let open = -1
  let start = 0
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k]
    if (fence) {
      if (line.trimStart().startsWith(fence)) fence = ''
    } else if (open >= 0) {
      const close = MATH_CLOSE.exec(line)
      if (close) {
        if (i <= k) return { open, close: k, start, end: close.index }
        open = -1
      }
    } else if (FENCE.test(line)) fence = FENCE.exec(line)![1]
    else if (MATH_OPEN.test(line)) {
      start = MATH_OPEN.exec(line)![0].length
      const rest = line.slice(start)
      const close = MATH_CLOSE.exec(rest)
      if (rest.trim().length > 2 && close) {
        if (k === i) return { open: k, close: k, start, end: start + close.index }
      } else open = k
    }
    if (k >= i && open < 0) return null
  }
  return open >= 0 && i >= open ? { open, close: lines.length - 1, start, end: Infinity } : null
}

/** 第 i 行在不在 $$ 公式块里（含开头、结尾那两行） */
const inMath = (lines: string[], i: number): boolean => mathBlockOf(lines, i) !== null

const blankRow = (line: string): boolean => !line.trim()
/** 表格一行有几格（去掉两头的 |；\| 不算分隔） */
const cellCount = (line: string): number => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).length
/** 分隔行：| --- | :-: |（要有 |，不然 --- 是标题下面的线） */
const isDelimiter = (line: string): boolean => line.includes('|') && /^\|?(?:[ \t]*:?-+:?[ \t]*\|)*[ \t]*:?-+:?[ \t]*\|?$/.test(line.trim())

/** 第 i 行是不是表格的一行（和 GitHub 一样：表头下面是格数一样的分隔行，之后到空行为止都是表格）：row 是表头、内容，delimiter 是分隔行 */
export function tableRow(lines: string[], i: number): 'row' | 'delimiter' | null {
  // 从下一行（第 i 行是表头时它是分隔行）往上找分隔行，碰到空行就不是
  for (let k = i + 1; k >= 1; k--) {
    if (k <= i && blankRow(lines[k])) return null
    if (k < lines.length && isDelimiter(lines[k]) && !blankRow(lines[k - 1]) && cellCount(lines[k - 1]) === cellCount(lines[k])) return k === i ? 'delimiter' : 'row'
  }
  return null
}

/** 语法树（CodeMirror）看出来的 ⇧↵ 碰到的地方：code 在代码块、HTML 块里；heading 在标题里；across 选区两头不在同一段（段落、标题）里 */
export interface BreakPlace {
  code: boolean
  heading: boolean
  across: boolean
}

/**
 * ⇧↵（和即时渲染模式一样）：段落、列表、引用里行末两个空格再换行，不分段；表格的一格里插入 <br />；代码块、HTML 块、$$ 公式块里是普通的换行
 * （返回 null，交给 CodeMirror）；标题只能有一行、选中的跨了几段时不换，返回提示。光标在表格的分隔行上时什么都不做（返回不改什么的改动）
 */
export function breakEdit(doc: string, sel: SourceSel, place: BreakPlace): SourceEdit | { tip: string } | null {
  if (place.code) return null
  const from = Math.min(sel.anchor, sel.head)
  const to = Math.max(sel.anchor, sel.head)
  const lines = doc.split('\n')
  const first = doc.slice(0, from).split('\n').length - 1
  const last = first + (doc.slice(from, to).split('\n').length - 1)
  if (inMath(lines, first)) return null
  if (place.across || /\n[ \t]*\n/.test(doc.slice(from, to))) return { tip: BREAK_ACROSS_TIP }
  if (place.heading) return { tip: HEADING_BREAK_TIP }
  // 语法树里没有表格（整张表格是一段）：看原文
  const row = tableRow(lines, first)
  if (!row) return replaceEdit(sel, HARD_BREAK)
  if (first !== last) return { tip: BREAK_ACROSS_TIP }
  return row === 'row' ? replaceEdit(sel, CELL_BREAK) : { from, to: from, insert: '', anchor: sel.anchor, head: sel.head }
}

/**
 * 粘贴的东西里有文件时存不存图片（和即时渲染模式一样先看 HTML）：有文字又有 HTML 的（Word、Excel、WPS、Pages 复制的一段字，还带着这段字的截图）
 * 和有文字、没有图片的照常粘贴文字；截图、「拷贝图像」（没有文字）存图片。types：粘贴的每个文件的类型
 */
export function pastesImages(types: string[], text: string, html: string): boolean {
  if (!types.length) return false
  return !(text && (html.trim() || !types.some((t) => t.startsWith('image/'))))
}

/** 图片的 Markdown（rel：相对 md 的路径） */
export const imageMarkdown = (rel: string): string => `![](${rel})`

/** 文件里大多是哪种换行：\r\n 多就是 \r\n（Windows 上写的），不然 \n */
export function eolOf(text: string): '\n' | '\r\n' {
  const crlf = text.match(/\r\n/g)?.length ?? 0
  return crlf * 2 > (text.match(/\n/g)?.length ?? 0) ? '\r\n' : '\n'
}

/** CodeMirror 里的换行都是 \n：放进去之前换成 \n，拿出来时换回文件原来的（\r\n 的文件存回 \r\n，一个字节都不变） */
export const toLf = (text: string): string => text.replace(/\r\n?/g, '\n')
export const fromLf = (text: string, eol: '\n' | '\r\n'): string => (eol === '\n' ? text : text.replace(/\n/g, eol))
