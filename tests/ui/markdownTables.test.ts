// 表格格子里的「|」（markdownTables.ts）：用应用里同一个 Lute（Vditor 自带）。格子里打的「|」重画、转回 Markdown 时写成「\|」，这一格不断开、后面的格子不挪；
// 原来就转义了的不再转义；格子外面、公式预览里的不动；Lute 把行内代码里的 `x\|y` 画成 x|y，改了别的格子再保存也写回 \|；
// 打的「|」删掉、换掉后只剩下的「\」一起去掉。Lute 读成块的一行字（粘贴到格子里时要当成纯文字）。
// 加一张表格：前面只空一行（Lute 在表格前面写两个空行，转出来时去掉一个；空文件、引用里也一样），代码块、公式块里的不动
import { beforeAll, describe, expect, it } from 'vitest'
import { keepSourceBlocks, topBlocks } from '../../src/renderer/src/components/workspace/markdownBlocks'
import { keepHardBreaks } from '../../src/renderer/src/components/workspace/markdownBreaks'
import { mathOptions } from '../../src/renderer/src/components/workspace/markdownMath'
import { dropLostEscapes, escapeCellPipes, keepCellPipes, oneGapBeforeTables, pastesInline } from '../../src/renderer/src/components/workspace/markdownTables'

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

/** 和编辑器一样换上保留硬换行、格子里的「|」的函数 */
function editorLute(md: string): LuteEngine {
  const lute = newLute()
  keepHardBreaks(lute, md)
  keepCellPipes(lute)
  return lute
}

const TABLE3 = '| a | b | c |\n| - | - | - |\n| x | y | z |\n'
/** 编辑区里格子 x 换成 html（光标 <wbr> 在里面） */
const typed = (lute: LuteEngine, html: string): string => lute.Md2VditorIRDOM(TABLE3).replace('<td>x</td>', `<td>${html}</td>`)
/** 一行的格子 */
const cells = (html: string, row: number): string[] =>
  [...(html.split('<tr>')[row + 1] ?? '').matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''))

describe('Lute 本身（为什么要 markdownTables）', () => {
  it('格子里打的「|」重画时把这一格断开，后面的格子往右挪，最后一格没了', () => {
    const lute = newLute()
    const html = lute.SpinVditorIRDOM(typed(lute, 'xp|q<wbr>'))
    expect(cells(html, 1)).toEqual(['xp', 'q', 'y'])
  })
  it('行内代码里转义了的 `x\\|y` 画成 x|y，转回 Markdown 时写成 `x|y`（GitHub 上这一格断开）', () => {
    const lute = newLute()
    const ir = lute.Md2VditorIRDOM('| a | b |\n| - | - |\n| `x\\|y` | z |\n')
    expect(ir).toContain('<code data-newline="1">x|y</code>')
    expect(lute.VditorIRDOM2Md(ir)).toContain('`x|y`')
  })
})

describe('escapeCellPipes', () => {
  it('格子里没转义的「|」加上「\\」；格子外面的不动', () => {
    expect(escapeCellPipes('<p data-block="0">a|b</p><table><tbody><tr><td>x|y<wbr></td><th>|</th></tr></tbody></table>')).toBe(
      '<p data-block="0">a|b</p><table><tbody><tr><td>x\\|y<wbr></td><th>\\|</th></tr></tbody></table>'
    )
  })
  it('已经转义的（Lute 画成 \\ 和 | 两个标签里的字）不再转义；「\\\\|」的「|」没转义', () => {
    const escaped = '<td>a<span data-type="backslash" class="vditor-ir__node"><span class="vditor-ir__marker vditor-ir__marker--bi">\\</span>|</span>b</td>'
    expect(escapeCellPipes(escaped)).toBe(escaped)
    expect(escapeCellPipes('<td>a\\\\|b</td>')).toBe('<td>a\\\\\\|b</td>')
    expect(escapeCellPipes('<td>a\\</td><td>|b</td>')).toBe('<td>a\\</td><td>\\|b</td>')
  })
  it('公式的原文里的转义，预览里的字不动', () => {
    const math =
      '<td><span data-type="inline-node" class="vditor-ir__node"><span class="vditor-ir__marker">$</span><code data-type="math-inline" class="vditor-ir__marker vditor-ir__marker--pre">a|b</code><span class="vditor-ir__preview" data-render="2"><span class="language-math" data-math="a>|b">a|b</span></span><span class="vditor-ir__marker">$</span></span></td>'
    expect(escapeCellPipes(math)).toBe(math.replace('--pre">a|b', '--pre">a\\|b'))
  })
})

describe('keepCellPipes：格子里打的「|」', () => {
  it('重画后这一行还是三格，「|」画成转义的；转回 Markdown 存成 \\|，后面的格子不挪', () => {
    const lute = editorLute(TABLE3)
    const html = lute.SpinVditorIRDOM(typed(lute, 'xp|q<wbr>'))
    expect(cells(html, 1)).toEqual(['xp\\|q', 'y', 'z'])
    expect(html).toContain('data-type="backslash"')
    expect(lute.VditorIRDOM2Md(html.replace('<wbr>', ''))).toBe('| a     | b | c |\n| ----- | - | - |\n| xp\\|q | y | z |\n')
    // 再重画一次不会变成 \\|
    expect(lute.SpinVditorIRDOM(html)).toBe(html)
  })
  // 对齐的宽度 Lute 按显示的 x|y 算，差一格不要紧
  it('行内代码里的 `x\\|y`：改了别的格子，重画、保存都还是 `x\\|y`，这一行还是两格', () => {
    const md = '| a | b |\n| - | - |\n| `x\\|y` | z |\n'
    const lute = editorLute(md)
    const html = lute.SpinVditorIRDOM(lute.Md2VditorIRDOM(md).replace('<td>z</td>', '<td>zw<wbr></td>'))
    expect(cells(html, 1)).toEqual(['`x|y`', 'zw'])
    expect(lute.VditorIRDOM2Md(html.replace('<wbr>', ''))).toBe('| a      | b  |\n| ------ | -- |\n| `x\\|y` | zw |\n')
  })
  it('打开时就转义的「\\|」（字里的、行内代码里的）转回 Markdown 还是「\\|」，不会多一个「\\」', () => {
    const md = '| a | b |\n| - | - |\n| p\\|q | `x\\|y` |\n'
    const lute = editorLute(md)
    expect(lute.VditorIRDOM2Md(lute.Md2VditorIRDOM(md))).toBe('| a    | b      |\n| ---- | ------ |\n| p\\|q | `x\\|y` |\n')
  })
})

/** Lute 画的转义（光标挨着时）：开始标签和「\\」，后面接 </span>、转义的字、</span> */
const BS = '<span data-type="backslash" class="vditor-ir__node vditor-ir__node--expand"><span class="vditor-ir__marker vditor-ir__marker--bi">\\'

describe('dropLostEscapes：格子里转义的字删掉、换掉后剩下的「\\」', () => {
  it('只剩下「\\」（光标在哪都行）、后面换成了不能转义的字：「\\」去掉，光标、字留着', () => {
    expect(dropLostEscapes(`<td>x${BS}</span><wbr></span></td>`)).toBe('<td>x<wbr></td>')
    expect(dropLostEscapes(`<td>x${BS}<wbr></span>y</span></td>`)).toBe('<td>x<wbr>y</td>')
    expect(dropLostEscapes(`<td>x${BS}</span></span><wbr></td>`)).toBe('<td>x<wbr></td>')
    expect(dropLostEscapes(`<th>x${BS}</span>q<wbr></span></th>`)).toBe('<th>xq<wbr></th>')
    expect(dropLostEscapes(`<td>x${BS}</span>&nbsp;<wbr></span></td>`)).toBe('<td>x&nbsp;<wbr></td>')
  })
  it('还转义着字的（|、*、&、\\……）、格子外面的不动', () => {
    for (const ch of ['|<wbr>', '<wbr>|', '*', '&amp;', '&lt;', '\\', '"']) {
      const html = `<td>x${BS}</span>${ch}</span></td>`
      expect(dropLostEscapes(html)).toBe(html)
    }
    const p = `<p data-block="0">x${BS}</span><wbr></span></p>`
    expect(dropLostEscapes(p)).toBe(p)
  })
  it('格子里打「|」、按 Backspace 后接着打字：重画、保存都没有「\\」', () => {
    const lute = editorLute(TABLE3)
    const typed1 = lute.SpinVditorIRDOM(typed(lute, 'x|<wbr>'))
    // Lute 把光标放在 \| 后面：删掉「|」
    const deleted = typed1.replace(/(--bi">\\<\/span>)\|(<\/span><wbr>)/, '$1$2')
    expect(deleted).not.toBe(typed1)
    const html = lute.SpinVditorIRDOM(deleted)
    expect(cells(html, 1)).toEqual(['x', 'y', 'z'])
    expect(lute.VditorIRDOM2Md(html.replace('<wbr>', 'q'))).toBe('| a  | b | c |\n| -- | - | - |\n| xq | y | z |\n')
  })
  it('删掉的「|」后面还有「|」：去掉「\\」后照样转义，这一格不断开', () => {
    const lute = editorLute(TABLE3)
    const html = lute.SpinVditorIRDOM(typed(lute, `x${BS}</span><wbr></span>|q`))
    expect(cells(html, 1)).toEqual(['x\\|q', 'y', 'z'])
  })
})

describe('pastesInline：Vditor 粘贴的一行字会不会插在光标处', () => {
  it('Lute 读成一个段落的才是', () => {
    const lute = newLute()
    for (const t of ['hello', '**b**', '| a | b |', '#hashtag', '1.5 apples', 'https://example.com']) expect(pastesInline(lute, t)).toBe(true)
    const blocks = ['1. step', '2026. year', '- item', '* a', '- [ ] todo', '# T', '#', '> q', '---', '***', '$$x^2$$', '```js', '    code', '<div>x</div>']
    for (const t of [...blocks, '[a]: http://x']) expect(pastesInline(lute, t)).toBe(false)
  })
})

describe('oneGapBeforeTables：表格前面 Lute 多写的空行', () => {
  const T = '| a | b |\n| - | - |\n| x | y |\n'
  it('Lute 在段落、标题、代码块、公式块、HTML、另一张表格后面的表格前面都写两个空行，引用里是两行「>」；转出来时去掉一行', () => {
    const lute = newLute()
    for (const before of ['start', '# h', '```\nc\n```', '$$\nx\n$$', '<div>x</div>', T.trimEnd()]) {
      const md = `${before}\n\n${T}`
      const raw = lute.VditorIRDOM2Md(lute.Md2VditorIRDOM(md))
      expect(raw).toBe(`${before}\n\n\n${T}`)
      expect(oneGapBeforeTables(raw)).toBe(md)
      expect(editorLute(md).VditorIRDOM2Md(lute.Md2VditorIRDOM(md))).toBe(md)
    }
    const quote = '> q\n>\n> | a | b |\n> | - | - |\n> | x | y |\n'
    expect(lute.VditorIRDOM2Md(lute.Md2VditorIRDOM(quote))).toBe('> q\n>\n>\n> | a | b |\n> | - | - |\n> | x | y |\n')
    expect(editorLute(quote).VditorIRDOM2Md(lute.Md2VditorIRDOM(quote))).toBe(quote)
    expect(oneGapBeforeTables('>> q\n>>\n>>\n>> | a |\n>> | :-: |\n')).toBe('>> q\n>>\n>> | a |\n>> | :-: |\n')
  })
  it('代码块、公式块里的，不是表格的（没有分隔行）、只空一行的不动', () => {
    for (const md of [
      '```\na\n\n\n| x |\n| - |\n```\n',
      '> ~~~\n> a\n>\n>\n> | x |\n> | - |\n> ~~~\n',
      '$$\nx\n\n\n| a |\n| - |\n$$\n',
      'a\n\n\n| x |\nb\n',
      `a\n\n${T}`
    ])
      expect(oneGapBeforeTables(md)).toBe(md)
  })
})

describe('在文件最后加一张表格（markdownBlocks.ts 用的转换）', () => {
  it('打开时不是空的文件：保存时表格前面只空一行', () => {
    const md = 'start\n'
    const lute = editorLute(md)
    const ir = lute.Md2VditorIRDOM(md)
    const table = lute.Md2VditorIRDOM('| a | b |\n| - | - |\n| x |   |\n')
    expect(newLute().VditorIRDOM2Md(ir + table)).toBe('start\n\n\n| a | b |\n| - | - |\n| x |   |\n')
    const save = keepSourceBlocks(lute, md, ir)
    expect(save(ir + table)).toBe('start\n\n| a | b |\n| - | - |\n| x |   |\n')
  })
  it('空文件（新建的）：整篇用 Lute 转出的，表格前面也只空一行', () => {
    const lute = editorLute('')
    const ir = lute.Md2VditorIRDOM('')
    const save = keepSourceBlocks(lute, '', ir)
    const html = lute.Md2VditorIRDOM('start\n') + lute.Md2VditorIRDOM('| a | b |\n| - | - |\n| x |   |\n')
    expect(save(html)).toBe('start\n\n| a | b |\n| - | - |\n| x |   |\n')
  })
  it('在中间加、在表格后面加段落：空行照旧', () => {
    const md = 'one\n\ntwo\n'
    const lute = editorLute(md)
    const ir = lute.Md2VditorIRDOM(md)
    const [one, two] = topBlocks(ir)
    const table = lute.Md2VditorIRDOM('| c | d |\n| - | - |\n| v |   |\n')
    const save = keepSourceBlocks(lute, md, ir)
    expect(save(one + table + two)).toBe('one\n\n| c | d |\n| - | - |\n| v |   |\n\ntwo\n')
    expect(save(ir + table + '<p data-block="0">three</p>')).toBe('one\n\ntwo\n\n| c | d |\n| - | - |\n| v |   |\n\nthree\n')
  })
})
