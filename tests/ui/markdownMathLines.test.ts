// 公式块存成什么样（markdownMathLines.ts，#39）：用应用里同一个 Lute（Vditor 自带），和编辑器一样先换上保留硬换行的（markdownBreaks.ts），
// 再换上这里的，取内容用只重写改了的块（markdownBlocks.ts）拼好再交给 oneLineMath。
// 写成一行的 $$…$$ 没改照原样、改了还是一行写成一行、改成几行的写成几行；列表项里的引用后面不多一行「>」；公式块前后新开的空行没打字不存；
// 别的块一个字节都不变。光标挪出公式块的判断（markdownMathCaret.ts 的 clickSide、keySide、gapKey）也在这里
import { beforeAll, describe, expect, it } from 'vitest'
import { keepSourceBlocks, topBlocks } from '../../src/renderer/src/components/workspace/markdownBlocks'
import { keepHardBreaks } from '../../src/renderer/src/components/workspace/markdownBreaks'
import { holdDollars } from '../../src/renderer/src/components/workspace/markdownDollars'
import { mathOptions } from '../../src/renderer/src/components/workspace/markdownMath'
import { clickSide, GAP, gapKey, keySide, SLOP } from '../../src/renderer/src/components/workspace/markdownMathCaret'
import {
  carryOneLine,
  dropEmptyGaps,
  dropStrayQuoteLines,
  keepMathLines,
  mathSources,
  ONE_LINE,
  oneLineMath,
  oneLineSources
} from '../../src/renderer/src/components/workspace/markdownMathLines'

interface LuteEngine {
  SetInlineMathAllowDigitAfterOpenMarker(allow: boolean): void
  SetVditorCodeBlockPreview(enable: boolean): void
  SetSanitize(enable: boolean): void
  Md2VditorIRDOM(md: string): string
  VditorIRDOM2Md(html: string): string
  SpinVditorIRDOM(html: string): string
}

// lute.min.js 不是模块：执行后挂到 globalThis.Lute 上（路径写成变量，不让类型检查去找它的声明）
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

const NODE = '<div data-block="0" data-type="math-block" class="vditor-ir__node">'
const CODE = /<code data-type="math-block" class="language-math">([\s\S]*?)<\/code>/g

/**
 * 编辑区里的公式块，交给 keepMathLines 标记（测试里没有 DOM：按 Lute 画出来的 HTML 做几个假的元素，记下标了什么），
 * 返回标好的 HTML（和浏览器里的 innerHTML 一样，标记在属性的最后）
 */
function markIr(lute: LuteEngine, md: string, ir: string): string {
  const contents = Array.from(ir.matchAll(CODE), (m) => m[1].replace(/<wbr>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'))
  const marks: (string | null)[] = contents.map(() => null)
  const nodes = contents.map((content, i) => ({
    querySelector: () => ({ textContent: content }),
    setAttribute: (name: string, value: string) => {
      expect(name).toBe(ONE_LINE)
      marks[i] = value
    }
  }))
  keepMathLines(lute, md, { querySelectorAll: () => nodes } as unknown as ParentNode)
  let k = 0
  return ir.replace(new RegExp(NODE, 'g'), (tag) => {
    const line = marks[k++]
    return line === null ? tag : `${tag.slice(0, -1)} ${ONE_LINE}="${line.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`
  })
}

/** 和编辑器一样打开 md：换好 Lute（keepHardBreaks → keepMathLines → keepSourceBlocks → holdDollars），标好编辑区；save 是 MarkdownEditor 取内容用的 */
function open(md: string): { lute: LuteEngine; ir: string; save: (html: string) => string } {
  const lute = newLute()
  keepHardBreaks(lute, md)
  const ir = markIr(lute, md, lute.Md2VditorIRDOM(md).replace(/<br \/>/g, '<br>'))
  const blocks = keepSourceBlocks(lute, md, ir)
  holdDollars(lute)
  return { lute, ir, save: (html) => oneLineMath(blocks(html), html) }
}

/** 编辑区里第一个含 has 的顶层块换成 change 的结果，再像 Vditor 输入后那样交给 Lute 重画这一块 */
function edit(lute: LuteEngine, ir: string, has: string, change: (block: string) => string): string {
  const blocks = topBlocks(ir)
  const k = blocks.findIndex((b) => b.includes(has))
  if (k < 0) throw new Error(`找不到 ${has}`)
  return blocks.map((b, i) => (i === k ? lute.SpinVditorIRDOM(change(b)).replace(/<wbr>/g, '') : b)).join('')
}

/** 公式块的原文里 from 换成 to */
const formula = (from: string, to: string) => (block: string) => block.replace(`language-math">${from}</code>`, () => `language-math">${to}<wbr></code>`)

const ISSUE = '1. asdfasdf\n    > $$asdfasdf$$\n2. asdf\n'

describe('Lute 本身（为什么要 markdownMathLines）', () => {
  it('写成一行的公式块转回来是三行；列表项里的引用最后多一行「>」', () => {
    const lute = newLute()
    expect(lute.VditorIRDOM2Md(lute.Md2VditorIRDOM('$$x+y$$\n'))).toBe('$$\nx+y\n$$\n')
    expect(lute.VditorIRDOM2Md(lute.Md2VditorIRDOM(ISSUE))).toBe('1. asdfasdf\n   > $$\n   > asdfasdf\n   > $$\n   >\n2. asdf\n')
    expect(lute.VditorIRDOM2Md(lute.Md2VditorIRDOM('- a\n  > quote\n- b\n'))).toBe('- a\n  > quote\n  >\n- b\n')
  })
})

describe('原文里的公式块（mathSources、oneLineSources）', () => {
  it('一行的、几行的，在列表、引用、列表里的引用里；代码块里的不算；\\r\\n 的一样', () => {
    const md = '$$a$$\n\n- item\n  $$ b + c $$  \n\n> $$\n> d\n> $$\n\n1. x\n    > $$e$$\n\n```\n$$not$$\n```\n\n$$\nf\ng$$\n'
    expect(mathSources(md).map(({ line, content }) => ({ line, content }))).toEqual([
      { line: '$$a$$', content: 'a' },
      { line: '$$ b + c $$  ', content: 'b + c' },
      { line: null, content: 'd' },
      { line: '$$e$$', content: 'e' },
      { line: null, content: 'f\ng' }
    ])
    expect(mathSources(md.replace(/\n/g, '\r\n')).map((s) => s.line)).toEqual(['$$a$$', '$$ b + c $$  ', null, '$$e$$', null])
  })

  it('和 Lute 画出来的公式块按先后、内容对上：HTML 块里多出来的跳过，内容对不上的不标', () => {
    const md = '<div>\n$$z$$\n</div>\n\n$$x$$\n\n$$\ny\n$$\n\n$$w$$\n'
    const contents = Array.from(newLute().Md2VditorIRDOM(md).matchAll(CODE), (m) => m[1])
    expect(contents).toEqual(['x', 'y', 'w'])
    expect(oneLineSources(md, contents)).toEqual(['$$x$$', null, '$$w$$'])
    expect(oneLineSources(md, ['x', 'other', 'w'])).toEqual(['$$x$$', null, '$$w$$'])
  })
})

describe('重画时搬标记（carryOneLine）', () => {
  it('改了公式（Lute 重画整个列表）：重画出来的公式块还标着；新写的公式块不标', () => {
    const { lute, ir } = open(ISSUE)
    expect(ir).toContain(`${ONE_LINE}="$$asdfasdf$$"`)
    const changed = edit(lute, ir, 'asdfasdf', formula('asdfasdf', 'Rasdfasdf'))
    expect(changed).toContain(`${ONE_LINE}="$$asdfasdf$$"`)
    expect(changed).toContain('>Rasdfasdf</code>')
    // 第二项后面打了一个新的公式块：一共两个了，按内容对上，新的不标
    const added = edit(lute, changed, 'asdf</li>', (b) => b.replace('asdf</li></ol>', 'asdf</li></ol><p data-block="0">$$new$$<wbr></p>'))
    expect(added.split(ONE_LINE).length - 1).toBe(1)
  })

  it('没有标记时原样返回重画的结果', () => {
    expect(carryOneLine('<p>a</p>', '<p>b</p>')).toBe('<p>b</p>')
  })
})

describe('保存（oneLineMath，和 markdownBlocks 一起）', () => {
  it('没改：原样不变', () => {
    const { ir, save } = open(ISSUE)
    expect(save(ir)).toBe(ISSUE)
  })

  it('改了公式、还是一行：写成一行，不多一行「>」（issue #39 的例子）', () => {
    const { lute, ir, save } = open(ISSUE)
    expect(save(edit(lute, ir, 'asdfasdf', formula('asdfasdf', 'Rasdfasdf')))).toBe('1. asdfasdf\n   > $$Rasdfasdf$$\n2. asdf\n')
  })

  it('改了同一个列表里别的字：公式照原文那一行（里面的空格也不变）', () => {
    const md = '1. asdfasdf\n    > $$ a + b $$\n2. asdf\n'
    const { lute, ir, save } = open(md)
    expect(save(edit(lute, ir, 'asdfasdf', (b) => b.replace('<li data-marker="2.">asdf', '<li data-marker="2.">asdfX<wbr>')))).toBe(
      '1. asdfasdf\n   > $$ a + b $$\n2. asdfX\n'
    )
  })

  it('公式里按了回车（几行了）：照 Lute 写成几行；原文就是几行的照旧', () => {
    const { lute, ir, save } = open(ISSUE)
    expect(save(edit(lute, ir, 'asdfasdf', formula('asdfasdf', 'asdf\nasdf')))).toBe('1. asdfasdf\n   > $$\n   > asdf\n   > asdf\n   > $$\n2. asdf\n')
    const multi = '- a\n  $$\n  x\n  $$\n- b\n'
    const m = open(multi)
    expect(m.save(edit(m.lute, m.ir, 'x</code>', (b) => b.replace('<li data-marker="-">b', '<li data-marker="-">bb<wbr>')))).toBe('- a\n  $$\n  x\n  $$\n- bb\n')
  })

  it('公式块后面新开的一行打了字（引用里的段落）：存成引用里的一行，公式还是一行', () => {
    const { lute, ir, save } = open(ISSUE)
    const typed = edit(lute, ir, 'asdfasdf', (b) => b.replace('</div></blockquote>', `</div><p data-block="0" ${GAP}="">​R<wbr></p></blockquote>`))
    expect(typed).not.toContain(GAP)
    expect(save(typed)).toBe('1. asdfasdf\n   > $$asdfasdf$$\n   >\n   > R\n2. asdf\n')
    const before = edit(lute, ir, 'asdfasdf', (b) => b.replace('<blockquote data-block="0">', `<blockquote data-block="0"><p data-block="0" ${GAP}="">​L<wbr></p>`))
    expect(save(before)).toBe('1. asdfasdf\n   > L\n   >\n   > $$asdfasdf$$\n2. asdf\n')
  })

  it('新开的空行没打字（引用里、最外层、列表项里）：不存，原样不变', () => {
    for (const [md, at] of [
      [ISSUE, '</div></blockquote>'],
      ['$$x$$\n', '</div>'],
      ['- a\n  $$x$$\n- b\n', '</div></li>']
    ]) {
      const { ir, save } = open(md)
      const gap = ir.replace(at, at.replace('</div>', `</div><p data-block="0" ${GAP}="">​<wbr></p>`))
      expect(gap).not.toBe(ir)
      expect(save(gap)).toBe(md)
    }
  })

  it('最外层的公式改了：一行的还是一行；别的块一个字节都不变', () => {
    const md = '# 题目\n\n| a |  b |\n|---|---|\n| 1 | 2 |\n\n$$ x+y $$\n\n$$\nz\n$$\n\n- [ ] 任务\n'
    const { lute, ir, save } = open(md)
    expect(save(edit(lute, ir, 'x+y', formula('x+y', 'x+z')))).toBe(md.replace('$$ x+y $$', () => '$$x+z$$'))
    expect(save(edit(lute, ir, '>z<', formula('z', 'zz')))).toBe(md.replace('$$\nz\n$$', () => '$$\nzz\n$$'))
  })

  it('\\r\\n 的文件：换回一行的也是 \\r\\n', () => {
    const md = '- a\r\n  $$x$$\r\n- b\r\n'
    const { lute, ir, save } = open(md)
    expect(save(edit(lute, ir, 'x</code>', (b) => b.replace('<li data-marker="-">b', '<li data-marker="-">bb<wbr>')))).toBe('- a\r\n  $$x$$\r\n- bb\r\n')
  })

  it('新写的公式块照旧是三行；内容一行里写不清的（有 $$、空的）照 Lute 的三行', () => {
    const { lute, ir, save } = open('aaa\n')
    expect(save(edit(lute, ir, 'aaa', (b) => b.replace('aaa', () => 'aaa</p><p data-block="0">$$x+y<wbr>')))).toBe('aaa\n\n$$\nx+y\n$$\n')
    const one = open('$$x$$\n')
    expect(one.save(edit(one.lute, one.ir, 'x</code>', formula('x', '')))).toBe('$$\n\n\n$$\n')
    expect(oneLineMath('$$\na$$b\n$$\n', `${NODE.slice(0, -1)} ${ONE_LINE}="$$x$$"><code data-type="math-block" class="language-math">a$$b</code></div>`)).toBe(
      '$$\na$$b\n$$\n'
    )
  })
})

describe('列表项里的引用后面多出来的「>」（dropStrayQuoteLines）', () => {
  const cases = [
    '- a\n  > quote\n- b\n',
    '- a\n  > quote\n',
    '1. a\n   > q\n   > $$\n   > x\n   > $$\n',
    '- a\n  > ```\n  > code\n  > ```\n- b\n',
    '> - a\n>   > q\n> - b\n',
    '- a\n  - b\n    > q\n- c\n',
    '- a\n  > q\n\n  more\n',
    '- a\n  > q\n  2. sub\n',
    '1. a\n   > q\n2. b\n'
  ]
  it('Lute 写出来的去掉了，Lute 读回来和原来一样', () => {
    const lute = newLute()
    for (const md of cases) {
      const html = lute.Md2VditorIRDOM(md)
      const out = lute.VditorIRDOM2Md(html)
      const fixed = dropStrayQuoteLines(out)
      expect(fixed).not.toMatch(/^[ \t>]*>[ \t]*\n(?![ \t]*>)/m)
      expect(lute.Md2VditorIRDOM(fixed)).toBe(lute.Md2VditorIRDOM(out))
    }
  })
  it('引用中间的空行、代码块里的「>」行、最外层的引用不动', () => {
    const keep = ['> a\n>\n> b\n', '- a\n  > ```\n  > >x\n  > >\n  >\n  > y\n  > ```\n', '> $$\n> x\n> $$\n>\n> more\n', '1. a\n   > q\n   >\n   > $$\n   > x\n   > $$\n']
    for (const md of keep) expect(dropStrayQuoteLines(md)).toBe(md)
  })
})

describe('新开的空行（dropEmptyGaps）', () => {
  it('没打字的去掉；打了字的、不是新开的空段落不动', () => {
    expect(dropEmptyGaps(`<p data-block="0">a</p><p data-block="0" ${GAP}="">​<wbr></p>`)).toBe('<p data-block="0">a</p>')
    expect(dropEmptyGaps(`<p data-block="0" ${GAP}="">​<br></p>`)).toBe('')
    const kept = `<p data-block="0" ${GAP}="">​R</p><p data-block="0">​</p>`
    expect(dropEmptyGaps(kept)).toBe(kept)
  })
})

describe('光标挪出公式块（markdownMathCaret.ts）', () => {
  const formulaBox = { left: 200, top: 112, right: 300, bottom: 136 }
  const box = { left: 100, top: 100, right: 400, bottom: 148 }
  it('点公式左边、上面是前面，右边、下面是后面，点在公式上是改公式；公式框外的上下按上下算', () => {
    expect(clickSide(150, 124, formulaBox, box)).toBe('before')
    expect(clickSide(350, 124, formulaBox, box)).toBe('after')
    expect(clickSide(250, 105, formulaBox, box)).toBe('before')
    expect(clickSide(250, 145, formulaBox, box)).toBe('after')
    expect(clickSide(250, 124, formulaBox, box)).toBeNull()
    expect(clickSide(150, 155, formulaBox, box)).toBe('after')
    expect(clickSide(350, 95, formulaBox, box)).toBe('before')
    expect(clickSide(150, 124, null, box)).toBeNull()
  })
  it('公式左右 SLOP 以内也算点在公式上（短公式好点）', () => {
    expect(clickSide(200 - SLOP, 124, formulaBox, box)).toBeNull()
    expect(clickSide(300 + SLOP, 124, formulaBox, box)).toBeNull()
    expect(clickSide(200 - SLOP - 1, 124, formulaBox, box)).toBe('before')
    expect(clickSide(300 + SLOP + 1, 124, formulaBox, box)).toBe('after')
  })
  it('第一行按 ↑、最开头按 ←；最后一行按 ↓、最后按 →（后面的空白不算）；中间的照旧', () => {
    const text = 'a+b\nc+d\n'
    expect(keySide('ArrowUp', text, 2)).toBe('before')
    expect(keySide('ArrowUp', text, 5)).toBeNull()
    expect(keySide('ArrowLeft', text, 0)).toBe('before')
    expect(keySide('ArrowLeft', text, 1)).toBeNull()
    expect(keySide('ArrowDown', text, 5)).toBe('after')
    expect(keySide('ArrowDown', text, 2)).toBeNull()
    expect(keySide('ArrowRight', text, 7)).toBe('after')
    expect(keySide('ArrowRight', text, 6)).toBeNull()
    expect(keySide('Enter', text, 7)).toBeNull()
  })
  it('新开的空行上：↑ ↓（没打字时 ← →）到挨着的公式里；没打字时回车什么都不做、退格到前面一行（前面是公式块、代码块时照旧交给 Vditor）', () => {
    expect(gapKey('ArrowUp', true, 'math', null)).toBe('prev')
    expect(gapKey('ArrowUp', false, 'math', null)).toBe('prev')
    expect(gapKey('ArrowUp', true, null, 'math')).toBeNull()
    expect(gapKey('ArrowUp', true, 'code', 'math')).toBeNull()
    expect(gapKey('ArrowDown', true, null, 'math')).toBe('next')
    expect(gapKey('ArrowDown', true, 'math', null)).toBeNull()
    expect(gapKey('Enter', true, null, 'math')).toBe('stay')
    expect(gapKey('Enter', true, 'math', null)).toBe('stay')
    expect(gapKey('Enter', false, null, 'math')).toBeNull()
    expect(gapKey('Backspace', true, null, 'math')).toBe('back')
    expect(gapKey('Backspace', false, null, 'math')).toBeNull()
    expect(gapKey('Backspace', true, 'math', 'math')).toBeNull()
    expect(gapKey('Backspace', true, 'code', 'math')).toBeNull()
    expect(gapKey('Backspace', true, 'math', null)).toBeNull()
    expect(gapKey('ArrowLeft', true, 'math', null)).toBe('prev')
    expect(gapKey('ArrowLeft', false, 'math', null)).toBeNull()
    expect(gapKey('ArrowLeft', true, null, 'math')).toBeNull()
    expect(gapKey('ArrowRight', true, null, 'math')).toBe('next')
    expect(gapKey('ArrowRight', false, null, 'math')).toBeNull()
    expect(gapKey('ArrowRight', true, 'math', null)).toBeNull()
    expect(gapKey('Tab', true, 'math', 'math')).toBeNull()
    expect(gapKey('Delete', true, null, 'math')).toBeNull()
  })
})
