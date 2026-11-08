/**
 * 任务列表（- [ ] / - [x]）存成勾选框后面正好一个空格，没改的任务项照原文。
 * Vditor 即时渲染里的 Lute 把「- [ ] 任务」画成勾选框、一个空格、字（<input type="checkbox"> 任务，空格在字的文本里），
 * 转回 Markdown（VditorIRDOM2Md，取内容、保存都用它）时先写「[ ] 」，再把后面的字原样写上——空格多了一个：
 * 改了列表里的一个字再保存，这个列表的每一项都变成「- [ ]  任务」（两个空格），打了勾的还总是写成大写的 [X]（文件里大多是 [x]，GitHub 上打勾写的也是）。
 * 重画（SpinVditorIRDOM）没有这个问题（即时渲染模式下 Lute 画出来总是一个空格），只换转回 Markdown 的：
 * - 转之前（markTasks）勾选框后面的空格换成记号；只有 [ ] 的列表项（后面没有字，Lute 不当成任务，画成字「[ ]」）在 ] 后面加上记号。
 *   Lute 写出来记号紧跟在它写的任务标记后面（「[ ] 记号」「[ ]记号」），就知道哪些是任务的标记（不会动到代码块、表格里像任务的字）。
 *   勾选框后面紧接着标题、列表、引用、代码块等块（「- [ ] # 第一题」）的不标：记号会被 Lute 写成单独的一段，标题跑到下一行；Lute 原来的写法本来就是一个空格；
 * - 转出来以后（restoreTasks）每个标记后面写一个空格。原文里有字一样的任务项时照它：标记和字中间的空格（两个空格的、Tab 的也不变），
 *   打了勾的 x / X（勾选状态还是照编辑区的）；找不到的（新加的、改了字的）一个空格，打了勾的照原文里多数的写法（没有打勾的写 x）。
 *   字一样的有几项时按先后一项对一项（第几个「同上」照原文第几个「同上」）；代码块里像任务的行不算原文的任务项。
 * 要在 keepHardBreaks（markdownBreaks.ts）之前换：它转出的每一行和原文比（硬换行的记号照原文），任务的标记要先照原文写好。
 */

/** 转 Markdown 时临时标在任务标记后面（私用区的字；markdownBreaks.ts 用的是 U+E000）。文档里本来就有这个字时不标，退回 Lute 原来的写法 */
const MARK = '\uE001'

/** 编辑器 Lute 里换掉的函数 */
export interface TaskLute {
  VditorIRDOM2Md(html: string): string
}

/** 原文里的任务项：这一项的字（第一行，比较用）→ 字一样的每一项（按先后）标记里的字（' '、x、X）和标记后面的空白 */
export type SourceTasks = Map<string, { mark: string; gap: string }[]>

// 标签的属性（属性值里可以有 >）
const ATTRS = `(?:[^>"']|"[^"]*"|'[^']*')*`
/** 列表项的开头（松散列表的列表项里先是段落） */
const ITEM = `<li\\b${ATTRS}>(?:<p\\b${ATTRS}>)?`
/**
 * 列表项开头的勾选框，和它后面的空格（光标 <wbr> 可能在中间）。后面紧接着是块（标题、子列表、引用、代码块、公式块、HTML 块、表格）的不算：
 * Lute 把它们画成 <input> 后面跟着块，记号写成单独的一段；没有记号时 Lute 写的是「[ ] # 第一题」。段落（工具栏把松散列表切换成任务列表时的 <input> <p>）照常标
 */
const CHECKBOX = new RegExp(
  `(${ITEM}<input\\b(?=${ATTRS}\\btype="checkbox")${ATTRS}>(?:<wbr>)?)(?!(?: |&nbsp;|\\u00a0|<wbr>)*<(?:h[1-6]|ul|ol|div|blockquote|pre|table)\\b)(?: |&nbsp;|\\u00a0)*`,
  'g'
)
/** 只有 [ ] 的列表项：后面是这一项（段落）的结尾或子列表等 */
const LITERAL = new RegExp(`(${ITEM}\\[[ xX]\\])(?=[ \\u200b]*(?:<wbr>)?[ \\u200b]*(?:</li>|</p>|<(?:ul|ol|div|blockquote)\\b))`, 'g')
/** 原文里的任务项（引用、列表里的也算）：标记里的字、后面的空白、这一项第一行的字 */
const SOURCE_TASK = /^[ \t>]*(?:[-+*]|\d{1,9}[.)])[ \t]+\[([ xX])\]([ \t]*)(.*)$/
/** 转出来的任务标记（勾选框 Lute 写成「[ ] 」，只有 [ ] 的字后面没有空格）、记号、这一行后面的字 */
const MARKED = new RegExp(`\\[([ xX])\\]( ?)${MARK}([^\\n${MARK}]*)`, 'g')

/** 一项的字，比较用：去掉转 Markdown 时临时标的记号（私用区的字）、行尾的空格和硬换行的反斜杠 */
const itemKey = (text: string): string => text.replace(/[\uE000-\uF8FF]/g, '').replace(/[ \t\\]+$/, '')

/** 转出来的一项在原文里按什么字找。没有字的勾选框（回车新建的、字删光了的）是新的，不找：原文里没有字的任务项 Lute 画成字「[ ]」，不是勾选框 */
const findKey = (box: string, rest: string): string | null => (box && !itemKey(rest) ? null : itemKey(rest))

/** 转 Markdown 前：勾选框后面的空格换成记号，只有 [ ] 的列表项在 ] 后面加上记号 */
export function markTasks(html: string): string {
  return html.replace(CHECKBOX, `$1${MARK}`).replace(LITERAL, `$1${MARK}`)
}

/** 打开时原文里的任务项（同样的字有几项时按先后都记下）。代码块里的不算（和 markdownBreaks.ts 的 sourceBreaks 一样认 ``` / ~~~，列表、引用里的也算） */
export function sourceTasks(source: string): SourceTasks {
  const tasks: SourceTasks = new Map()
  let fence = ''
  for (const raw of source.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const f = /^[\s>]*(?:(?:[-+*]|\d+[.)])\s+)?(`{3,}|~{3,})/.exec(line)?.[1]
    if (f && (!fence || (f[0] === fence[0] && f.length >= fence.length))) {
      fence = fence ? '' : f
      continue
    }
    const m = fence ? null : SOURCE_TASK.exec(line)
    // 「[ ]字」（中间没有空白）不是任务
    if (!m || (m[3] && !m[2])) continue
    const key = itemKey(m[3])
    tasks.set(key, [...(tasks.get(key) ?? []), { mark: m[1], gap: m[2] }])
  }
  return tasks
}

/** markTasks 后转出来的 Markdown：每个任务标记后面写一个空格，有原文的照原文（见文件开头） */
export function restoreTasks(md: string, tasks: SourceTasks): string {
  if (!md.includes(MARK)) return md
  let upper = 0
  let lower = 0
  for (const list of tasks.values())
    for (const t of list) {
      if (t.mark === 'X') upper++
      else if (t.mark === 'x') lower++
    }
  const usual = upper > lower ? 'X' : 'x'
  // 这次转出来的每种字各有几项；原文里字一样的、还没对上的
  const count = new Map<string | null, number>()
  for (const m of md.matchAll(MARKED)) {
    const key = findKey(m[2], m[3])
    count.set(key, (count.get(key) ?? 0) + 1)
  }
  const left = new Map([...tasks].map(([key, list]) => [key, [...list]]))
  return md
    .replace(MARKED, (_, mark: string, box: string, rest: string) => {
      const key = findKey(box, rest)
      const list = (key !== null && left.get(key)) || []
      // 和原文里一样多（打勾、改了别的项）：按先后一项对一项；不一样多（加了、删了、改了其中一项的字）：先找勾没勾一样的
      const k = key !== null && count.get(key) === tasks.get(key)?.length ? 0 : Math.max(0, list.findIndex((t) => (t.mark === ' ') === (mark === ' ')))
      const src = list.splice(k, 1)[0]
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
