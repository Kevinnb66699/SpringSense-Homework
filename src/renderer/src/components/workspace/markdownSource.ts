// 「源码 + 预览」模式（MarkdownSourceEditor）里工具条按钮、按键对原文的改动：都是纯函数，输入整篇原文（换行是 \n，CodeMirror 里的样子）和选区，
// 返回把哪一段换成什么、换完之后选中哪里。和即时渲染模式的按钮效果一样，只是直接往原文里插 Markdown 记号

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
  const start = doc.lastIndexOf('\n', from - 1) + 1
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
 * 没选中文字时插入 ****、光标放在中间（光标正在空的 **** 中间时去掉它）。选中的跨了几段时返回 null（见 BOLD_ACROSS_TIP）
 */
export function boldEdit(doc: string, sel: SourceSel): SourceEdit | null {
  const from = Math.min(sel.anchor, sel.head)
  const to = Math.max(sel.anchor, sel.head)
  if (from === to) {
    if (from >= 2 && doc.slice(from - 2, from + 2) === '****') return { from: from - 2, to: from + 2, insert: '', anchor: from - 2, head: from - 2 }
    return { from, to, insert: '****', anchor: from + 2, head: from + 2 }
  }
  const text = doc.slice(from, to)
  if (/\n[ \t]*\n/.test(text)) return null
  if (from >= 2 && doc.slice(from - 2, from) === '**' && doc.slice(to, to + 2) === '**')
    return { from: from - 2, to: to + 2, insert: text, anchor: from - 2, head: to - 2 }
  if (text.length >= 4 && text.startsWith('**') && text.endsWith('**')) {
    const inner = text.slice(2, -2)
    return { from, to, insert: inner, anchor: from, head: from + inner.length }
  }
  const lead = /^\s*/.exec(text)?.[0].length ?? 0
  const core = text.slice(lead).trimEnd()
  if (!core) return { from: to, to, insert: '****', anchor: to + 2, head: to + 2 }
  const start = from + lead + 2
  return { from, to, insert: `${text.slice(0, lead)}**${core}**${text.slice(lead + core.length)}`, anchor: start, head: start + core.length }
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
