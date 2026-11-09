// AI 一键订正的纯逻辑：主进程校验 AI 给的订正、渲染进程「应用」时在当时的内容里重新找，都用这里的。
// 一处订正 = 文件里原样的一段（find）→ 改成什么（replace）。find 必须在内容里正好出现一次：没有、不止一处都不改（不猜是哪一处）。
// 换行：AI 回复里的换行多半是 \n，文件可能是 \r\n——找的时候两边都按 \n 比，位置换回原来的内容里；换上去的字用文件自己的换行（\r\n 的文件照样是 \r\n）

/** 一次最多列出这么多处订正（提示词里也这么要求，多出来的不要） */
export const FIX_EDITS_MAX = 30

/** 一段字在内容里的位置（JS 字符串的下标，from 含、to 不含） */
export interface FixRange {
  from: number
  to: number
}

const toLf = (text: string): string => text.replace(/\r\n?/g, '\n')

/** 文件里大多是哪种换行：\r\n 多就是 \r\n（Windows 上写的），不然 \n（和 markdownSource.ts 的 eolOf 一样） */
export function eolOf(text: string): '\n' | '\r\n' {
  const crlf = text.match(/\r\n/g)?.length ?? 0
  return crlf * 2 > (text.match(/\n/g)?.length ?? 0) ? '\r\n' : '\n'
}

/** 换行统一成 \n 的内容，和它每个位置在原来内容里的下标（没有 \r 时就是原样） */
function lfIndex(content: string): { text: string; at(i: number): number } {
  if (!content.includes('\r')) return { text: content, at: (i) => i }
  const map = new Int32Array(content.length + 1)
  let out = ''
  let n = 0
  for (let i = 0; i < content.length; i++) {
    map[n++] = i
    if (content[i] === '\r') {
      out += '\n'
      if (content[i + 1] === '\n') i++
    } else out += content[i]
  }
  map[n] = content.length
  return { text: out, at: (i) => map[i] }
}

/** find 在 content 里正好出现一次时它的位置；没有、不止一处（重叠的也算）、find 是空的或只有空白时是 null */
export function locateOnce(content: string, find: string): FixRange | null {
  if (!find.trim()) return null
  const { text, at } = lfIndex(content)
  const needle = toLf(find)
  const i = text.indexOf(needle)
  if (i < 0 || text.indexOf(needle, i + 1) >= 0) return null
  return { from: at(i), to: at(i + needle.length) }
}

/** replace 换成 content 用的换行 */
export function matchEol(replace: string, content: string): string {
  const lf = toLf(replace)
  return eolOf(content) === '\r\n' ? lf.replace(/\n/g, '\r\n') : lf
}

/** content 里的 find（正好一处）换成 replace（换行按 content 的）；找不到、不止一处时是 null */
export function replaceOnce(content: string, find: string, replace: string): string | null {
  const r = locateOnce(content, find)
  return r ? content.slice(0, r.from) + matchEol(replace, content) + content.slice(r.to) : null
}

/** 只差换行写法的两段字算一样（这样的「订正」什么都没改） */
export const sameText = (a: string, b: string): boolean => toLf(a) === toLf(b)

/** 两段有重叠（挨着的不算） */
export const overlaps = (a: FixRange, b: FixRange): boolean => a.from < b.to && b.from < a.to

/** 界面上原文前后最多带这么多个字（同一行里的；一行很长时，比如一整段 Markdown，只带挨着的这些） */
export const FIX_CONTEXT_MAX = 60

const isEol = (c: string | undefined): boolean => c === '\n' || c === '\r'
const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff

/**
 * 要改的那一段（r）所在的行里，它前面、后面的字（不含换行）：界面上和原文连起来显示整行，看得出改在哪一行的哪里。
 * 原文从行首开始时前面是空的，以换行结尾时后面是空的；超过 FIX_CONTEXT_MAX 个字的只带挨着的，远的那头换成「…」（不拆开 emoji 这样占两个位置的字）
 */
export function lineContext(content: string, r: FixRange): { before: string; after: string } {
  let from = r.from
  while (from > 0 && !isEol(content[from - 1]) && r.from - from <= FIX_CONTEXT_MAX) from--
  let to = r.to
  if (!isEol(content[r.to - 1])) while (to < content.length && !isEol(content[to]) && to - r.to <= FIX_CONTEXT_MAX) to++
  let before = content.slice(from, r.from)
  let after = content.slice(r.to, to)
  if (before.length > FIX_CONTEXT_MAX) {
    const i = before.length - FIX_CONTEXT_MAX
    before = '…' + before.slice(isLow(before.charCodeAt(i)) ? i + 1 : i)
  }
  if (after.length > FIX_CONTEXT_MAX) after = after.slice(0, isHigh(after.charCodeAt(FIX_CONTEXT_MAX - 1)) ? FIX_CONTEXT_MAX - 1 : FIX_CONTEXT_MAX) + '…'
  return { before, after }
}
