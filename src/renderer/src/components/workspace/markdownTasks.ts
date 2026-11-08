/**
 * 任务列表（- [ ] / - [x]）存成勾选框后面正好一个空格，没改的任务项照原文。
 * Vditor 即时渲染里的 Lute 把「- [ ] 任务」画成勾选框、一个空格、字（<input type="checkbox"> 任务，空格在字的文本里），
 * 转回 Markdown（VditorIRDOM2Md，取内容、保存都用它）时先写「[ ] 」，再把后面的字原样写上——空格多了一个：
 * 改了列表里的一个字再保存，这个列表的每一项都变成「- [ ]  任务」（两个空格），打了勾的还总是写成大写的 [X]（文件里大多是 [x]，GitHub 上打勾写的也是）。
 * 重画（SpinVditorIRDOM）没有这个问题（即时渲染模式下 Lute 画出来总是一个空格），只换转回 Markdown 的：
 * - 转之前（markTasks）勾选框后面的空格换成记号；只有 [ ] 的列表项（后面没有字，Lute 不当成任务，画成字「[ ]」）在 ] 后面加上记号。
 *   Lute 写出来记号紧跟在它写的任务标记后面（「[ ] 记号」「[ ]记号」），就知道哪些是任务的标记（不会动到代码块、表格里像任务的字）；
 * - 转出来以后（restoreTasks）每个标记后面写一个空格。原文里有字一样的任务项时照它：标记和字中间的空格（两个空格的、Tab 的也不变），
 *   打了勾的 x / X（勾选状态还是照编辑区的）；找不到的（新加的、改了字的）一个空格，打了勾的照原文里多数的写法（没有打勾的写 x）。
 * 要在 keepHardBreaks（markdownBreaks.ts）之前换：它转出的每一行和原文比（硬换行的记号照原文），任务的标记要先照原文写好。
 */

/** 转 Markdown 时临时标在任务标记后面（私用区的字；markdownBreaks.ts 用的是 U+E000）。文档里本来就有这个字时不标，退回 Lute 原来的写法 */
const MARK = '\uE001'

/** 编辑器 Lute 里换掉的函数 */
export interface TaskLute {
  VditorIRDOM2Md(html: string): string
}

/** 原文里的任务项：这一项的字（第一行，比较用）→ 标记里的字（' '、x、X）和标记后面的空白 */
export type SourceTasks = Map<string, { mark: string; gap: string }>

// 标签的属性（属性值里可以有 >）
const ATTRS = `(?:[^>"']|"[^"]*"|'[^']*')*`
/** 列表项的开头（松散列表的列表项里先是段落） */
const ITEM = `<li\\b${ATTRS}>(?:<p\\b${ATTRS}>)?`
/** 列表项开头的勾选框，和它后面的空格（光标 <wbr> 可能在中间） */
const CHECKBOX = new RegExp(`(${ITEM}<input\\b(?=${ATTRS}\\btype="checkbox")${ATTRS}>(?:<wbr>)?)(?: |&nbsp;|\\u00a0)*`, 'g')
/** 只有 [ ] 的列表项：后面是这一项（段落）的结尾或子列表等 */
const LITERAL = new RegExp(`(${ITEM}\\[[ xX]\\])(?=[ \\u200b]*(?:<wbr>)?[ \\u200b]*(?:</li>|</p>|<(?:ul|ol|div|blockquote)\\b))`, 'g')
/** 原文里的任务项（引用、列表里的也算）：标记里的字、后面的空白、这一项第一行的字 */
const SOURCE_TASK = /^[ \t>]*(?:[-+*]|\d{1,9}[.)])[ \t]+\[([ xX])\]([ \t]*)(.*)$/

/** 一项的字，比较用：去掉转 Markdown 时临时标的记号（私用区的字）、行尾的空格和硬换行的反斜杠 */
const itemKey = (text: string): string => text.replace(/[\uE000-\uF8FF]/g, '').replace(/[ \t\\]+$/, '')

/** 转 Markdown 前：勾选框后面的空格换成记号，只有 [ ] 的列表项在 ] 后面加上记号 */
export function markTasks(html: string): string {
  return html.replace(CHECKBOX, `$1${MARK}`).replace(LITERAL, `$1${MARK}`)
}

/** 打开时原文里的任务项（同样的字有几项时用第一项的） */
export function sourceTasks(source: string): SourceTasks {
  const tasks: SourceTasks = new Map()
  for (const line of source.split('\n')) {
    const m = SOURCE_TASK.exec(line.replace(/\r$/, ''))
    // 「[ ]字」（中间没有空白）不是任务
    if (!m || (m[3] && !m[2])) continue
    const key = itemKey(m[3])
    if (!tasks.has(key)) tasks.set(key, { mark: m[1], gap: m[2] })
  }
  return tasks
}

/** markTasks 后转出来的 Markdown：每个任务标记后面写一个空格，有原文的照原文（见文件开头） */
export function restoreTasks(md: string, tasks: SourceTasks): string {
  if (!md.includes(MARK)) return md
  let upper = 0
  let lower = 0
  for (const t of tasks.values()) {
    if (t.mark === 'X') upper++
    else if (t.mark === 'x') lower++
  }
  const usual = upper > lower ? 'X' : 'x'
  return md
    .replace(new RegExp(`\\[([ xX])\\]( ?)${MARK}([^\\n${MARK}]*)`, 'g'), (_, mark: string, box: string, rest: string) => {
      const src = tasks.get(itemKey(rest))
      // 勾选框（Lute 写的是 [ ] 或 [X]）：勾没勾照编辑区的，和原文一样打了勾时照原文的 x / X；只有 [ ] 的是字，原样
      const checked = box && mark !== ' ' ? (src && src.mark !== ' ' ? src.mark : usual) : mark
      return `[${checked}]${src?.gap ?? ' '}${rest}`
    })
    .split(MARK)
    .join('')
}

/** 给编辑器的 Lute 换上任务标记后面正好一个空格的转 Markdown（见文件开头）。source：打开时的原文 */
export function keepTaskMarkers(lute: TaskLute, source: string): void {
  const toMd = lute.VditorIRDOM2Md.bind(lute)
  const tasks = sourceTasks(source)
  lute.VditorIRDOM2Md = (html) => (html.includes(MARK) ? toMd(html) : restoreTasks(toMd(markTasks(html)), tasks))
}
