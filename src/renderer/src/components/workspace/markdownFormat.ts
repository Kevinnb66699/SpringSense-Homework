/**
 * ⌘B / ⌘I 没选中文字、光标在一个词中间时加在整个词上（用户定的）；⌘K 选中的是网址时直接当链接的地址。
 * 即时渲染（editorFormat.ts）和「源码 + 预览」（markdownSource.ts）两种模式共用的纯函数（单元测试用）
 */

const HAN = /\p{Script=Han}/u
/** 词里的字：字母（别的语言的也算）、数字、下划线（和 \w 一样，只是不只英文） */
const LETTER = /[\p{L}\p{M}\p{N}_]/u

/** 字 ch 算哪一类词：han 连着的汉字是一个词；word 连着的字母、数字、下划线是一个词；null 空格、标点等，不在词里 */
function kindOf(ch: string | undefined): 'han' | 'word' | null {
  if (!ch) return null
  if (HAN.test(ch)) return 'han'
  return LETTER.test(ch) ? 'word' : null
}

/** text 里第 i 个位置（UTF-16 下标）前面、后面的那个字（码位） */
const charBefore = (text: string, i: number): string | undefined => {
  if (i <= 0) return undefined
  const lo = text.charCodeAt(i - 1)
  return lo >= 0xdc00 && lo <= 0xdfff && i >= 2 ? text.slice(i - 2, i) : text[i - 1]
}
const charAfter = (text: string, i: number): string | undefined => (i < text.length ? String.fromCodePoint(text.codePointAt(i) ?? 0) : undefined)

/**
 * 光标在 text 的第 at 个位置：在一个词的中间（前后两个字是同一类词里的字）时返回这个词 [开头, 结尾)。
 * 连着的汉字（中间没有标点、空格）算一个词，连着的字母、数字、下划线算一个词；汉字和字母挨着的地方是两个词的边界。
 * 在词的开头、结尾、空格或标点旁边返回 null（照旧插入一对空的记号，接着打字）
 */
export function wordAt(text: string, at: number): [number, number] | null {
  const kind = kindOf(charBefore(text, at))
  if (!kind || kindOf(charAfter(text, at)) !== kind) return null
  let start = at
  for (let ch = charBefore(text, start); ch && kindOf(ch) === kind; ch = charBefore(text, start)) start -= ch.length
  let end = at
  for (let ch = charAfter(text, end); ch && kindOf(ch) === kind; ch = charAfter(text, end)) end += ch.length
  return [start, end]
}

/** ⌘K 插入的链接地址的占位：插好后选中它，打字、粘贴网址就换掉它 */
export const LINK_PLACEHOLDER = 'https://'

/** 选中的文字是网址（http://、https://、mailto:，中间没有空格）时返回它（两头的空白去掉），⌘K 直接用它当链接的地址；不是返回 null */
export function linkUrl(text: string): string | null {
  const url = text.trim()
  return /^(?:https?:\/\/|mailto:)[^\s<>]+$/i.test(url) ? url : null
}
