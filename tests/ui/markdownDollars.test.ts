// 行首打的 $$ 先不变成公式块（markdownDollars.ts）：用应用里同一个 Lute（Vditor 自带），和编辑器一样先换上保留硬换行的重画（markdownBreaks.ts）。
// 打完 $$ 还是两个 $、段落标上 PENDING；接着打字 Lute 照原来画成公式块；光标挪到中间再打字是行内公式；段落中间、公式块里、标题里的 $$ 照旧；
// 取内容时还只有 $$ 的一行按空公式块算（和原来打完 $$ 马上变成的一样），文件里本来就有的不动，没改的块一个字节都不变
import { beforeAll, describe, expect, it } from 'vitest'
import { keepSourceBlocks } from '../../src/renderer/src/components/workspace/markdownBlocks'
import { keepHardBreaks } from '../../src/renderer/src/components/workspace/markdownBreaks'
import {
  atDollarEnd,
  closeDollarLines,
  holdDollars,
  holdTyped,
  PENDING,
  releaseTyped,
  typedPast,
  type HeldDollars
} from '../../src/renderer/src/components/workspace/markdownDollars'
import { mathOptions } from '../../src/renderer/src/components/workspace/markdownMath'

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

/** 和编辑器一样换好重画的 Lute：先 keepHardBreaks，再 holdDollars */
function editorLute(source = ''): { lute: LuteEngine; held: HeldDollars } {
  const lute = newLute()
  keepHardBreaks(lute, source)
  return { lute, held: holdDollars(lute) }
}

const P = (inner: string, attrs = ''): string => `<p${attrs} data-block="0">${inner}</p>`
const pending = ` ${PENDING}=""`
const isMathBlock = (html: string): boolean => html.includes('data-type="math-block"')

describe('Lute 本身（为什么要 markdownDollars）', () => {
  it('一行只有 $$、光标在后面：马上画成公式块，结尾的 $$ 也补上了', () => {
    const out = newLute().SpinVditorIRDOM(P('$$<wbr>'))
    expect(isMathBlock(out)).toBe(true)
    expect(newLute().VditorIRDOM2Md(out)).toBe('$$\n\n\n$$\n')
  })
  it('段落里只有 $$ 的一行存下来就是落单的 $$：重新打开时把后面的内容全吞进公式块', () => {
    const lute = newLute()
    expect(lute.VditorIRDOM2Md(P('$$'))).toBe('$$\n')
    expect(lute.Md2VditorIRDOM('$$\n\nmore text\n')).toContain('more text</code>')
  })
})

describe('打字时的重画（holdDollars）', () => {
  it('行首刚打的 $$：还是两个 $，光标在后面，这一段标上 PENDING', () => {
    const { lute } = editorLute()
    const out = lute.SpinVditorIRDOM(P('$$<wbr>'))
    expect(out).toBe(P('$$<wbr>', pending))
    expect(isMathBlock(out)).toBe(false)
  })

  it('紧凑列表项、引用、⇧↵ 的下一行、开头有零宽空格：一样先不变', () => {
    const { lute } = editorLute()
    const list = lute.SpinVditorIRDOM('<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-">item</li><li data-marker="-">$$<wbr></li></ul>')
    expect(list).toBe(`<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-">item</li><li${pending} data-marker="-">$$<wbr></li></ul>`)
    const quote = lute.SpinVditorIRDOM(`<blockquote data-block="0">${P('quote')}${P('$$<wbr>')}</blockquote>`)
    expect(quote).toBe(`<blockquote data-block="0">${P('quote')}${P('$$<wbr>', pending)}</blockquote>`)
    // ⇧↵ 插入的 <br>（keepHardBreaks 画回 <br />）
    expect(lute.SpinVditorIRDOM(P('aaa<br>$$<wbr>'))).toBe(P('aaa<br />$$<wbr>', pending))
    expect(lute.SpinVditorIRDOM(P('​$$<wbr>'))).toBe(P('$$<wbr>', pending))
  })

  it('接着打字：Lute 照原来画成公式块，字在里面', () => {
    const { lute } = editorLute()
    const out = lute.SpinVditorIRDOM(P('$$x<wbr>', pending))
    expect(isMathBlock(out)).toBe(true)
    expect(out).not.toContain(PENDING)
    expect(lute.VditorIRDOM2Md(out)).toBe('$$\nx\n$$\n')
  })

  it('光标挪到两个 $ 中间再打字：行内公式 $x$', () => {
    const { lute } = editorLute()
    const out = lute.SpinVditorIRDOM(P('$x<wbr>$', pending))
    expect(out).toContain('data-type="math-inline"')
    expect(out).not.toContain(PENDING)
    expect(lute.VditorIRDOM2Md(out)).toBe('$x$\n')
  })

  it('段落中间的 $$、$$ 后面还有字、公式块里、标题里、代码里：照原来画', () => {
    for (const html of [
      P('ab $$<wbr>'),
      P('$$<wbr>abc'),
      P('$x$ $$<wbr>'),
      '<div data-block="0" data-type="math-block" class="vditor-ir__node vditor-ir__node--expand"><span data-type="math-block-open-marker">$$</span>' +
        '<pre class="vditor-ir__marker--pre vditor-ir__marker"><code data-type="math-block" class="language-math">x\n$$<wbr></code></pre>' +
        '<pre class="vditor-ir__preview" data-render="2"><div data-type="math-block" class="language-math">x</div></pre>' +
        '<span data-type="math-block-close-marker">$$</span></div>',
      '<h2 data-block="0" class="vditor-ir__node" data-marker="#">' +
        '<span class="vditor-ir__marker vditor-ir__marker--heading" data-type="heading-marker">## </span>$$<wbr></h2>',
      P(
        '<span data-type="code" class="vditor-ir__node"><span class="vditor-ir__marker">`</span>' +
          '<code data-newline="1" class="vditor-ir__marker vditor-ir__marker--pre">$$<wbr></code><span class="vditor-ir__marker">`</span></span>'
      )
    ]) {
      expect(holdTyped(html)).toBe(html)
      expect(editorLute().lute.SpinVditorIRDOM(html)).toBe(editorLute().held.spin(html))
    }
  })

  it('文档里本来就有占位的字：不拦，照原来画（这个字也不会被换成 $）', () => {
    const html = `${P('￼')}${P('$$<wbr>')}`
    expect(holdTyped(html)).toBe(html)
    const { lute, held } = editorLute()
    expect(lute.SpinVditorIRDOM(html)).toBe(held.spin(html))
  })

  it('unheld 里照原来画（接着打字时让 Vditor 自己变成公式块）', () => {
    const { lute, held } = editorLute()
    let out = ''
    held.unheld(() => (out = lute.SpinVditorIRDOM(P('$$<wbr>', pending))))
    expect(isMathBlock(out)).toBe(true)
    // 之后又拦了
    expect(lute.SpinVditorIRDOM(P('$$<wbr>'))).toBe(P('$$<wbr>', pending))
  })

  it('标着 PENDING、还只有 $$ 的一行，光标不在它后面时的重画（整篇重画、改这一段别的行）：一样先不变，后面的段落不被吞进公式块', () => {
    const { lute } = editorLute()
    const doc = `${P('aaa')}${P('$$', pending)}${P('bar<wbr> 0')}${P('bar 1')}`
    expect(lute.SpinVditorIRDOM(doc)).toBe(doc)
    // ⇧↵ 的下一行是 $$，光标回到上一行改字：Lute 不会在公式块里再放一个光标
    const out = lute.SpinVditorIRDOM(P('aab<wbr>a<br>$$', pending))
    expect(out).toBe(P('aab<wbr>a<br />$$', pending))
    // 光标在两个 $ 中间
    expect(lute.SpinVditorIRDOM(P('$<wbr>$', pending))).toBe(P('$<wbr>$', pending))
    // 没有标记的（文件里本来就有的）照原来画
    expect(holdTyped(`${P('aaa')}${P('$$')}`)).toBe(`${P('aaa')}${P('$$')}`)
  })

  it('holdTyped / releaseTyped 只换这一行的两个 $，标记加在它所在的段落上', () => {
    const html = `${P('$$')}${P('a<br>$$<wbr>')}`
    const held = holdTyped(html)
    expect(held).toBe(`${P('$$')}${P('a<br>￼￼<wbr>')}`)
    expect(releaseTyped(held)).toBe(`${P('$$')}${P('a<br>$$<wbr>', pending)}`)
  })
})

describe('取内容时（closeDollarLines）：还只有 $$ 的一行按空公式块算', () => {
  it('和原来打完 $$ 马上变成的一样；没有标记时返回原来的那个字符串', () => {
    const { lute, held } = editorLute()
    const html = `${P('aaa')}${P('$$', pending)}`
    const closed = closeDollarLines(html, held.spin)
    expect(isMathBlock(closed)).toBe(true)
    expect(closed).not.toContain(PENDING)
    expect(closed).not.toContain('<wbr>')
    expect(lute.VditorIRDOM2Md(closed)).toBe('aaa\n\n$$\n\n\n$$\n')
    const plain = `${P('aaa')}${P('$$')}`
    expect(closeDollarLines(plain, held.spin)).toBe(plain)
  })

  it('已经不只有 $$ 了（标记还在）、开头不是 $$：不变', () => {
    const { held } = editorLute()
    for (const html of [P('x$$', pending), P('$x$', pending), P('“$$', pending)]) {
      expect(closeDollarLines(html, held.spin)).toBe(html)
      expect(typedPast(html)).toBe(false)
    }
  })

  it('$$ 后面接着没经过 Lute 重画的字（输入法直接上屏的 “、拖进来的字）：照 Lute 原来的画法变成公式块，存下来不是 $$“ 这样的一行', () => {
    const { lute, held } = editorLute()
    for (const [html, md] of [
      [P('$$“<wbr>', pending), '$$\n“\n$$\n'],
      [P(' $$ y', pending), '$$\ny\n$$\n'],
      [P('$$x', pending), '$$\nx\n$$\n']
    ]) {
      expect(typedPast(html)).toBe(true)
      const closed = closeDollarLines(html, held.spin)
      expect(isMathBlock(closed)).toBe(true)
      expect(lute.VditorIRDOM2Md(closed)).toBe(md)
    }
    // 光标留在原来的地方（字后面）
    expect(closeDollarLines(P('$$“<wbr>', pending), held.spin)).toContain('“<wbr></code>')
    // 还只有 $$、没有标记的：不算
    expect(typedPast(P('$$', pending))).toBe(false)
    expect(typedPast(P('$$“'))).toBe(false)
  })

  it('光标在这一行里（两个 $ 中间也一样）：放进公式块；在这一段别的行里：留在那里', () => {
    const { lute, held } = editorLute()
    const inLine = closeDollarLines(P('$<wbr>$', pending), held.spin)
    expect(inLine).toBe(held.spin(P('$$<wbr>')))
    expect(inLine).toContain('<code data-type="math-block" class="language-math"><wbr>')
    const other = closeDollarLines(P('a<wbr>b<br>$$', pending), held.spin)
    expect(other.match(/<wbr>/g)).toHaveLength(1)
    expect(other).toContain('a<wbr>b</p>')
    expect(lute.VditorIRDOM2Md(other)).toBe('ab\n\n$$\n\n\n$$\n')
  })

  it('紧凑列表项：只画它开头的字，子列表还在（整个列表一起画时 Lute 会把它吞进公式块）；任务的勾选框留着', () => {
    const { lute, held } = editorLute()
    const sub = '<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-">sub</li></ul>'
    const list = `<ul data-tight="true" data-marker="-" data-block="0"><li${pending} data-marker="-">$$${sub}</li></ul>`
    const closed = closeDollarLines(list, held.spin)
    expect(closed).toContain(`</div>${sub}</li>`)
    expect(lute.VditorIRDOM2Md(closed)).toMatch(/^- \$\$\n(\s*\n)*\s*\$\$\n\s+- sub\n$/)
    const task = `<ul data-tight="true" data-marker="-" data-block="0"><li${pending} data-marker="-" class="vditor-task"><input type="checkbox" /> $$</li></ul>`
    const closedTask = closeDollarLines(task, held.spin)
    expect(closedTask).toMatch(/<li data-marker="-" class="vditor-task"><input type="checkbox" \/> <div data-block="0" data-type="math-block"/)
  })

  it('引用里、⇧↵ 的下一行：照 Lute 原来的画法', () => {
    const { lute, held } = editorLute()
    const quote = `<blockquote data-block="0">${P('quote')}${P('$$', pending)}</blockquote>`
    expect(lute.VditorIRDOM2Md(closeDollarLines(quote, held.spin))).toBe('> quote\n>\n> $$\n>\n>\n> $$\n')
    expect(lute.VditorIRDOM2Md(closeDollarLines(P('aaa<br>$$', pending), held.spin))).toBe('aaa\n\n$$\n\n\n$$\n')
  })
})

describe('保存（keepSourceBlocks）', () => {
  // 对不齐的表格、指向中文文件名的链接：Lute 重写时会变，没改的块要照原文
  const SOURCE = '# 作业\n\n| a | bbbb |\n|---|---|\n| 1 | 2 |\n\n[说明](./说明.md)\n\n缩进的公式接在段落里\n    $$\n还是这一段\n\n最后一段\n'

  function open(): { lute: LuteEngine; held: HeldDollars; ir: string; save: (html: string) => string } {
    const { lute, held } = editorLute(SOURCE)
    const ir = lute.Md2VditorIRDOM(SOURCE).replace(/<br \/>/g, '<br>')
    const save = keepSourceBlocks(lute, SOURCE, ir)
    return { lute, held, ir, save: (html) => save(closeDollarLines(html, held.spin)) }
  }

  it('文件里本来就有的（段落里缩进的 $$）不动：没改时就是原文', () => {
    const { ir, save } = open()
    expect(ir).toContain('缩进的公式接在段落里\n$$\n还是这一段')
    expect(save(ir)).toBe(SOURCE)
  })

  it('最后一段后面打了 $$ 没接着打字就保存：存成空公式块，别的块一个字节都不变', () => {
    const { ir, save, lute } = open()
    const typed = lute.SpinVditorIRDOM(P('$$<wbr>')).replace('<wbr>', '')
    expect(typed).toContain(PENDING)
    const out = save(ir + typed)
    expect(out).toBe(SOURCE + '\n$$\n\n\n$$\n')
    // 重新打开：最后一段还是段落，没被吞进公式块
    expect(lute.Md2VditorIRDOM(out)).toContain('<p data-block="0">最后一段</p>')
  })

  it('中间新的一段里接着打了字（Lute 画成了公式块）：存成 $$ / x+y / $$', () => {
    const { ir, save, lute } = open()
    const block = lute.SpinVditorIRDOM(P('$$x+y<wbr>', pending)).replace('<wbr>', '')
    const at = ir.indexOf('<p data-block="0">最后一段')
    expect(save(ir.slice(0, at) + block + ir.slice(at))).toBe(SOURCE.replace('最后一段', () => '$$\nx+y\n$$\n\n最后一段'))
  })
})

describe('按键时光标在不在只有 $$ 的一行的最后（atDollarEnd）', () => {
  it.each([
    ['$$', '', true],
    ['​$$', '', true],
    ['$$', ' ', true],
    ['a<br>$$', '', true],
    ['$$', '<br>b', true],
    ['a\n$$', '\nb', true],
    ['<input type="checkbox"> $$', '', true],
    ['$$', '<ul data-block="0"><li>sub</li></ul>', true],
    ['$', '$', false],
    ['', '$$', false],
    ['$$', 'x', false],
    ['x$$', '', false],
    ['$$<br>', '', false],
    ['<span class="vditor-ir__preview">$$</span>', '', false],
    ['<strong>$$</strong>', '', true]
  ])('%j | %j → %s', (before, after, want) => {
    expect(atDollarEnd(before, after)).toBe(want)
  })
})
