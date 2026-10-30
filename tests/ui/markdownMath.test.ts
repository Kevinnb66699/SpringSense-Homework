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
let katex: { renderToString(tex: string, opts: { output: string; macros: object }): string }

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
    expect(mathOptions()).toEqual({ engine: 'KaTeX', inlineDigit: true, macros: {} })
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
