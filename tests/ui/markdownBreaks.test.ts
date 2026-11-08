// 段落里的硬换行（⇧↵ 换行不分段，存成行尾两个空格）：用应用里同一个 Lute（Vditor 自带）。
// 打开文件（Md2VditorIRDOM）→ 转回 Markdown（VditorIRDOM2Md）原样不变；改了这一段（SpinVditorIRDOM 重画）硬换行还在；⇧↵ 插入的 <br> 存成「两个空格 + 换行」
import { beforeAll, describe, expect, it } from 'vitest'
import { keepEmptyLine, keepHardBreaks, markBreaks, restoreBreaks, spinBreaks } from '../../src/renderer/src/components/workspace/markdownBreaks'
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

/** 编辑器打开 md：换上保留硬换行的函数，返回 Lute 和编辑区的 HTML（浏览器的 innerHTML 把 <br /> 写成 <br>） */
function open(md: string): { lute: LuteEngine; ir: string } {
  const lute = newLute()
  keepHardBreaks(lute, md)
  return { lute, ir: lute.Md2VditorIRDOM(md).replace(/<br \/>/g, '<br>') }
}

// 行尾两个空格、三个空格、反斜杠的硬换行，段落里的软换行
const MIXED = '# 作业\n\n第一行  \n第二行\n\n三个空格   \n下一行\n\n反斜杠\\\n下一行\n\n软换行\n下一行\n\n最后一段\n'

describe('Lute 本身（为什么要 markdownBreaks）', () => {
  it('硬换行画成 <br>，转回 Markdown 时变成软换行（两个空格、反斜杠都没了）；预览里显示成换行', () => {
    const lute = newLute()
    for (const md of ['a  \nb\n', 'a\\\nb\n']) {
      const ir = lute.Md2VditorIRDOM(md)
      expect(ir).toBe('<p data-block="0">a<br />b</p>')
      expect(lute.VditorIRDOM2Md(ir)).toBe('a\nb\n')
      expect(lute.Md2HTML(md)).toBe('<p>a<br />\nb</p>\n')
    }
    // 重画（改了这一段时）：<br> 当成软换行
    expect(lute.SpinVditorIRDOM('<p data-block="0">a<br>b<wbr>c</p>')).toBe('<p data-block="0">a\nb<wbr>c</p>')
    // 列表项里有子列表时连两行的字都连在一起了
    expect(lute.VditorIRDOM2Md(lute.Md2VditorIRDOM('- li  \n  next\n  - sub\n'))).toBe('- linext\n  - sub\n')
  })
})

describe('打开再转回 Markdown：原样不变', () => {
  const CASES = [
    '第一行  \n第二行\n',
    MIXED,
    'a  \nb  \nc\n',
    '> 引用  \n> 下一行\n',
    '- 列表项  \n  下一行\n- 第二项\n',
    '- 列表项\\\n  下一行\n',
    '1. 第一  \n   下一行\n',
    '- li  \n  next\n  - sub  \n    s2\n',
    '> - q  \n>   r\n',
    '**加粗  \n里面换行**\n',
    '[链接  \n文字](https://example.com)\n',
    '行内代码 `c`  \n下一行\n',
    '公式 $x^2$  \n下一行\n',
    // 代码块里行尾的空格、表格格子里的 <br>
    '```\ncode  \nmore\n```\n\n段落  \n下一行\n',
    // 同样的字在几处，记号不同
    '同一行  \nA\n\n同一行\\\nB\n\n同一行   \nC\n',
    // 反斜杠前面有空格
    '空格加反斜杠 \\\n下一行\n'
  ]
  for (const md of CASES)
    it(JSON.stringify(md), () => {
      const { lute, ir } = open(md)
      expect(lute.VditorIRDOM2Md(ir)).toBe(md)
    })

  it('表格格子里的 <br> 照旧写成 <br />（Vditor 在格子里按回车插入的）', () => {
    const { lute, ir } = open('| a | b |\n| - | - |\n| x<br>y | z |\n')
    expect(lute.VditorIRDOM2Md(ir)).toBe('| a        | b |\n| -------- | - |\n| x<br />y | z |\n')
  })

  it('文档里本来就有标记用的字（私用区 U+E000）时退回原来的做法，那个字不会被删掉', () => {
    const { lute, ir } = open(' 奇怪的字  \n下一行\n')
    expect(lute.VditorIRDOM2Md(ir)).toBe(' 奇怪的字\n下一行\n')
  })
})

describe('改了别的段落：硬换行、软换行那几行一个字节都不变', () => {
  it('最后一段打了一个字', () => {
    const { lute, ir } = open(MIXED)
    const edited = ir.replace('最后一段', '最后一段，加了字')
    expect(lute.VditorIRDOM2Md(edited)).toBe(MIXED.replace('最后一段', '最后一段，加了字'))
  })

  it('删掉了一段', () => {
    const { lute, ir } = open(MIXED)
    const edited = ir.replace('<p data-block="0">软换行\n下一行</p>', '')
    expect(lute.VditorIRDOM2Md(edited)).toBe(MIXED.replace('软换行\n下一行\n\n', ''))
  })
})

describe('改了有硬换行的这一段（Vditor 重画这一段）', () => {
  it('重画后还是硬换行（<br>），转回 Markdown：这一行、下一行都没改的照原样，改了的写两个空格', () => {
    const { lute, ir } = open(MIXED)
    // 在「反斜杠」那一段的第二行打字：Vditor 把这一段（光标处有 <wbr>）交给 SpinVditorIRDOM
    const para = '<p data-block="0">反斜杠<br>下一行改了<wbr></p>'
    const spun = lute.SpinVditorIRDOM(para)
    expect(spun).toBe('<p data-block="0">反斜杠<br />下一行改了<wbr></p>')
    const doc = ir.replace('<p data-block="0">反斜杠<br>下一行</p>', spun.replace('<wbr>', ''))
    // 下一行改了：认不出是原来的那一处（也可能是新的换行），写两个空格
    expect(lute.VditorIRDOM2Md(doc)).toBe(MIXED.replace('反斜杠\\\n下一行', '反斜杠  \n下一行改了'))
    // 别的行没改：照原样
    const more = lute.SpinVditorIRDOM('<p data-block="0">第一行<br>第二行<br>多一行<wbr></p>').replace('<wbr>', '')
    expect(lute.VditorIRDOM2Md(ir.replace('<p data-block="0">第一行<br>第二行</p>', more))).toBe(MIXED.replace('第一行  \n第二行', '第一行  \n第二行  \n多一行'))
    // 改的是有硬换行的那一行
    const first = lute.SpinVditorIRDOM('<p data-block="0">反斜杠改了<wbr><br>下一行</p>').replace('<wbr>', '')
    expect(lute.VditorIRDOM2Md(ir.replace('<p data-block="0">反斜杠<br>下一行</p>', first))).toBe(MIXED.replace('反斜杠\\\n', '反斜杠改了  \n'))
  })

  it('列表项、引用、有子列表的列表项、加粗里的硬换行重画后都还在', () => {
    const lute = newLute()
    keepHardBreaks(lute, '')
    const spin = (html: string): string => lute.VditorIRDOM2Md(lute.SpinVditorIRDOM(html).replace(/<wbr>/, ''))
    expect(spin('<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-">li<br>nex<wbr>t</li></ul>')).toBe('- li  \n  next\n')
    expect(spin('<blockquote data-block="0"><p data-block="0">q<br>r<wbr></p></blockquote>')).toBe('> q  \n> r\n')
    expect(
      spin('<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-">li<br>ne<wbr>xt<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-">sub</li></ul></li></ul>')
    ).toBe('- li  \n  next\n  - sub\n')
    expect(
      spin(
        '<p data-block="0"><span data-type="strong" class="vditor-ir__node"><span class="vditor-ir__marker vditor-ir__marker--bi">**</span><strong data-newline="1">bo<br>l<wbr>d</strong><span class="vditor-ir__marker vditor-ir__marker--bi">**</span></span></p>'
      )
    ).toBe('**bo  \nld**\n')
  })

  it('没有 <br> 的段落重画结果和原来的 Lute 一样（空段落的占位 <br> 也一样）', () => {
    const plain = newLute()
    const lute = newLute()
    keepHardBreaks(lute, '')
    for (const html of [
      '<p data-block="0">abc<wbr></p>',
      '<p data-block="0">a\nb<wbr></p>',
      '<p data-block="0"><wbr><br></p>',
      '<p data-block="0"><wbr>\n</p>',
      '<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-">x<wbr></li></ul>',
      '<table data-block="0" data-type="table"><thead><tr><th>a</th></tr></thead><tbody><tr><td>x<br><wbr>y</td></tr></tbody></table>'
    ])
      expect(lute.SpinVditorIRDOM(html), html).toBe(plain.SpinVditorIRDOM(html))
  })
})

describe('⇧↵ 插入的 <br>（editorKeys.ts 的 insertLineBreak）存成行尾两个空格', () => {
  const save = (source: string, html: string): string => {
    const lute = newLute()
    keepHardBreaks(lute, source)
    return lute.VditorIRDOM2Md(html)
  }

  it('段落中间、列表项、引用里', () => {
    expect(save('first line\n', '<p data-block="0">first<br>line</p>')).toBe('first  \nline\n')
    expect(save('第一行第二行\n', '<p data-block="0">第一行<br>第二行</p>')).toBe('第一行  \n第二行\n')
    expect(save('- item\n', '<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-">it<br>em</li></ul>')).toBe('- it  \n  em\n')
    expect(save('> quote\n', '<blockquote data-block="0"><p data-block="0">quo<br>te</p></blockquote>')).toBe('> quo  \n> te\n')
    // 光标在空格后面：行尾正好两个空格
    expect(save('first second\n', '<p data-block="0">first <br>second</p>')).toBe('first  \nsecond\n')
  })

  it('一段最后按 ⇧↵（后面占位的 <br>）：还没打字时存成原来的样子，打了字是两个空格', () => {
    expect(save('a\n\nnext\n', '<p data-block="0">a<br><br></p><p data-block="0">next</p>')).toBe('a\n\nnext\n')
    expect(save('a\n\nnext\n', '<p data-block="0">a<br>b<br></p><p data-block="0">next</p>')).toBe('a  \nb\n\nnext\n')
    expect(save('- a\n- b\n', '<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-">a<br><br></li><li data-marker="-">b</li></ul>')).toBe('- a\n- b\n')
    // 删光了换行后面的字剩下的 <br>
    expect(save('> q\n', '<blockquote data-block="0"><p data-block="0">q<br></p></blockquote>')).toBe('> q\n')
  })

  it('一段里换了几次行；连按两次（中间是空行）就是分段', () => {
    expect(save('abc\n', '<p data-block="0">a<br>b<br>c</p>')).toBe('a  \nb  \nc\n')
    expect(save('ab\n', '<p data-block="0">a<br><br>b</p>')).toBe('a\n\nb\n')
    expect(save('ab\n', '<p data-block="0">a<br><br><br></p>')).toBe('a\n')
  })
})

describe('一行最后 ⇧↵ 换出来的新一行删光了字：重画后把占位的 <br> 放回去，光标还在空的新一行上（keepEmptyLine）', () => {
  const spin = (html: string, source = ''): string => {
    const lute = newLute()
    keepHardBreaks(lute, source)
    return lute.SpinVditorIRDOM(html)
  }
  const L = '<ul data-tight="true" data-marker="-" data-block="0">'

  it('Lute 自己重画时去掉了浏览器放的占位 <br>：只剩一个 <br>，浏览器不显示成新的一行', () => {
    expect(newLute().SpinVditorIRDOM(spinBreaks('<p data-block="0">para one<br><wbr><br></p>'))).toBe('<p data-block="0">para one<br /><wbr></p>')
  })

  it('段落、列表项、编号、任务、套着的列表项、后面有子列表的列表项、引用、加粗后面：和一行最后按 ⇧↵ 时一样（换行、光标、占位的 <br>）', () => {
    // 浏览器删完字放了占位的 <br>（退格、⌦、⌥⌫、选中了删掉、剪切）；没放的、光标前面有零宽空格的也一样
    for (const html of ['<p data-block="0">para one<br><wbr><br></p>', '<p data-block="0">para one<br><wbr></p>', '<p data-block="0">para one<br>​<wbr></p>'])
      expect(spin(html), html).toBe('<p data-block="0">para one<br /><wbr><br></p>')
    expect(spin(`${L}<li data-marker="-">item one<br><wbr><br></li><li data-marker="-">item two</li></ul>`)).toBe(
      `${L}<li data-marker="-">item one<br /><wbr><br></li><li data-marker="-">item two</li></ul>`
    )
    expect(spin('<ol data-tight="true" data-marker="1." data-block="0"><li data-marker="1.">item one<br><wbr><br></li><li data-marker="2.">item two</li></ol>')).toBe(
      '<ol data-tight="true" data-marker="1." data-block="0"><li data-marker="1.">item one<br /><wbr><br></li><li data-marker="2.">item two</li></ol>'
    )
    expect(spin(`${L}<li data-marker="-" class="vditor-task"><input type="checkbox"> task one<br><wbr><br></li></ul>`)).toMatch(/task one<br \/><wbr><br><\/li><\/ul>$/)
    expect(spin(`${L}<li data-marker="-">top${L}<li data-marker="-">sub one<br><wbr><br></li></ul></li></ul>`)).toBe(
      `${L}<li data-marker="-">top${L}<li data-marker="-">sub one<br /><wbr><br></li></ul></li></ul>`
    )
    // 占位的 <br> 在子列表前面（⇧↵ 时也放在那里）
    expect(spin(`${L}<li data-marker="-">item one<br><wbr><br>${L}<li data-marker="-">sub</li></ul></li></ul>`)).toBe(
      `${L}<li data-marker="-">item one<br /><wbr><br>${L}<li data-marker="-">sub</li></ul></li></ul>`
    )
    expect(spin('<blockquote data-block="0"><p data-block="0">quote here<br><wbr><br></p></blockquote>')).toBe(
      '<blockquote data-block="0"><p data-block="0">quote here<br /><wbr><br></p></blockquote>'
    )
    const bold = (inner: string): string =>
      `<span data-type="strong" class="vditor-ir__node"><span class="vditor-ir__marker vditor-ir__marker--bi">**</span><strong data-newline="1">${inner}</strong><span class="vditor-ir__marker vditor-ir__marker--bi">**</span></span>`
    for (const html of [`<p data-block="0">aa ${bold('bold')}<br><wbr><br></p>`, `<p data-block="0">aa ${bold('bold<br><wbr><br>')}</p>`])
      expect(spin(html), html).toBe(`<p data-block="0">aa ${bold('bold')}<br /><wbr><br></p>`)
    // 换了几行
    expect(spin('<p data-block="0">x<br>y<br><wbr><br></p>')).toBe('<p data-block="0">x<br />y<br /><wbr><br></p>')
  })

  it('转回 Markdown：空的新一行不存（和 ⇧↵ 后没打字一样）；接着打的字存成两个空格的硬换行', () => {
    const md = 'para one\n\nnext\n'
    const lute = newLute()
    keepHardBreaks(lute, md)
    const p = lute.SpinVditorIRDOM('<p data-block="0">para one<br><wbr><br></p>').replace('<wbr>', '')
    expect(lute.VditorIRDOM2Md(`${p}<p data-block="0">next</p>`)).toBe(md)
    expect(lute.VditorIRDOM2Md(`${p.replace('<br></p>', 'Y</p>')}<p data-block="0">next</p>`)).toBe('para one  \nY\n\nnext\n')
  })

  it('光标在占位的 <br> 前面（空的新一行上再按退格，删的是换行）、后面还有字或另一行、连按两次 ⇧↵ 分段时不放：和原来重画的一样', () => {
    const plain = newLute()
    for (const html of [
      '<p data-block="0">para one<wbr><br></p>',
      '<p data-block="0">ccc<br><wbr><br>more</p>',
      '<p data-block="0">ccc<br><br><wbr><br></p>',
      '<p data-block="0">a<br>b<wbr></p>',
      // 表格格子里 Lute 自己放了占位的 <br>，不多放
      '<table data-block="0" data-type="table"><thead><tr><th>a</th></tr></thead><tbody><tr><td>x<br><wbr><br></td></tr></tbody></table>'
    ])
      expect(spin(html), html).toBe(plain.SpinVditorIRDOM(spinBreaks(html)))
  })

  it('只看光标紧跟着的 <br>：后面这一行有字、图片、别的 <br> 时不放；表格格子、代码、预览里不动', () => {
    expect(keepEmptyLine('<p>a<br /><wbr></p>')).toBe('<p>a<br /><wbr><br></p>')
    expect(keepEmptyLine('<p>a<br><wbr>\n</p>')).toBe('<p>a<br><wbr><br>\n</p>')
    expect(keepEmptyLine('<li>a<br /><wbr><ul><li>b</li></ul></li>')).toBe('<li>a<br /><wbr><br><ul><li>b</li></ul></li>')
    for (const html of [
      '<p>a<br /><wbr>b</p>',
      '<p>a<br /><wbr><img src="x.png"></p>',
      '<p>a<br /><wbr><br /></p>',
      '<p>a<wbr><br /></p>',
      '<p>a<br />b<wbr></p>',
      '<p>a<br /></p>',
      '<table><tbody><tr><td>x<br /><wbr></td></tr></tbody></table>',
      '<pre class="vditor-ir__marker--pre"><code>a<br><wbr></code></pre>',
      '<span class="vditor-ir__preview"><span>x<br><wbr></span></span>'
    ])
      expect(keepEmptyLine(html), html).toBe(html)
  })
})

describe('原文的记号按「这一行 + 下一行」找：几段里有同样的字时不跑到别的段落、新的换行上', () => {
  it('删掉了前面一段：后面那段（没改）的反斜杠还是反斜杠', () => {
    const md = '答：  \n第一题\n\n答：\\\n第二题\n\nend\n'
    const { lute, ir } = open(md)
    expect(lute.VditorIRDOM2Md(ir.replace('<p data-block="0">答：<br>第一题</p>', ''))).toBe('答：\\\n第二题\n\nend\n')
  })

  it('新的换行和原来的某一行字一样：新的写两个空格，原来的照原样', () => {
    // 软换行变成硬换行
    const soft = 'Note\nbar\n\nNote\\\nfoo\n'
    const a = open(soft)
    expect(a.lute.VditorIRDOM2Md(a.ir.replace('Note\nbar', 'Note<br>bar2'))).toBe('Note  \nbar2\n\nNote\\\nfoo\n')
    // 原来是一行
    const one = 'foo bar\n\nfoo\\\nbaz\n'
    const b = open(one)
    expect(b.lute.VditorIRDOM2Md(b.ir.replace('foo bar', 'foo<br>bar'))).toBe('foo  \nbar\n\nfoo\\\nbaz\n')
  })

  it('换行前的全角空格、不换行空格是字，不去掉', () => {
    for (const space of ['　', ' ']) {
      const { lute } = open(`第一行${space}第二行\n`)
      expect(lute.VditorIRDOM2Md(`<p data-block="0">第一行${space}<br>第二行</p>`)).toBe(`第一行${space}  \n第二行\n`)
    }
    // 原文里的也照原样
    const md = '第一行　\\\n第二行\n'
    const { lute, ir } = open(md)
    expect(lute.VditorIRDOM2Md(ir)).toBe(md)
  })
})

describe('加粗、斜体、链接文字最前面 / 最后面的 <br>（⇧↵ 后删掉了一边的字）挪到外面，不写成「**字  \\n**」', () => {
  const S = (inner: string, type = 'strong', marker = '**'): string =>
    `<span data-type="${type}" class="vditor-ir__node"><span class="vditor-ir__marker vditor-ir__marker--bi">${marker}</span><${type} data-newline="1">${inner}</${type}><span class="vditor-ir__marker vditor-ir__marker--bi">${marker}</span></span>`
  const save = (html: string): string => {
    const lute = newLute()
    keepHardBreaks(lute, '')
    return lute.VditorIRDOM2Md(html)
  }
  const spin = (html: string): string => {
    const lute = newLute()
    keepHardBreaks(lute, '')
    return lute.SpinVditorIRDOM(html)
  }

  it('最后面的挪到后面（新的一行开头的空格去掉），最前面的挪到前面', () => {
    expect(save(`<p data-block="0">aa ${S('bo<br>')} zz</p>`)).toBe('aa **bo**  \nzz\n')
    expect(save(`<p data-block="0">aa ${S('​<br>t', 'em', '*')} zz</p>`)).toBe('aa  \n*t* zz\n')
    expect(save(`<p data-block="0">aa ${S('<br>ld', 's', '~~')} zz</p>`)).toBe('aa  \n~~ld~~ zz\n')
    // 链接文字（Lute 把链接里的硬换行画在两段链接文字中间）
    const link = (text: string): string =>
      `<span data-type="a" class="vditor-ir__node"><span class="vditor-ir__marker vditor-ir__marker--bracket">[</span>${text}<span class="vditor-ir__marker vditor-ir__marker--bracket">]</span><span class="vditor-ir__marker vditor-ir__marker--paren">(</span><span class="vditor-ir__marker vditor-ir__marker--link">https://x.com</span><span class="vditor-ir__marker vditor-ir__marker--paren">)</span></span>`
    expect(save(`<p data-block="0">aa ${link('<span class="vditor-ir__link">li<br></span>')} zz</p>`)).toBe('aa [li](https://x.com)  \nzz\n')
    expect(save(`<p data-block="0">aa ${link('<span class="vditor-ir__link">li</span><br><span class="vditor-ir__link"></span>')} zz</p>`)).toBe('aa [li](https://x.com)  \nzz\n')
    // 中间的不动
    expect(save(`<p data-block="0">aa ${S('bo<br>ld')} zz</p>`)).toBe('aa **bo  \nld** zz\n')
  })

  it('套着的一层一层往外挪；挪到了一行的最前面、最后面的去掉', () => {
    expect(save(`<p data-block="0">aa ${S(`x ${S('i<br>', 'em', '*')}`)} zz</p>`)).toBe('aa **x *i***  \nzz\n')
    expect(save(`<p data-block="0">${S('<br>t')} zz</p>`)).toBe('**t** zz\n')
    expect(save(`<p data-block="0">aa ${S('bo<br>')}</p>`)).toBe('aa **bo**\n')
  })

  it('重画（SpinVditorIRDOM）也一样，光标（<wbr>）跟着 <br> 走', () => {
    const out = spin(`<p data-block="0">aa ${S('bo<br><wbr>')} zz</p>`)
    expect(out).toMatch(/<\/span><\/span><br \/><wbr>zz<\/p>$/)
    expect(out).toContain('<strong data-newline="1">bo</strong>')
    expect(spin(`<p data-block="0">aa ${S('​<wbr><br>t', 'em', '*')} zz</p>`)).toMatch(/^<p data-block="0">aa <wbr><br \/><span data-type="em"/)
  })

  it('表格格子、代码里的不动', () => {
    expect(markBreaks(`<table><tbody><tr><td>${S('a<br>')}</td></tr></tbody></table>`)).toBe(`<table><tbody><tr><td>${S('a<br>')}</td></tr></tbody></table>`)
  })
})

describe('markBreaks / spinBreaks / restoreBreaks', () => {
  const M = ''

  it('表格格子、代码、公式和 HTML 的预览里的 <br> 不动；属性值里的 > 不影响', () => {
    const html =
      '<table><tbody><tr><td>x<br>y</td></tr></tbody></table><pre class="vditor-ir__marker--pre"><code>a<br>b</code></pre><span class="vditor-ir__preview" data-math="a>b"><span>x<br>y</span></span><p data-x="1>2">a<br>b</p>'
    expect(markBreaks(html)).toBe(html.replace('<p data-x="1>2">a<br>b</p>', `<p data-x="1>2">a${M}\nb</p>`))
    expect(spinBreaks(html)).toBe(html.replace('<p data-x="1>2">a<br>b</p>', '<p data-x="1>2">a  \nb</p>'))
  })

  it('<br> 后面这一行还有没有字：加粗等结束了还有字的算有；只有换行、零宽空格、<wbr> 的不算', () => {
    expect(markBreaks('<p><strong>a<br></strong>b</p>')).toBe(`<p><strong>a${M}\n</strong>b</p>`)
    expect(markBreaks('<p><strong>a<br></strong></p>')).toBe('<p><strong>a</strong></p>')
    expect(markBreaks('<p>a<br>​\n<wbr></p>')).toBe('<p>a​\n<wbr></p>')
    expect(markBreaks('<li>a<br><ul><li>b</li></ul></li>')).toBe('<li>a<ul><li>b</li></ul></li>')
    expect(markBreaks('<p>a<br><img src="x.png"></p>')).toBe(`<p>a${M}\n<img src="x.png"></p>`)
  })

  it('原文的记号按「这一行的字」找；同样的字有几行时按先后；代码块里的、后面是空行的不算', () => {
    const source = 'x  \na\n\nx\\\nb\n\n```\ny   \nz\n```\n\ny\\\\\nc\n\nw   \n\nend\n'
    expect(restoreBreaks(`x${M}\na\n\nx${M}\nb\n\nx${M}\nnew\n`, source)).toBe('x  \na\n\nx\\\nb\n\nx  \nnew\n')
    // 代码块里的「y   」不算；行尾两个反斜杠是转义的 \，也不算
    expect(restoreBreaks(`y${M}\nq\n`, source)).toBe('y  \nq\n')
    expect(restoreBreaks(`y\\\\${M}\nc\n`, source)).toBe('y\\\\  \nc\n')
    // 段落结尾的「w   」后面是空行，不是硬换行
    expect(restoreBreaks(`w${M}\nmore\n`, source)).toBe('w  \nmore\n')
  })
})
