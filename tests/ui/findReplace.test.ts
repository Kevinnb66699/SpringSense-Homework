// Markdown 编辑器的查找、替换里不碰浏览器的部分（findReplace.ts）：匹配、$1 展开、替换改哪几个片段；
// 编辑区里哪些字算：用应用里同一个 Lute（Vditor 自带）把 Markdown 画成即时渲染的 HTML，解析成一棵假的 DOM 再收集，
// 替换后再交给 Lute 转回 Markdown，看 ** 等标记、公式、硬换行没被破坏
import { beforeAll, describe, expect, it } from 'vitest'
import {
  applyReplace,
  collectBlocks,
  compileQuery,
  countLabel,
  escapeRe,
  expandReplacement,
  findMatches,
  indexAtOrAfter,
  MAX_MATCHES,
  ownsFindKey,
  piecesOf,
  planReplace,
  textOf,
  type Match,
  type Segment
} from '../../src/renderer/src/components/workspace/findReplace'
import { keepHardBreaks } from '../../src/renderer/src/components/workspace/markdownBreaks'
import { mathOptions } from '../../src/renderer/src/components/workspace/markdownMath'

interface LuteEngine {
  SetInlineMathAllowDigitAfterOpenMarker(allow: boolean): void
  SetVditorCodeBlockPreview(enable: boolean): void
  SetSanitize(enable: boolean): void
  Md2VditorIRDOM(md: string): string
  VditorIRDOM2Md(html: string): string
  SpinVditorIRDOM(html: string): string
}

const LUTE_PATH = '../../node_modules/vditor/dist/js/lute/lute.min.js'
let newLute: () => LuteEngine

beforeAll(async () => {
  await import(/* @vite-ignore */ LUTE_PATH)
  newLute = () => {
    const lute = (globalThis as unknown as { Lute: { New(): LuteEngine } }).Lute.New()
    lute.SetInlineMathAllowDigitAfterOpenMarker(mathOptions().inlineDigit)
    lute.SetVditorCodeBlockPreview(false)
    lute.SetSanitize(true)
    return lute
  }
})

// ---- 一棵假的 DOM：够 collectBlocks / replaceData / remove 用，能再写回 HTML 交给 Lute ----

class FakeText {
  readonly nodeType = 3
  parent: FakeEl | null = null
  constructor(public data: string) {}
  replaceData(offset: number, count: number, data: string): void {
    this.data = this.data.slice(0, offset) + data + this.data.slice(offset + count)
  }
}

class FakeEl {
  readonly nodeType = 1
  childNodes: (FakeEl | FakeText)[] = []
  parent: FakeEl | null = null
  constructor(
    public tagName: string,
    public attrs: [string, string][]
  ) {}
  getAttribute(name: string): string | null {
    return this.attrs.find(([n]) => n === name)?.[1] ?? null
  }
  append(c: FakeEl | FakeText): void {
    c.parent = this
    this.childNodes.push(c)
  }
  remove(): void {
    const list = this.parent!.childNodes
    list.splice(list.indexOf(this), 1)
  }
}

const VOID = new Set(['br', 'img', 'input', 'hr', 'wbr'])
const decode = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
const encode = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Lute 画出来的 HTML → 假的 DOM（根是编辑区的 pre.vditor-reset） */
function parse(html: string): FakeEl {
  const root = new FakeEl('PRE', [['class', 'vditor-reset']])
  const stack = [root]
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const top = stack[stack.length - 1]
    if (m[4] !== undefined) top.append(new FakeText(decode(m[4])))
    else if (m[1]) stack.pop()
    else {
      const attrs = Array.from(m[3].matchAll(/([\w-]+)(?:="([^"]*)")?/g), (a): [string, string] => [a[1], decode(a[2] ?? '')])
      const el = new FakeEl(m[2].toUpperCase(), attrs)
      top.append(el)
      if (!VOID.has(m[2].toLowerCase()) && !m[3].trimEnd().endsWith('/')) stack.push(el)
    }
  }
  return root
}

function serialize(n: FakeEl | FakeText): string {
  if (n instanceof FakeText) return encode(n.data)
  const tag = n.tagName.toLowerCase()
  const attrs = n.attrs.map(([k, v]) => ` ${k}="${v.replace(/"/g, '&quot;')}"`).join('')
  return VOID.has(tag) ? `<${tag}${attrs} />` : `<${tag}${attrs}>${n.childNodes.map(serialize).join('')}</${tag}>`
}

type Seg = Segment<FakeText, FakeEl>

/** 打开 md：编辑区的假 DOM 和收集到的段 */
function open(md: string): { lute: LuteEngine; root: FakeEl; blocks: Seg[][]; texts: string[] } {
  const lute = newLute()
  keepHardBreaks(lute, md)
  const root = parse(lute.Md2VditorIRDOM(md))
  const blocks = collectBlocks<FakeText, FakeEl>(root)
  return { lute, root, blocks, texts: blocks.map((b) => textOf(b)) }
}

/** 和 vditorFind.ts 的 replace 一样改假的 DOM（applyReplace，不经过 Vditor 重画），再用 Lute 转回 Markdown */
function replaceIn(md: string, query: string, template: string, opts = { caseSensitive: false, regex: false }, which?: number): string {
  const { lute, root, blocks, texts } = open(md)
  const re = compileQuery(query, opts) as RegExp
  const all = findMatches(texts, re)
  const matches = which === undefined ? all : [all[which]]
  for (const el of applyReplace(blocks, matches, template, opts.regex)) el.remove()
  return lute.VditorIRDOM2Md(root.childNodes.map(serialize).join(''))
}

const plain = { caseSensitive: false, regex: false }
const exec = (re: RegExp, s: string): RegExpExecArray => new RegExp(re.source, re.flags.replace('g', '')).exec(s)!

describe('compileQuery：查找框里的字 → 正则', () => {
  it('普通查找：特殊字符按字面找，默认不区分大小写，区分大小写时只找一样的', () => {
    const re = compileQuery('a.b*(c)', plain) as RegExp
    expect(findMatches(['xa.b*(c)y axbbc'], re).map((m) => m.exec[0])).toEqual(['a.b*(c)'])
    expect(findMatches(['Apple apple APPLE'], compileQuery('apple', plain) as RegExp)).toHaveLength(3)
    expect(findMatches(['Apple apple APPLE'], compileQuery('apple', { caseSensitive: true, regex: false }) as RegExp)).toHaveLength(1)
  })

  it('正则：Unicode 写法（\\p{Script=Han}）和老写法（\\-）都能用；写错了是 error，不抛出；空的是 null', () => {
    const han = compileQuery('\\p{Script=Han}+', { caseSensitive: false, regex: true }) as RegExp
    expect(findMatches(['abc 中文 def 汉字'], han).map((m) => m.exec[0])).toEqual(['中文', '汉字'])
    const legacy = compileQuery('a\\-b', { caseSensitive: false, regex: true }) as RegExp
    expect(findMatches(['xa-by'], legacy)).toHaveLength(1)
    for (const bad of ['(', '[a', 'a{2,1}', '*'])
      expect(compileQuery(bad, { caseSensitive: false, regex: true })).toEqual({ error: '正则表达式有误' })
    expect(compileQuery('', plain)).toBeNull()
  })
})

describe('findMatches', () => {
  it('中文、每段分开找（不跨段），位置是这一段里的', () => {
    const re = compileQuery('答案', plain) as RegExp
    const ms = findMatches(['第一题答案：1', '没有', '答案答案'], re)
    expect(ms.map(({ block, start, end }) => [block, start, end])).toEqual([
      [0, 3, 5],
      [2, 0, 2],
      [2, 2, 4]
    ])
    // 跨段的不算
    expect(findMatches(['ab', 'cd'], compileQuery('bc', plain) as RegExp)).toEqual([])
  })

  it('只匹配到空字符串的不算，也不会卡住；最多找 MAX_MATCHES 处', () => {
    const re = compileQuery('x*', { caseSensitive: false, regex: true }) as RegExp
    expect(findMatches(['abxxc😀x'], re).map((m) => [m.start, m.end])).toEqual([
      [2, 4],
      [7, 8]
    ])
    expect(findMatches(['^'], compileQuery('^', { caseSensitive: false, regex: true }) as RegExp)).toEqual([])
    expect(findMatches(['a'.repeat(MAX_MATCHES + 50)], compileQuery('a', plain) as RegExp)).toHaveLength(MAX_MATCHES)
  })
})

describe('替换成什么、改哪几个片段', () => {
  it('expandReplacement：$1、$&、$$、$<名字>、$`、$\'，两位数的组不存在时按一位数算，$0 原样', () => {
    const m = exec(/(\w+)@(?<host>\w+)/, 'mail: bob@site!')
    expect(expandReplacement('$2 at $1', m)).toBe('site at bob')
    expect(expandReplacement('[$&] $$1 $<host>', m)).toBe('[bob@site] $1 site')
    expect(expandReplacement('$`|$\'', m)).toBe('mail: |!')
    expect(expandReplacement('$10 $0 $9', m)).toBe('bob0 $0 $9')
    // 没参与匹配的组是空的；没有命名组时 $<x> 原样
    expect(expandReplacement('<$1>', exec(/(a)?b/, 'b'))).toBe('<>')
    expect(expandReplacement('$<x>', exec(/b/, 'b'))).toBe('$<x>')
  })

  it('piecesOf：匹配分在哪几个片段里', () => {
    expect(piecesOf([2, 2, 3], 1, 5)).toEqual([
      { seg: 0, from: 1, to: 2 },
      { seg: 1, from: 0, to: 2 },
      { seg: 2, from: 0, to: 1 }
    ])
    // 正好从片段的开头开始
    expect(piecesOf([2, 2], 2, 3)).toEqual([{ seg: 1, from: 0, to: 1 }])
  })

  it('planReplace：替换成的字放进开头所在的片段，后面的片段里删掉；从后往前排', () => {
    const blocks = [[{ text: '普通' }, { text: '粗体' }, { text: '文字' }], [{ text: 'aa' }]]
    const ms = findMatches(['普通粗体文字', 'aa'], compileQuery('通粗|a', { caseSensitive: false, regex: true }) as RegExp)
    expect(planReplace(blocks, ms, '[$&]', true)).toEqual([
      { block: 1, seg: 0, from: 1, to: 2, text: '[a]' },
      { block: 1, seg: 0, from: 0, to: 1, text: '[a]' },
      { block: 0, seg: 1, from: 0, to: 1, text: '' },
      { block: 0, seg: 0, from: 1, to: 2, text: '[通粗]' }
    ])
    // 不是正则时 $1 原样
    expect(planReplace(blocks, ms.slice(0, 1), '$1', false)[1].text).toBe('$1')
  })

  it('indexAtOrAfter：光标处或后面的第一处，后面没有了从头开始；countLabel', () => {
    const ms = findMatches(['a b a', 'x', 'a'], compileQuery('a', plain) as RegExp)
    expect(indexAtOrAfter(ms, null)).toBe(0)
    expect(indexAtOrAfter(ms, { block: 0, offset: 1 })).toBe(1)
    expect(indexAtOrAfter(ms, { block: 1, offset: 0 })).toBe(2)
    expect(indexAtOrAfter(ms, { block: 2, offset: 1 })).toBe(0)
    expect(indexAtOrAfter([] as Match[], { block: 0, offset: 0 })).toBe(-1)
    expect(countLabel(2, 12)).toBe('3/12')
    expect(countLabel(-1, 0)).toBe('无结果')
    expect(countLabel(0, MAX_MATCHES)).toBe(`1/${MAX_MATCHES}+`)
  })
})

describe('选中的字预填、⌘F 由谁管', () => {
  it('escapeRe：正则模式下预填选中的字时按字面找', () => {
    const re = compileQuery(escapeRe('f(x) = a.b*'), { caseSensitive: false, regex: true }) as RegExp
    expect(findMatches(['g f(x) = a.b* fx'], re).map((m) => m.exec[0])).toEqual(['f(x) = a.b*'])
  })

  it('ownsFindKey：焦点在文件树、标签、按钮、body 上时编辑器管；在输入框、终端、可编辑的地方时不管；弹窗里的只管同一个弹窗里的编辑器；分栏时另一栏的不管', () => {
    const editor = { closest: () => null }
    for (const tagName of ['BUTTON', 'BODY', 'DIV']) expect(ownsFindKey({ tagName, isContentEditable: false, closest: () => null }, editor)).toBe(true)
    for (const tagName of ['INPUT', 'TEXTAREA', 'select']) expect(ownsFindKey({ tagName, closest: () => null }, editor)).toBe(false)
    expect(ownsFindKey({ tagName: 'DIV', isContentEditable: true }, editor)).toBe(false)
    const dialog = { name: 'modal' }
    const inDialog = { tagName: 'BUTTON', closest: () => dialog }
    const dialogEditor = { closest: (s: string) => (s.includes('dialog') ? dialog : null) }
    expect(ownsFindKey(inDialog, editor)).toBe(false)
    expect(ownsFindKey(inDialog, dialogEditor)).toBe(true)
    expect(ownsFindKey({ tagName: 'BUTTON', closest: () => null }, dialogEditor)).toBe(false)
    // 分栏时焦点不在的那一栏（编辑区带 data-group-idle）
    const idle = { name: 'pane' }
    const idleEditor = { closest: (s: string) => (s === '[data-group-idle]' ? idle : null) }
    expect(ownsFindKey({ tagName: 'BUTTON', closest: () => null }, idleEditor)).toBe(false)
  })
})

describe('collectBlocks：编辑区里哪些字算（Lute 画出来的即时渲染 HTML）', () => {
  const MD = [
    '# 标题 **粗**',
    '',
    '普通**粗体**文字 [链接](https://e.com) `code` $x^2$ a&copy;b :smile:',
    '',
    '- 项一',
    '- 项二',
    '  - 子项',
    '',
    '| 列 | b |',
    '| - | - |',
    '| 格子 | y |',
    '',
    '```js',
    'let a = 1',
    '```',
    '',
    '$$',
    'E=mc^2',
    '$$',
    '',
    '<div>html 块</div>',
    '',
    '第一行  ',
    '第二行',
    ''
  ].join('\n')

  it('标题的 #、加粗的 **、链接地址、HTML 实体的源码、emoji 的渲染、公式的预览都不算；段落、列表项、格子、代码、公式源码各是一段', () => {
    const { texts } = open(MD)
    expect(texts).toEqual([
      '标题 粗',
      '普通粗体文字 链接 code ',
      'x^2',
      // HTML 实体（©）把两边的字隔开
      ' a',
      'b ',
      '项一',
      '项二',
      '子项',
      '列',
      'b',
      '格子',
      'y',
      'let a = 1\n',
      'E=mc^2',
      '<div>html 块</div>',
      '第一行',
      '第二行'
    ])
    const all = texts.join('|')
    for (const hidden of ['**', '#', 'https', 'smile', '😄', 'copy', '©', '```', '$$']) expect(all).not.toContain(hidden)
  })

  it('跨过加粗的匹配分在两个文本节点里；行内公式、公式块、HTML 块的源码平时藏着（hidden 是要展开的节点），代码块的源码一直看得见', () => {
    const { blocks, texts } = open(MD)
    const [m] = findMatches(texts, compileQuery('通粗', plain) as RegExp)
    const segs = blocks[m.block]
    const pieces = piecesOf(
      segs.map((s) => s.text.length),
      m.start,
      m.end
    )
    expect(pieces.map((p) => segs[p.seg].text)).toEqual(['普通', '粗体'])
    expect(segs[pieces[1].seg].inline.map((e) => e.getAttribute('data-type'))).toEqual(['strong'])
    const hiddenOf = (text: string): string | null | undefined => blocks.find((b) => textOf(b) === text)?.[0].hidden?.getAttribute('data-type')
    expect(hiddenOf('x^2')).toBe('inline-node')
    expect(hiddenOf('E=mc^2')).toBe('math-block')
    expect(hiddenOf('<div>html 块</div>')).toBe('html-block')
    expect(hiddenOf('let a = 1\n')).toBeUndefined()
    // 每段都记着最外面那一层的块：替换后让 Vditor 重画它
    expect(blocks.find((b) => textOf(b) === '子项')?.[0].top?.tagName).toBe('UL')
  })

  it('图片、HTML 实体、emoji、脚注的角标这些看得见的东西把两边的字隔开：匹配不跨过它们（替换时不会删掉另一边的字）', () => {
    expect(open('a![i](x.png)b\n').texts).toEqual(['a', 'b'])
    expect(open('a&copy;b\n').texts).toEqual(['a', 'b'])
    expect(open('a :smile: b\n').texts).toEqual(['a ', ' b'])
    expect(open('a&amp;b\n').texts).toEqual(['a', 'b'])
    for (const md of ['a![i](x.png)b\n', 'a&copy;b\n', 'a :smile: b\n']) expect(replaceIn(md, 'ab', 'X')).toBe(md)
    expect(replaceIn('a![i](x.png)b\n', 'b', 'X')).toBe('a![i](x.png)X\n')
  })

  it('脚注、链接引用的定义开头的 [^1]: / [r]: 不算（正文里引用的标签藏着，只换了定义这边引用就断了）；定义的内容、地址算，每个定义各是一段', () => {
    const footnote = '脚注[^1]后\n\n[^1]: 内容 1\n'
    expect(open(footnote).texts).toEqual(['脚注', '后', '内容 1'])
    expect(replaceIn(footnote, '1', '2')).toBe('脚注[^1]后\n\n[^1]: 内容 2\n')
    const refs = '[t][r] [u][s]\n\n[r]: https://e.com\n[s]: https://r.com\n'
    expect(open(refs).texts).toEqual(['t u', 'https://e.com\n', 'https://r.com\n'])
    expect(replaceIn(refs, 'r', 'x')).toBe('[t][r] [u][s]\n\n[r]: https://e.com\n[s]: https://x.com\n')
  })

  it('零宽空格把一个文本节点分成几个片段（位置还是在这个节点里的）', () => {
    const root = parse('<p data-block="0">ab​cd</p>')
    const blocks = collectBlocks<FakeText, FakeEl>(root)
    expect(blocks[0].map((s) => [s.text, s.offset])).toEqual([
      ['ab', 0],
      ['cd', 3]
    ])
    expect(blocks[0][0].node).toBe(blocks[0][1].node)
  })
})

describe('替换后转回 Markdown：标记、公式、代码块、硬换行都还在', () => {
  it('跨过加粗替换：替换成的字在开头那边，** 不动', () => {
    expect(replaceIn('普通**粗体**文字\n', '通粗', 'X')).toBe('普X**体**文字\n')
    expect(replaceIn('普通**粗体**文字\n', '体文', 'Y')).toBe('普通**粗Y**字\n')
  })

  it('加粗、链接、行内公式里的字全换没了：整个去掉，不留下「****」「[](地址)」「$$」；里面有图片的不去掉', () => {
    expect(replaceIn('普通**粗体**文字\n', '粗体', '')).toBe('普通文字\n')
    expect(replaceIn('看[这里](https://e.com)吧\n', '这里', '')).toBe('看吧\n')
    expect(replaceIn('a $x$ b\n', 'x', '')).toBe('a  b\n')
    expect(replaceIn('普通**粗体**文字\n', '通粗体文', '-')).toBe('普-字\n')
    expect(replaceIn('**图![](a.png)**\n', '图', '')).toBe('**![](a.png)**\n')
  })

  it('反斜杠转义（\\*）里的字换成别的：\\ 一起去掉，不留下反斜杠、不转义替换成的字；换成空的整个去掉', () => {
    expect(replaceIn('2\\*3\n', '*', '×')).toBe('2×3\n')
    expect(replaceIn('2\\*3 = 6 and a\\_b\n', '[*_]', 'x', { caseSensitive: false, regex: true })).toBe('2x3 = 6 and axb\n')
    expect(replaceIn('2\\*3\n', '*3', 'Y')).toBe('2Y\n')
    expect(replaceIn('2\\*3\n', '2*', 'X')).toBe('X3\n')
    expect(replaceIn('2\\*3\n', '*', '')).toBe('23\n')
    // 替换成的字自己写了转义：照样是转义
    expect(replaceIn('2\\*3\n', '*', '\\*')).toBe('2\\*3\n')
    expect(replaceIn('**2\\*3**\n', '*', '+')).toBe('**2+3**\n')
  })

  it('代码块、公式块的源码可以替换', () => {
    expect(replaceIn('```js\nlet apple = 1\n```\n', 'apple', 'pear')).toBe('```js\nlet pear = 1\n```\n')
    expect(replaceIn('$$\napple^2\n$$\n', 'apple', 'pear')).toBe('$$\npear^2\n$$\n')
  })

  it('正则 + $1；只替换其中一处；没替换的硬换行（行尾两个空格、反斜杠）一个字节都不变，替换了下一行的还是硬换行', () => {
    const md = 'x  \ny apple\n\nc\\\nd apple\n\n第 3-5 题\n'
    expect(replaceIn(md, '(\\d+)-(\\d+)', '$2–$1', { caseSensitive: false, regex: true })).toBe('x  \ny apple\n\nc\\\nd apple\n\n第 5–3 题\n')
    expect(replaceIn(md, 'apple', 'pear', plain, 0)).toBe('x  \ny pear\n\nc\\\nd apple\n\n第 3-5 题\n')
    // 下一行改了的硬换行写成两个空格（markdownBreaks.ts：改过的行用两个空格）
    expect(replaceIn(md, 'apple', 'pear')).toBe('x  \ny pear\n\nc  \nd pear\n\n第 3-5 题\n')
  })
})
