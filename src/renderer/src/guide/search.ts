// 使用指南的搜索（纯函数，不碰 DOM）：输入的每个词都要出现（不分大小写，中文按字串找），
// 小节的标题、说明、模块名里都算；按键符号和英文名互认（⌘ = cmd = command，⇧ = shift，⌥ = option = alt，⌃ = ctrl，↵ = enter = return），
// 「⌘F」找的是 ⌘F 这一个组合，不会把所有带 F 的都找出来。
import type { GuideModule, Shortcut } from './types'

/** 文字里的一段：普通的字，或者反引号括起来的按键 */
export interface InlinePart {
  text: string
  key: boolean
}

/** 「按 `⌘F` 查找」→ 普通的字和按键分开；按键本身带反引号时像 Markdown 一样用两个反引号括起来（``⌃` ``）；没配对的反引号当普通的字 */
export function inlineParts(text: string): InlinePart[] {
  const out: InlinePart[] = []
  const re = /``\s?(.+?)\s?``|`([^`]+)`/g
  let at = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), key: false })
    out.push({ text: m[1] ?? m[2], key: true })
    at = m.index + m[0].length
  }
  if (at < text.length) out.push({ text: text.slice(at), key: false })
  return out
}

/** 去掉按键的反引号：显示、搜索用的纯文字 */
export function plainText(text: string): string {
  return inlineParts(text)
    .map((p) => p.text)
    .join('')
}

const SYMBOLS: [RegExp, string][] = [
  [/⌘/g, 'cmd+'],
  [/⇧/g, 'shift+'],
  [/⌥/g, 'option+'],
  [/⌃/g, 'ctrl+'],
  [/↵/g, 'enter']
]
const ALIASES: Record<string, string> = { command: 'cmd', alt: 'option', opt: 'option', control: 'ctrl', return: 'enter' }
/** 单独搜这些词时也标在键帽上 */
const KEY_WORDS = new Set(['cmd', 'shift', 'option', 'ctrl', 'enter', 'tab', 'esc'])

/** 统一成小写、按键符号换成英文名（⇧⌘Z → shift+cmd+z） */
export function normalize(text: string): string {
  let s = text.toLowerCase()
  for (const [re, word] of SYMBOLS) s = s.replace(re, word)
  return s
}

/** 输入的搜索词：按空白分开，统一写法；英文别名换成同一个（command → cmd） */
export function searchTerms(query: string): string[] {
  return normalize(query)
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.replace(/[a-z]+/g, (w) => ALIASES[w] ?? w))
}

/** 每个词都在 haystack 里（haystack 已经 normalize 过） */
export function matchesAll(haystack: string, terms: string[]): boolean {
  return terms.every((t) => haystack.includes(t))
}

export interface GuideSearchResult {
  /** 输入的词（空 = 没在搜，全部显示） */
  terms: string[]
  /** 对上了的小节 id */
  sections: Set<string>
  /** 有对上了的小节的模块 id */
  modules: Set<string>
  /** 对上了的快捷键（下标） */
  shortcuts: Set<number>
  /** 一共找到几条（小节 + 快捷键） */
  count: number
}

const sectionText = (m: GuideModule, s: GuideModule['sections'][number]): string =>
  normalize([m.title, s.title, ...s.body.map(plainText), ...(s.keywords ?? [])].join('\n'))

// 按键用 plainText 去掉括按键的反引号（按键本身是反引号时留着：``⌃` `` → ⌃`）
const shortcutText = (s: Shortcut): string => normalize([plainText(s.keys), s.action, s.where].join('\n'))

/** 在整份指南（模块 + 快捷键表）里找 */
export function searchGuide(modules: readonly GuideModule[], shortcuts: readonly Shortcut[], query: string): GuideSearchResult {
  const terms = searchTerms(query)
  const sections = new Set<string>()
  const found = new Set<string>()
  for (const m of modules)
    for (const s of m.sections)
      if (!terms.length || matchesAll(sectionText(m, s), terms)) {
        sections.add(s.id)
        found.add(m.id)
      }
  const keys = new Set<number>()
  shortcuts.forEach((s, i) => {
    if (!terms.length || matchesAll(shortcutText(s), terms)) keys.add(i)
  })
  return { terms, sections, modules: found, shortcuts: keys, count: sections.size + keys.size }
}

/** 一段字里标出搜到的词（不分大小写；按键另外看 keyHit） */
export function highlightParts(text: string, terms: string[]): { text: string; hit: boolean }[] {
  // 按键写法的词（cmd+f、shift）标在键帽上，不在普通的字里找
  const words = [...new Set(terms.filter((t) => !t.includes('+') && !KEY_WORDS.has(t)))].sort((a, b) => b.length - a.length)
  if (!words.length || !text) return [{ text, hit: false }]
  const lower = text.toLowerCase()
  const out: { text: string; hit: boolean }[] = []
  let at = 0
  let plain = 0
  while (at < text.length) {
    const w = words.find((x) => lower.startsWith(x, at))
    if (w) {
      if (plain < at) out.push({ text: text.slice(plain, at), hit: false })
      out.push({ text: text.slice(at, at + w.length), hit: true })
      at += w.length
      plain = at
    } else at++
  }
  if (plain < text.length) out.push({ text: text.slice(plain), hit: false })
  return out
}

/** 这个键帽上的按键是不是搜的那个（⌘F 对 cmd+f、⌘ 对 cmd；单个字母只认正好是它的键） */
export function keyHit(key: string, terms: string[]): boolean {
  const k = normalize(key)
  return terms.some((t) => (t.includes('+') || KEY_WORDS.has(t) ? k.includes(t) : k === t))
}
