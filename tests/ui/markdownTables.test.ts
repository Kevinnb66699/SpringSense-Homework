// 表格格子里的「|」（markdownTables.ts）：用应用里同一个 Lute（Vditor 自带）。格子里打的「|」重画、转回 Markdown 时写成「\|」，这一格不断开、后面的格子不挪；
// 原来就转义了的不再转义；格子外面、公式预览里的不动；Lute 把行内代码里的 `x\|y` 画成 x|y，改了别的格子再保存也写回 \|。
// 在文件最后加一张表格：前面只空一行（Lute 在表格前面写两个空行，markdownBlocks.ts 用它的空行时只留一个）
import { beforeAll, describe, expect, it } from 'vitest'
import { keepSourceBlocks, topBlocks } from '../../src/renderer/src/components/workspace/markdownBlocks'
import { keepHardBreaks } from '../../src/renderer/src/components/workspace/markdownBreaks'
import { mathOptions } from '../../src/renderer/src/components/workspace/markdownMath'
import { escapeCellPipes, keepCellPipes } from '../../src/renderer/src/components/workspace/markdownTables'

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

describe('在文件最后加一张表格（markdownBlocks.ts）', () => {
  it('Lute 在表格前面写两个空行；保存时前面只空一行', () => {
    const md = 'start\n'
    const lute = editorLute(md)
    const ir = lute.Md2VditorIRDOM(md)
    const table = lute.Md2VditorIRDOM('| a | b |\n| - | - |\n| x |   |\n')
    expect(lute.VditorIRDOM2Md(ir + table)).toBe('start\n\n\n| a | b |\n| - | - |\n| x |   |\n')
    const save = keepSourceBlocks(lute, md, ir)
    expect(save(ir + table)).toBe('start\n\n| a | b |\n| - | - |\n| x |   |\n')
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
