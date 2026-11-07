// 公式解析（#25）：用应用里同一个 Lute（Vditor 自带）和编辑器、预览共用的公式设置，$ 后面紧跟数字也是行内公式（和 Obsidian 一样）
import { beforeAll, describe, expect, it } from 'vitest'
import { mathOptions } from '../../src/renderer/src/components/workspace/markdownMath'

interface LuteEngine {
  SetInlineMathAllowDigitAfterOpenMarker(allow: boolean): void
  SetVditorCodeBlockPreview(enable: boolean): void
  SetSanitize(enable: boolean): void
  Md2HTML(md: string): string
  Md2VditorIRDOM(md: string): string
  VditorIRDOM2Md(html: string): string
  SpinVditorIRDOM(html: string): string
}

// issue #25 里的原文：7 个行内公式，第 3 个（$0.107…$）以数字开头
const ISSUE =
  '在本题简化模型中，设最大垂直加速度不得超过 $k = 1385\\,\\text{km/h}^2$ （加速度单位为 $\\text{km/h}^2$，约合 $0.107\\text{ m/s}^2$）。如果一架客机的巡航高度为 $h = 11,000\\text{ m} = 11\\text{ km}$，水平巡航速度为 $v = 480\\text{ km/h}$，那么飞行员至少应该在距离机场多远处（即求最小水平距离 $l$，单位：$\\text{km}$）开始下降？'
const FORMULAS = ['k = 1385\\,\\text{km/h}^2', '\\text{km/h}^2', '0.107\\text{ m/s}^2', 'h = 11,000\\text{ m} = 11\\text{ km}', 'v = 480\\text{ km/h}', 'l', '\\text{km}']

// lute.min.js 不是模块：执行后挂到 globalThis.Lute 上（路径写成变量，不让类型检查去找它的声明）
const LUTE_PATH = '../../node_modules/vditor/dist/js/lute/lute.min.js'
// 应用里同一个 KaTeX（Vditor 自带）
const KATEX_PATH = '../../node_modules/vditor/dist/js/katex/katex.min.js'
let lute: LuteEngine
let katex: { renderToString(tex: string, opts: { output: string; macros: object; displayMode?: boolean; throwOnError?: boolean }): string }

beforeAll(async () => {
  await import(/* @vite-ignore */ LUTE_PATH)
  lute = (globalThis as unknown as { Lute: { New(): LuteEngine } }).Lute.New()
  lute.SetInlineMathAllowDigitAfterOpenMarker(mathOptions().inlineDigit)
  lute.SetVditorCodeBlockPreview(false)
  lute.SetSanitize(true)
  katex = ((await import(/* @vite-ignore */ KATEX_PATH)) as { default: typeof katex }).default
})

const unescape = (s: string): string => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")

describe('行内公式：$ 后面紧跟数字', () => {
  it('编辑器和预览共用的设置打开了 inlineDigit', () => {
    expect(mathOptions()).toMatchObject({ engine: 'KaTeX', inlineDigit: true })
  })

  it('每次给一份新的 macros：一个文档（如同学的）里的 \\gdef 不会改掉别的文档里的公式', () => {
    const render = (tex: string): string => katex.renderToString(tex, { output: 'html', macros: mathOptions().macros })
    render('\\gdef\\text#1{HACKED}')
    expect(render('v = 480\\text{ km/h}')).not.toContain('HACKED')
    expect(render('v = 480\\text{ km/h}')).toContain('km/h')
  })

  it('预览（Md2HTML）：issue 里的 7 个公式都认出来，公式外面没有落单的 $', () => {
    const html = lute.Md2HTML(ISSUE)
    const math = [...html.matchAll(/<span class="language-math">(.*?)<\/span>/g)].map((m) => unescape(m[1]))
    expect(math).toEqual(FORMULAS)
    expect(html.replace(/<span class="language-math">.*?<\/span>/g, '')).not.toContain('$')
  })

  it('编辑器（即时渲染）：7 个行内公式节点，转回 Markdown 和原文一模一样（打开文件不会被改写）', () => {
    const ir = lute.Md2VditorIRDOM(ISSUE)
    expect(ir.match(/data-type="math-inline"/g)).toHaveLength(7)
    expect(lute.VditorIRDOM2Md(ir).replace(/\n$/, '')).toBe(ISSUE)
    expect(lute.VditorIRDOM2Md(lute.SpinVditorIRDOM(ir)).replace(/\n$/, '')).toBe(ISSUE)
  })

  it('一个钱数、写成 \\$ 的、代码里的 $ 仍是普通文字', () => {
    for (const text of ['一共花了 $5。', '一共花了 \\$5 和 \\$10。', '变量 `$5` 不是公式'])
      expect(lute.Md2HTML(text), text).not.toContain('language-math')
  })
})

// #37：Obsidian、Typora（MathJax）里常见、KaTeX 本来不认的写法，用应用里同一个 KaTeX 渲染（throwOnError: true，出错就抛）
describe('MathJax 的写法（兼容宏）', () => {
  const render = (tex: string, displayMode: boolean, macros: object = mathOptions().macros): string =>
    katex.renderToString(tex, { displayMode, output: 'html', macros, throwOnError: true })
  /** 渲染出来的字（去掉 MathML 副本和标签） */
  const text = (html: string): string =>
    html
      .replace(/<span class="katex-mathml">[\s\S]*?<\/math><\/span>/g, '')
      .replace(/<[^>]+>/g, '')
      .replace(/&ZeroWidthSpace;|\u200b/g, '')

  it('没有兼容宏时这些写法都报错（KaTeX 不认）', () => {
    for (const [tex, display] of [
      ['\\mbox{km} x', false],
      ['\\displaylines{a=b\\\\c=d}', true],
      ['\\require{cancel}\\cancel{x}', false],
      ['E=mc^2\\label{e}\\tag{1}', true],
      ['\\DeclareMathOperator{\\sgn}{sgn}\\sgn x', true]
    ] as const)
      expect(() => render(tex, display, {}), tex).toThrow(/Undefined control sequence/)
  })

  it('\\mbox{…}：和 \\text{…} 一样', () => {
    expect(text(render('\\mbox{km} x', false))).toBe(text(render('\\text{km} x', false)))
    expect(text(render('v = 3\\mbox{ m/s}', false))).toContain('m/s')
  })

  it('\\displaylines{…}：几行居中排（和 gathered 一样）', () => {
    const html = render('\\displaylines{a=b\\\\c=d}', true)
    expect(html).toBe(render('\\begin{gathered}a=b\\\\c=d\\end{gathered}', true))
    expect(text(html)).toContain('a=b')
    expect(text(html)).toContain('c=d')
  })

  it('\\require{…}：忽略，后面的公式照常（cancel 是 KaTeX 自带的）', () => {
    expect(render('\\require{cancel}\\cancel{x}', false)).toBe(render('\\cancel{x}', false))
    expect(render('\\require{physics} y', false)).toBe(render('y', false))
  })

  it('\\label{…}：不显示；\\tag 照常编号，align 里也能写', () => {
    const html = render('E=mc^2\\label{e}\\tag{1}', true)
    expect(html).toBe(render('E=mc^2\\tag{1}', true))
    expect(text(html)).not.toContain('e}')
    expect(text(render('\\begin{align}a&=b\\label{x}\\\\c&=d\\end{align}', true))).not.toContain('x')
  })

  it('\\DeclareMathOperator{\\sgn}{sgn}：正体的算符；带 * 的上下标在正上下方；这个文档里后面的公式也能用', () => {
    const macros = mathOptions().macros
    expect(render('\\DeclareMathOperator{\\sgn}{sgn}\\sgn x', true, macros)).toBe(render('\\operatorname{sgn} x', true))
    expect(render('\\sgn y', false, macros)).toBe(render('\\operatorname{sgn} y', false))
    expect(render('\\DeclareMathOperator*{\\argmax}{arg\\,max}\\argmax_x f', true, macros)).toBe(render('\\operatorname*{arg\\,max}_x f', true))
  })

  it('每个文档一份：一个文档里 \\DeclareMathOperator 定义的命令，别的文档里没有；兼容宏本身没被改', () => {
    const one = mathOptions().macros
    const other = mathOptions().macros
    expect(one).not.toBe(other)
    render('\\DeclareMathOperator{\\foo}{foo}\\foo', true, one)
    expect(Object.keys(one)).toContain('\\foo')
    expect(() => render('\\foo', true, other)).toThrow(/Undefined control sequence: \\foo/)
    expect(Object.keys(mathOptions().macros)).toEqual(['\\mbox', '\\displaylines', '\\require', '\\label', '\\DeclareMathOperator'])
  })
})
