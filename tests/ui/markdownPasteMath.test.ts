// 粘贴 AI 回答里的公式（markdownPasteMath.ts 的纯文字部分）：\( \)、\[ \] 换成 $ $$，代码里的不动，列表、引用里照缩进，表格里写成行内的、| 写成 \vert；
// ChatGPT 网页放的纯文字转义过一遍（\\( F\_{x} \\)），和 HTML 里的公式原文对得上时用原文。换出来的 Lute（Vditor 自带的那份）都认成公式。
// 原样的 \( \) 旁边的 $ 转义；源码模式里接着光标前后的字时公式块另起几行；粘贴到公式里只放原文。
// HTML 那一半（mathElements、htmlMathSources 要 DOM）在 e2e/markdown-paste.spec.ts、markdown-source.spec.ts 里测
import { beforeAll, describe, expect, it } from 'vitest'
import { mathOptions } from '../../src/renderer/src/components/workspace/markdownMath'
import { cellTex, inInlineMath, mathConvert, mathText, type MathSource } from '../../src/renderer/src/components/workspace/markdownPasteMath'

interface LuteEngine {
  SetInlineMathAllowDigitAfterOpenMarker(allow: boolean): void
  Md2VditorIRDOM(md: string): string
}

const LUTE_PATH = '../../node_modules/vditor/dist/js/lute/lute.min.js'
let lute: LuteEngine

beforeAll(async () => {
  await import(/* @vite-ignore */ LUTE_PATH)
  lute = (globalThis as unknown as { Lute: { New(): LuteEngine } }).Lute.New()
  lute.SetInlineMathAllowDigitAfterOpenMarker(mathOptions().inlineDigit)
})

/** Lute 读出来的行内公式、公式块各几个 */
function mathIn(md: string): { inline: number; block: number } {
  const html = lute.Md2VditorIRDOM(md)
  return { inline: (html.match(/<code[^>]*data-type="math-inline"/g) ?? []).length, block: (html.match(/<code[^>]*data-type="math-block"/g) ?? []).length }
}

describe('mathText：原样的 \\( \\)、\\[ \\]', () => {
  it('行内公式换成 $…$，两头的空白去掉', () => {
    expect(mathText('其中 \\(d\\vec r=\\vec v\\,dt\\) 是位移，\\( x \\) 是坐标')).toBe('其中 $d\\vec r=\\vec v\\,dt$ 是位移，$x$ 是坐标')
  })

  it('公式块换成单独几行的 $$ / 公式 / $$，公式自己的换行、\\\\ 换行、\\\\[4pt] 照留', () => {
    const md = '根据：\n\\[\n\\begin{pmatrix}\na\\\\[4pt]\nb\n\\end{pmatrix}\n\\]\n其中'
    const out = mathText(md)
    expect(out).toBe('根据：\n$$\n\\begin{pmatrix}\na\\\\[4pt]\nb\n\\end{pmatrix}\n$$\n其中')
    expect(mathIn(out!)).toEqual({ inline: 0, block: 1 })
  })

  it('一行里的公式块：单独占几行', () => {
    expect(mathText('\\[ \\boxed{W=K_B-K_A} \\]')).toBe('$$\n\\boxed{W=K_B-K_A}\n$$')
    expect(mathText('由 \\[x^2\\] 得到')).toBe('由\n$$\nx^2\n$$\n得到')
  })

  it('列表项里的公式块照这一项的缩进；引用里的每行带「>」', () => {
    const list = '- 功：\n  \\[\n  W=\\int\\vec F\\cdot d\\vec r\n  \\]\n- 冲量：\\(\\vec J\\)'
    const out = mathText(list)
    expect(out).toBe('- 功：\n  $$\n  W=\\int\\vec F\\cdot d\\vec r\n  $$\n- 冲量：$\\vec J$')
    expect(mathIn(out!)).toEqual({ inline: 1, block: 1 })
    expect(mathText('1. 由 \\[x\\] 得')).toBe('1. 由\n   $$\n   x\n   $$\n   得')
    const quote = '> 公式：\n> \\[\n> a\\\\\n>   b\n> \\]'
    expect(mathText(quote)).toBe('> 公式：\n> $$\n> a\\\\\n>   b\n> $$')
  })

  it('代码块、行内代码里的不动', () => {
    const md = '```latex\n\\(x\\) \\[y\\]\n```\n用 `\\(x\\)` 写行内公式：\\(y\\)\n\n~~~\n\\(z\\)\n~~~'
    expect(mathText(md)).toBe('```latex\n\\(x\\) \\[y\\]\n```\n用 `\\(x\\)` 写行内公式：$y$\n\n~~~\n\\(z\\)\n~~~')
    // 没有结尾的代码块：到最后都是代码
    expect(mathText('```\n\\(x\\)')).toBeNull()
  })

  it('不算公式的：双数个 \\（\\\\( 是转义的 \\）、只有开头、跨过空行、里面是空的', () => {
    expect(mathText('路径 C:\\\\(x\\\\)')).toBeNull()
    expect(mathText('只有开头 \\(x 没有结尾')).toBeNull()
    expect(mathText('\\(x\n\ny\\)')).toBeNull()
    expect(mathText('\\(\\) 和 \\[ \\]')).toBeNull()
    expect(mathText('没有公式')).toBeNull()
  })

  it('\\\\ 后面紧跟的 \\]：\\\\ 是公式里的换行，\\] 是结尾', () => {
    expect(mathText('\\[a\\\\\\]')).toBe('$$\na\\\\\n$$')
  })

  it('mathConvert：还给出换了几个公式（粘贴前弹窗问的时候说）；空的、代码里的不算', () => {
    expect(mathConvert('\\(a\\) 和 \\[b\\] 和 \\(\\) 和 `\\(c\\)`')).toEqual({ text: '$a$ 和\n$$\nb\n$$\n和 \\(\\) 和 `\\(c\\)`', count: 2 })
    expect(mathConvert('没有公式')).toBeNull()
  })

  it('Windows 的换行换成 \\n', () => {
    expect(mathText('a\r\n\\(x\\)\r\n')).toBe('a\n$x$\n')
  })
})

describe('mathText：表格', () => {
  it('表格里的公式写成行内的，| 写成 \\vert（原文里转义的 \\| 也是 |）', () => {
    const md = '| 符号 | 含义 |\n| --- | --- |\n| \\(K=\\frac12m\\|\\vec v\\|^2\\) | 动能 |\n| \\[\\vec F\\] | 力 |\n\n\\(|x|\\)'
    const out = mathText(md)
    expect(out).toBe('| 符号 | 含义 |\n| --- | --- |\n| $K=\\frac12m\\vert\\vec v\\vert^2$ | 动能 |\n| $\\vec F$ | 力 |\n\n$|x|$')
    expect(mathIn(out!)).toEqual({ inline: 3, block: 0 })
    expect(lute.Md2VditorIRDOM(out!)).toContain('<td>动能</td>')
  })

  it('cell：粘贴到格子里，公式块也写成行内的', () => {
    expect(mathText('\\[\na|b\n\\] 和 \\(c\\)', { cell: true })).toBe('$a\\vert b$ 和 $c$')
  })

  it('cell、没有 HTML 里的原文：粘贴的不是表格的一行，\\| 是公式里的 ‖，写成 \\Vert', () => {
    expect(mathText('范数 \\(\\|v\\|\\) 和 \\(\\left\\| x \\right\\|_2\\)', { cell: true })).toBe('范数 $\\Vert v\\Vert$ 和 $\\left\\Vert x \\right\\Vert_2$')
  })

  it('cellTex：公式原文里的 | 写成 \\vert、\\| 写成 \\Vert；后面紧跟字母时隔一个空格', () => {
    expect(cellTex('|x| + \\|y\\|', true)).toBe('\\vert x\\vert + \\Vert y\\Vert')
    expect(cellTex(' a\n|b ', false)).toBe('a \\vert b')
  })
})

describe('mathText：原样的 \\( \\) 旁边的 $', () => {
  it('别处的 $ 是普通的字：转义成 \\$，不和换进来的 $ 配对；代码里的、已经转义的不动', () => {
    const out = mathText('If a ticket costs $5 and \\(n\\) tickets are sold, revenue is \\(R=5n\\). `$x` 和 \\$3')
    expect(out).toBe('If a ticket costs \\$5 and $n$ tickets are sold, revenue is $R=5n$. `$x` 和 \\$3')
    expect(mathIn(out!)).toEqual({ inline: 2, block: 0 })
  })

  it('原文里本来就有的 $x$、$$ 公式块配得上对：不动；一段里落单的才转义', () => {
    const mixed = '由动能定理\n\n$$\nW=\\Delta E_k\n$$\n\n设 $x$ 为未知数，其中 \\(W\\) 是功。'
    const out = mathText(mixed)
    expect(out).toBe('由动能定理\n\n$$\nW=\\Delta E_k\n$$\n\n设 $x$ 为未知数，其中 $W$ 是功。')
    expect(mathIn(out!)).toEqual({ inline: 2, block: 1 })
    // 钱数在别的段里，和这一段的公式配不上
    expect(mathText('票价 $5\n\n收入 \\(R=5n\\)，成本 $ 30')).toBe('票价 \\$5\n\n收入 $R=5n$，成本 \\$ 30')
  })

  it('对上了 HTML 里的原文（ChatGPT 的纯文字自己已经转义过 $）、粘贴到公式里：不转义', () => {
    expect(mathText('\\\\(a\\\\) 和 \\$5', { sources: [{ tex: 'a', display: false }] })).toBe('$a$ 和 \\$5')
    expect(mathText('$ \\(a\\)', { math: 'inline' })).toBe('$ a')
  })
})

describe('mathText：源码模式里光标前后的字（before、after）', () => {
  const doc = (before: string, pasted: string, after: string): string => `${before}${pasted}${after}\n\n其中 m 是质量。\n\n$$\nE=mc^2\n$$\n`

  it('光标前面有字：公式块从新的一行开始，后面的公式、段落不受影响', () => {
    const out = mathText('\\[ F=ma \\]', { before: '由牛顿第二定律 ' })
    expect(out).toBe('\n$$\nF=ma\n$$')
    expect(mathIn(doc('由牛顿第二定律 ', out!, ''))).toEqual({ inline: 0, block: 2 })
  })

  it('光标前面只有列表、引用的标记：公式块接在后面，照这一项的缩进；列表项里有字时另起一行', () => {
    expect(mathText('\\[ F=ma \\]', { before: '- ' })).toBe('$$\n  F=ma\n  $$')
    expect(mathText('\\[ F=ma \\]', { before: '> ' })).toBe('$$\n> F=ma\n> $$')
    const out = mathText('\\\\[ x^2 \\\\]', { sources: [{ tex: 'x^2', display: true }], before: '1. 答：' })
    expect(out).toBe('\n   $$\n   x^2\n   $$')
    expect(mathIn(`1. 答：${out}\n2. 第二题\n\n$$\ny\n$$\n`)).toEqual({ inline: 0, block: 2 })
  })

  it('光标后面还有字：挪到公式块下面一行', () => {
    const out = mathText('\\[ F=ma \\]', { after: '得到加速度。' })
    expect(out).toBe('$$\nF=ma\n$$\n')
    expect(mathIn(doc('', out!, '得到加速度。'))).toEqual({ inline: 0, block: 2 })
    // 后面只有空白：不用另起一行
    expect(mathText('\\[ F=ma \\]', { after: '  ' })).toBe('$$\nF=ma\n$$')
  })
})

describe('mathText：粘贴到公式里（math）', () => {
  it('只放公式原文，不加 $', () => {
    expect(mathText('\\\\[ x^2 \\\\]', { sources: [{ tex: 'x^2', display: true }], math: 'block' })).toBe('x^2')
    expect(mathText('\\[\n\\begin{cases}\na\\\\\nb\n\\end{cases}\n\\]', { math: 'block' })).toBe('\\begin{cases}\na\\\\\nb\n\\end{cases}')
    expect(mathText('\\( a +\n b \\)', { math: 'inline' })).toBe('a + b')
  })

  it('公式块在列表项、引用里：接着的几行照光标这一行的缩进、「>」', () => {
    const tex = '\\begin{cases}\na\\\\\nb\n\\end{cases}'
    const list = mathText('\\\\[ x \\\\]', { sources: [{ tex, display: true }], math: 'block', before: '   ' })
    expect(list).toBe('\\begin{cases}\n   a\\\\\n   b\n   \\end{cases}')
    const doc = `1. 答：\n   $$\n   ${list}\n   $$\n2. 下一题\n\n后文 $z$\n`
    expect(mathIn(doc)).toEqual({ inline: 1, block: 1 })
    expect(mathText('\\[\na\\\\\nb\n\\]', { math: 'block', before: '> ' })).toBe('a\\\\\n> b')
  })

  it('inInlineMath：光标前面有单数个没转义的 $、后面还有一个（行内代码里的、$$ 不算）', () => {
    expect(inInlineMath('力 $F', '$ 的大小')).toBe(true)
    expect(inInlineMath('力 $F$ 和 ', '')).toBe(false)
    expect(inInlineMath('价格 \\$5 ', '$')).toBe(false)
    expect(inInlineMath('写成 `$` 和 ', '$')).toBe(false)
    // 前面只有一个钱数、后面没有 $：不在公式里
    expect(inInlineMath('门票 $5，', '')).toBe(false)
    expect(inInlineMath('$$x$$ 和 ', '$')).toBe(false)
  })
})

describe('mathText：ChatGPT 网页复制的纯文字（又转义过一遍）', () => {
  // 剪贴板里纯文字的样子：分隔符是 \\( \\)、\\[ \\]，公式里的 _ 写成 \_、\, 写成 \\,、公式块里的换行没了
  const PLAIN =
    '## **1. 矢量公式**\n\n\\\\[ \\boxed{\\sum \\vec F=m\\vec a} \\\\]\n\n其中：\n\n- \\\\(\\sum\\vec F\\\\)：合外力。\n\n' +
    '\\\\(a=\\frac{F\\_{\\mathrm{net}}}{m}=\\frac{\\text{8}\\\\,\\mathrm{N}}{\\text{2}\\\\,\\mathrm{kg}}\\\\)\n\n' +
    '\\\\[ \\boxed{ \\begin{cases} \\sum F_x=ma_x\\\\\\ \\sum F_y=ma_y \\end{cases} } \\\\]\n\n```\n\\(code\\)\n```\n'
  // 同一次复制的 HTML 里 data-math-source 的原文
  const SOURCES: MathSource[] = [
    { tex: '\\boxed{\\sum \\vec F=m\\vec a}', display: true },
    { tex: '\\sum\\vec F', display: false },
    { tex: 'a=\\frac{F_{\\mathrm{net}}}{m}=\\frac{\\text{8}\\,\\mathrm{N}}{\\text{2}\\,\\mathrm{kg}}', display: false },
    { tex: '\\boxed{\n\\begin{cases}\n\\sum F_x=ma_x\\\\\n\\sum F_y=ma_y\n\\end{cases}\n}', display: true }
  ]

  it('和 HTML 里的公式一个个对得上：换成原文', () => {
    const out = mathText(PLAIN, { sources: SOURCES })
    expect(out).toBe(
      '## **1. 矢量公式**\n\n$$\n\\boxed{\\sum \\vec F=m\\vec a}\n$$\n\n其中：\n\n- $\\sum\\vec F$：合外力。\n\n' +
        '$a=\\frac{F_{\\mathrm{net}}}{m}=\\frac{\\text{8}\\,\\mathrm{N}}{\\text{2}\\,\\mathrm{kg}}$\n\n' +
        '$$\n\\boxed{\n\\begin{cases}\n\\sum F_x=ma_x\\\\\n\\sum F_y=ma_y\n\\end{cases}\n}\n$$\n\n```\n\\(code\\)\n```\n'
    )
    expect(mathIn(out!)).toEqual({ inline: 2, block: 2 })
  })

  it('对不上（个数、是不是公式块不一样）：不用原文，转义过的 \\\\( 也不当成公式', () => {
    expect(mathText(PLAIN, { sources: SOURCES.slice(1) })).toBeNull()
    expect(mathText(PLAIN, { sources: SOURCES.map((s) => ({ ...s, display: !s.display })) })).toBeNull()
  })

  it('纯文字是原样的 \\( \\)（HTML 里也有原文）：也按先后换成原文', () => {
    expect(mathText('\\(F\\_x\\) 和 \\[y\\]', { sources: [{ tex: 'F_x', display: false }, { tex: 'y', display: true }] })).toBe('$F_x$ 和\n$$\ny\n$$')
  })
})
