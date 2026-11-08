// 任务列表存成勾选框后面一个空格（markdownTasks.ts）：用应用里同一个 Lute（Vditor 自带），和编辑器一样是即时渲染模式（SetVditorIR），
// 先换上任务标记、再换上保留硬换行的函数（markdownBreaks.ts）。打开再转回原样不变；改了一项、重画几次、打勾、⇧↵ 换行、空的任务项都是一个空格，
// 没改的项照原文（[x] 还是小写，两个空格的还是两个）；别的列表、代码块、表格不动；保存时（keepSourceBlocks）只有改了的那一行变了
import { beforeAll, describe, expect, it } from 'vitest'
import { keepSourceBlocks } from '../../src/renderer/src/components/workspace/markdownBlocks'
import { keepHardBreaks } from '../../src/renderer/src/components/workspace/markdownBreaks'
import { closeDollarLines, holdDollars, PENDING } from '../../src/renderer/src/components/workspace/markdownDollars'
import { mathOptions } from '../../src/renderer/src/components/workspace/markdownMath'
import { keepTaskMarkers, markTasks, restoreTasks, sourceTasks } from '../../src/renderer/src/components/workspace/markdownTasks'

interface LuteEngine {
  SetInlineMathAllowDigitAfterOpenMarker(allow: boolean): void
  SetVditorCodeBlockPreview(enable: boolean): void
  SetSanitize(enable: boolean): void
  SetVditorIR(enable: boolean): void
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
    // 即时渲染模式（Vditor 打开即时渲染时设的）：画勾选框后面的空格、重画时和别的模式不一样
    lute.SetVditorIR(true)
    return lute
  }
})

/** 浏览器的 innerHTML：<br /> 写成 <br>，<input … /> 写成 <input …> */
const browser = (html: string): string => html.replace(/<br \/>/g, '<br>').replace(/<input ([^>]*?) \/>/g, '<input $1>')

/** 和编辑器一样换好的 Lute：先 keepTaskMarkers，再 keepHardBreaks */
function editorLute(source: string): LuteEngine {
  const lute = newLute()
  keepTaskMarkers(lute, source)
  keepHardBreaks(lute, source)
  return lute
}

/** 编辑器打开 md：返回 Lute、编辑区的 HTML */
function open(md: string): { lute: LuteEngine; ir: string } {
  const lute = editorLute(md)
  return { lute, ir: browser(lute.Md2VditorIRDOM(md)) }
}

/** 在编辑区 ir 里 text 的后面打字 typed：和 Vditor 一样把光标（<wbr>）处的整个列表交给 Lute 重画，返回重画后的编辑区 */
function type(lute: LuteEngine, ir: string, text: string, typed: string): string {
  if (!ir.includes(text)) throw new Error(`找不到 ${text}`)
  return browser(lute.SpinVditorIRDOM(ir.replace(text, text + typed + '<wbr>')).replace('<wbr>', ''))
}

const L = '<ul data-tight="true" data-marker="-" data-block="0">'
const TASK = '<li data-marker="-" class="vditor-task"><input type="checkbox">'

describe('Lute 本身（为什么要 markdownTasks）', () => {
  it('勾选框后面的空格画在字里，转回 Markdown 时又写了一个：每一项都变成两个空格，打了勾的写成大写的 X', () => {
    const lute = newLute()
    const ir = browser(lute.Md2VditorIRDOM('- [ ] task one\n- [x] task two\n'))
    expect(ir).toBe(`${L}${TASK} task one</li><li data-marker="-" class="vditor-task"><input checked="" type="checkbox"> task two</li></ul>`)
    expect(lute.VditorIRDOM2Md(ir)).toBe('- [ ]  task one\n- [X]  task two\n')
    // 重画（打了字时）还是一个空格；原文里两个空格、Tab 的也画成一个空格
    expect(lute.SpinVditorIRDOM(`${L}${TASK} task oneZ<wbr></li></ul>`)).toBe(`${L}<li data-marker="-" class="vditor-task"><input type="checkbox" /> task oneZ<wbr></li></ul>`)
    expect(lute.Md2VditorIRDOM('- [ ]  two\n- [ ]\ttab\n')).toContain('<input type="checkbox" /> two</li><li data-marker="-" class="vditor-task"><input type="checkbox" /> tab</li>')
    // 只有 [ ] 的列表项不是任务（画成字），后面的空格没了
    expect(lute.Md2VditorIRDOM('- [ ] \n')).toBe(`${L}<li data-marker="-">[ ]</li></ul>`)
    expect(lute.VditorIRDOM2Md(`${L}<li data-marker="-">[ ]</li></ul>`)).toBe('- [ ]\n')
  })
})

describe('打开再转回 Markdown：原样不变', () => {
  const CASES = [
    '- [ ] task one\n- [ ] task two\n',
    '- [x] 做完的\n- [ ] 没做完的\n',
    '- [X] 大写\n- [x] 小写\n- [ ] 没做\n',
    '1. [x] 编号\n2. [ ] 第二项\n',
    '1) [ ] 括号的编号\n2) [x] 第二项\n',
    '* [ ] 星号\n\n+ [x] 加号\n',
    '- [ ] 第一层\n  - [x] 第二层\n    - [ ] 第三层\n',
    '- 普通的列表项\n  - [ ] 里面的任务\n',
    '> - [x] 引用里的任务\n> - [ ] 第二项\n',
    '- [ ] `代码` 开头\n- [ ] **加粗** 开头\n- [ ] $x^2$ 公式开头\n- [ ] [链接](https://example.com) 开头\n',
    '- [ ] 硬换行  \n  下一行\n- [x] 反斜杠\\\n  下一行\n',
    // 以前存成两个空格的、Tab 的
    '- [ ]  两个空格\n- [x]  两个空格\n- [ ]\tTab\n',
    // 空的任务项（Lute 画成字「[ ]」）：后面的空格照原文
    '- [ ] 前面\n- [ ] \n',
    '- [ ] 前面\n- [ ]\n',
    '- [ ] 3.1 $A_n$ 单调递增（方法 A：注意 $k=0,1$ 项不变）\n- [x] 练习：e^y + x = y，求 dy/dx（2026-10-28 完成）\n',
    // 勾选框后面紧接着标题的
    '- [ ] # 第一题\n- [ ] other\n',
    '- [ ] ###### 六级标题\n',
    // 字一样的项、代码块里像任务的行
    '- [X] same\n- [x] same\n- [ ]  same\n',
    '```md\n- [ ]  code\n- [X] done\n```\n\n- [ ] code\n- [x] done\n'
  ]
  for (const md of CASES)
    it(JSON.stringify(md), () => {
      const { lute, ir } = open(md)
      expect(lute.VditorIRDOM2Md(ir)).toBe(md)
    })
})

describe('改了一项：勾选框后面一个空格，别的项照原文', () => {
  it('在一项最后打一个字（和报的问题一样）', () => {
    const { lute, ir } = open('- [ ] task one\n- [ ] task two\n')
    const typed = type(lute, ir, 'task one', 'Z')
    expect(typed).toBe(`${L}${TASK} task oneZ</li>${TASK} task two</li></ul>`)
    expect(lute.VditorIRDOM2Md(typed)).toBe('- [ ] task oneZ\n- [ ] task two\n')
  })

  it('打了很多次字（每次 Vditor 都重画整个列表）、保存了几次：不会越来越多空格', () => {
    const { lute, ir } = open('- [ ] task one\n- [x] task two\n')
    let now = ir
    let text = 'task one'
    for (const ch of 'abcdef') {
      now = type(lute, now, text, ch)
      text += ch
      lute.VditorIRDOM2Md(now)
    }
    expect(lute.VditorIRDOM2Md(now)).toBe('- [ ] task oneabcdef\n- [x] task two\n')
    // 存下来再打开、再改
    const saved = lute.VditorIRDOM2Md(now)
    const again = open(saved)
    expect(again.lute.VditorIRDOM2Md(type(again.lute, again.ir, 'task two', 'g'))).toBe('- [ ] task oneabcdef\n- [x] task twog\n')
  })

  it('打了勾的照原文的 x / X；改了字的照原文里多数的写法', () => {
    const lower = open('- [x] alpha\n- [ ] beta\n- [x] gamma\n')
    expect(lower.lute.VditorIRDOM2Md(type(lower.lute, lower.ir, 'beta', 'Z'))).toBe('- [x] alpha\n- [ ] betaZ\n- [x] gamma\n')
    expect(lower.lute.VditorIRDOM2Md(type(lower.lute, lower.ir, 'gamma', 'Z'))).toBe('- [x] alpha\n- [ ] beta\n- [x] gammaZ\n')
    const upper = open('- [X] alpha\n- [X] beta\n- [x] gamma\n')
    expect(upper.lute.VditorIRDOM2Md(type(upper.lute, upper.ir, 'alpha', 'Z'))).toBe('- [X] alphaZ\n- [X] beta\n- [x] gamma\n')
  })

  it('编号的、套着的、引用里的、松散的列表', () => {
    const ordered = open('1. [x] first\n2. [ ] second\n')
    expect(ordered.lute.VditorIRDOM2Md(type(ordered.lute, ordered.ir, 'second', 'Z'))).toBe('1. [x] first\n2. [ ] secondZ\n')
    const nested = open('- [ ] top\n  - [x] nested\n    - [ ] deeper\n- [ ] last\n')
    expect(nested.lute.VditorIRDOM2Md(type(nested.lute, nested.ir, 'deeper', 'Z'))).toBe('- [ ] top\n  - [x] nested\n    - [ ] deeperZ\n- [ ] last\n')
    const quote = open('> - [x] quoted\n> - [ ] second\n')
    expect(quote.lute.VditorIRDOM2Md(type(quote.lute, quote.ir, 'second', 'Z'))).toBe('> - [x] quoted\n> - [ ] secondZ\n')
    // 松散的列表（项和项之间空一行）：Lute 转出来是紧凑的（别的列表也这样，不是任务的事），勾选框后面也是一个空格
    const loose = open('- [ ] alpha\n\n- [x] beta\n')
    expect(loose.lute.VditorIRDOM2Md(type(loose.lute, loose.ir, 'alpha', 'Z'))).toBe('- [ ] alphaZ\n- [x] beta\n')
  })

  it('开头是行内代码、加粗、公式、链接的项', () => {
    const md = '- [ ] `code` x\n- [ ] **bold** x\n- [ ] $x^2$ x\n- [ ] [link](https://example.com) x\n'
    const { lute, ir } = open(md)
    for (const lead of ['code', 'bold', 'x^2', 'link']) {
      // 每一项最后的「 x」：在它前面的那一项里找
      const at = ir.indexOf(lead)
      const end = ir.indexOf(' x</li>', at)
      const typed = browser(lute.SpinVditorIRDOM(`${ir.slice(0, end)} xZ<wbr>${ir.slice(end + 2)}`).replace('<wbr>', ''))
      const line = md.split('\n').find((l) => l.includes(lead))!
      expect(lute.VditorIRDOM2Md(typed), lead).toBe(md.replace(line, `${line}Z`))
    }
  })

  it('原文里两个空格的项：没改的照原文，改了的一个空格', () => {
    const { lute, ir } = open('- [ ]  old one\n- [ ]  old two\n')
    expect(lute.VditorIRDOM2Md(type(lute, ir, 'old one', 'Z'))).toBe('- [ ] old oneZ\n- [ ]  old two\n')
  })

  it('⇧↵ 在任务项里换行（editorKeys.ts 插入的 <br>）：存成行尾两个空格，下一行开头没有多的空格', () => {
    const { lute, ir } = open('- [ ] task one\n- [ ] task two\n')
    expect(lute.VditorIRDOM2Md(ir.replace('task one', 'task<br>Xone'))).toBe('- [ ] task  \n  Xone\n- [ ] task two\n')
    // 重画以后也一样；原有的反斜杠硬换行照原文
    const back = open('- [x] first\\\n  second\n- [ ] other\n')
    const spun = type(back.lute, back.ir, 'other', 'Z')
    expect(back.lute.VditorIRDOM2Md(spun)).toBe('- [x] first\\\n  second\n- [ ] otherZ\n')
    expect(back.lute.VditorIRDOM2Md(type(back.lute, spun, 'second', 'Y'))).toBe('- [x] first  \n  secondY\n- [ ] otherZ\n')
  })
})

describe('打勾、取消打勾', () => {
  const tick = (ir: string, text: string, on: boolean): string => {
    const at = ir.indexOf(text)
    const box = ir.lastIndexOf('<input', at)
    const end = ir.indexOf('>', box) + 1
    return ir.slice(0, box) + (on ? '<input type="checkbox" checked="checked">' : '<input type="checkbox">') + ir.slice(end)
  }

  it('打勾存成 [x]，取消存成 [ ]，都是一个空格；只有这一项变了', () => {
    const { lute, ir } = open('- [ ] task one\n- [x] task two\n- [ ] task three\n')
    const ticked = tick(ir, 'task one', true)
    expect(lute.VditorIRDOM2Md(ticked)).toBe('- [x] task one\n- [x] task two\n- [ ] task three\n')
    const unticked = tick(ticked, 'task two', false)
    expect(lute.VditorIRDOM2Md(unticked)).toBe('- [x] task one\n- [ ] task two\n- [ ] task three\n')
    expect(lute.VditorIRDOM2Md(tick(unticked, 'task one', false))).toBe('- [ ] task one\n- [ ] task two\n- [ ] task three\n')
  })

  it('原文用大写的 X：打勾也写 X；取消再打上回到原文的写法', () => {
    const { lute, ir } = open('- [X] alpha\n- [ ] beta\n')
    expect(lute.VditorIRDOM2Md(tick(ir, 'beta', true))).toBe('- [X] alpha\n- [X] beta\n')
    expect(lute.VditorIRDOM2Md(tick(tick(ir, 'alpha', false), 'alpha', true))).toBe('- [X] alpha\n- [ ] beta\n')
  })
})

describe('空的任务项', () => {
  it('在任务最后按回车新建的（Vditor 插入的勾选框 + 空格）：存成「- [ ] 」，再打开、改了别的项也不变', () => {
    const { lute, ir } = open('- [ ] alpha\n')
    const added = ir.replace('</li></ul>', `</li><li class="vditor-task" data-marker="-"><input type="checkbox"> </li></ul>`)
    expect(lute.VditorIRDOM2Md(added)).toBe('- [ ] alpha\n- [ ] \n')
    // 没有空格的（删掉了）也一样
    expect(lute.VditorIRDOM2Md(added.replace('<input type="checkbox"> </li>', '<input type="checkbox"></li>'))).toBe('- [ ] alpha\n- [ ] \n')
    const again = open('- [ ] alpha\n- [ ] \n')
    expect(again.lute.VditorIRDOM2Md(type(again.lute, again.ir, 'alpha', 'Z'))).toBe('- [ ] alphaZ\n- [ ] \n')
  })

  it('原文里只有 [ ] 的项（后面没有空格的、有子列表的）：改了别的项也照原文', () => {
    const { lute, ir } = open('- [ ] alpha\n- [ ]\n- [x]\n  - sub\n')
    expect(lute.VditorIRDOM2Md(type(lute, ir, 'alpha', 'Z'))).toBe('- [ ] alphaZ\n- [ ]\n- [x]\n  - sub\n')
  })
})

describe('别的不动', () => {
  it('普通列表项开头的空格、代码块和表格里像任务的字、HTML 块里的勾选框：标记前后一样', () => {
    for (const html of [
      `${L}<li data-marker="-">  开头两个空格</li></ul>`,
      '<div data-block="0" data-type="code-block" class="vditor-ir__node"><pre class="vditor-ir__marker--pre"><code>- [ ]  x\n</code></pre></div>',
      '<table data-block="0" data-type="table"><thead><tr><th>[ ]</th></tr></thead><tbody><tr><td>[x]</td></tr></tbody></table>',
      `${L}<li data-marker="-">[ ] 后面有字</li></ul>`
    ])
      expect(markTasks(html), html).toBe(html)
  })

  it('没有任务的文件、代码块里的「- [x]  两个空格」：转出来和 Lute 原来的一样', () => {
    const md = '```md\n- [x]  代码里的\n- [ ]  两个空格\n```\n\n| [ ] | [x] |\n| --- | --- |\n| a | b |\n\n<ul><li><input type="checkbox" checked> HTML 里的</li></ul>\n\n- 普通\n- 列表\n'
    const plain = newLute()
    const { lute, ir } = open(md)
    expect(lute.VditorIRDOM2Md(ir)).toBe(plain.VditorIRDOM2Md(ir))
  })

  it('文档里本来就有标记用的字（私用区 U+E001）时退回 Lute 原来的写法，那个字不会被删掉', () => {
    const { lute, ir } = open('- [ ] \uE001奇怪的字\n')
    expect(lute.VditorIRDOM2Md(ir)).toBe('- [ ]  \uE001奇怪的字\n')
  })

  it('restoreTasks：没有标记的原样；原文里的任务按字找，字一样的按先后都记下，代码块里的不算', () => {
    expect(restoreTasks('- [X]  x\n', sourceTasks('- [x] x\n'))).toBe('- [X]  x\n')
    const tasks = sourceTasks('- [x] a\n> 1. [X]\tb  \n- [ ]c\n- [ ]  a\n```\n- [ ] a\n')
    expect([...tasks]).toEqual([
      ['a', [{ mark: 'x', gap: ' ' }, { mark: ' ', gap: '  ' }]],
      ['b', [{ mark: 'X', gap: '\t' }]]
    ])
    // ``` / ~~~ 的代码块（列表、引用里的也算；结束的要一样的字、不比开始的短）里的不算，后面的照常算
    const fenced = sourceTasks('- [ ] a\n~~~\n- [x] a\n```\n- [X] a\n~~~~\n- [ ]  a\n- ````md\n  - [x] b\n  ```\n  ````\n> ```\n> - [X] b\n> ```\n- [x] b\n')
    expect([...fenced]).toEqual([
      ['a', [{ mark: ' ', gap: ' ' }, { mark: ' ', gap: '  ' }]],
      ['b', [{ mark: 'x', gap: ' ' }]]
    ])
  })
})

describe('勾选框后面紧接着标题等块的项（「- [ ] # 第一题」）', () => {
  it('Lute 画成勾选框后面跟着标题：不标记号（标了的话标题跑到下一行），Lute 原来就写成一个空格；改了、打勾别的项也照原文', () => {
    for (const level of ['#', '##', '######']) {
      const md = `- [ ] ${level} 第一题\n- [ ] other\n`
      const { lute, ir } = open(md)
      expect(ir).toContain('<li data-marker="-"><input type="checkbox"> <h')
      expect(lute.VditorIRDOM2Md(ir), level).toBe(md)
      expect(lute.VditorIRDOM2Md(type(lute, ir, 'other', 'Z')), level).toBe(`- [ ] ${level} 第一题\n- [ ] otherZ\n`)
      const at = ir.indexOf(' other')
      const box = ir.lastIndexOf('<input', at)
      expect(lute.VditorIRDOM2Md(`${ir.slice(0, box)}<input type="checkbox" checked="checked">${ir.slice(ir.indexOf('>', box) + 1)}`), level).toBe(
        `- [ ] ${level} 第一题\n- [x] other\n`
      )
      // 给这一项打勾：Lute 原来的写法（大写的 X），还在一行上
      const first = ir.indexOf('<input')
      expect(lute.VditorIRDOM2Md(`${ir.slice(0, first)}<input type="checkbox" checked="checked">${ir.slice(ir.indexOf('>', first) + 1)}`), level).toBe(
        `- [X] ${level} 第一题\n- [ ] other\n`
      )
    }
  })

  it('勾选框后面（空格、光标后面）是标题、子列表、引用、代码块、公式块、HTML 块、表格的不标；段落照常标（工具栏把松散列表切换成任务列表时是 <input> <p>）', () => {
    for (const block of ['<h1 data-block="0">', '<h6>', '<ul data-block="0">', '<ol>', '<blockquote>', '<div data-type="code-block">', '<pre>', '<table>'])
      for (const between of [' ', '', '&nbsp;', '<wbr> ', ' <wbr>']) {
        const html = `<ul><li data-marker="-"><input type="checkbox">${between}${block}x</li></ul>`
        expect(markTasks(html), html).toBe(html)
      }
    const { lute, ir } = open('- alpha\n\n- beta\n')
    const toggled = ir.replace(/<li data-marker="-">/g, '<li data-marker="-" class="vditor-task"><input type="checkbox"> ')
    expect(toggled).toContain('<input type="checkbox"> <p data-block="0">alpha</p>')
    expect(markTasks(toggled)).not.toBe(toggled)
    expect(lute.VditorIRDOM2Md(toggled)).toBe('- [ ] alpha\n- [ ] beta\n')
  })
})

describe('代码块里像任务的行（如教任务列表写法的 README）', () => {
  it('不算原文的任务项：没改的项不照代码块里的空格、x / X', () => {
    const md = '```md\n- [ ]  code\n- [X] done\n```\n\n- [ ] code\n- [x] done\n- [ ] edit\n'
    const { lute, ir } = open(md)
    expect(lute.VditorIRDOM2Md(type(lute, ir, ' edit', 'Z'))).toBe(md.replace('- [ ] edit', '- [ ] editZ'))
  })

  it('打了勾的照原文里多数的写法时也不算代码块里的', () => {
    const md = '```md\n- [X] a\n- [X] b\n- [X] c\n```\n\n- [x] a\n- [x] b\n- [ ] other\n'
    const { lute, ir } = open(md)
    const at = ir.indexOf(' other')
    const box = ir.lastIndexOf('<input', at)
    const ticked = `${ir.slice(0, box)}<input type="checkbox" checked="checked">${ir.slice(ir.indexOf('>', box) + 1)}`
    expect(lute.VditorIRDOM2Md(ticked)).toBe(md.replace('- [ ] other', '- [x] other'))
  })
})

describe('字一样的项（「同上」、空的任务项）', () => {
  const tick = (ir: string, nth: number, on: boolean): string => {
    let box = -1
    for (let k = 0; k <= nth; k++) box = ir.indexOf('<input', box + 1)
    return ir.slice(0, box) + (on ? '<input type="checkbox" checked="checked">' : '<input type="checkbox">') + ir.slice(ir.indexOf('>', box) + 1)
  }

  it('改了别的项：字一样的项一项对一项照原文（x / X、空格不串到别的项上）', () => {
    for (const md of ['- [X] same\n- [x] same\n- [ ] edit\n', '- [ ]  dup\n\n---\n\n- [ ] dup\n- [ ] edit\n', '- [ ] \n- [x]\n- [ ] edit\n', '- [x]\n- [ ] \n- [ ] edit\n']) {
      const { lute, ir } = open(md)
      expect(lute.VditorIRDOM2Md(type(lute, ir, 'edit', 'Z')), md).toBe(md.replace('edit', 'editZ'))
    }
  })

  it('给其中一项打勾、取消打勾：别的项照原文', () => {
    const gap = open('- [ ]  同上\n- [x] 同上\n')
    expect(gap.lute.VditorIRDOM2Md(tick(gap.ir, 0, true))).toBe('- [x]  同上\n- [x] 同上\n')
    expect(gap.lute.VditorIRDOM2Md(tick(gap.ir, 1, false))).toBe('- [ ]  同上\n- [ ] 同上\n')
    const three = open('- [ ] a\n- [x] a\n- [X] a\n')
    expect(three.lute.VditorIRDOM2Md(tick(three.ir, 0, true))).toBe('- [x] a\n- [x] a\n- [X] a\n')
    expect(three.lute.VditorIRDOM2Md(tick(three.ir, 1, false))).toBe('- [ ] a\n- [ ] a\n- [X] a\n')
  })

  it('删了其中一项：剩下的找勾没勾一样的那一项', () => {
    const { lute, ir } = open('- [x] same\n- [ ]  same\n- [ ] other\n')
    const first = ir.indexOf('<li')
    expect(lute.VditorIRDOM2Md(ir.slice(0, first) + ir.slice(ir.indexOf('</li>', first) + 5))).toBe('- [ ]  same\n- [ ] other\n')
  })

  it('原文里有只有 [ ] 的项时回车新建的空任务项：新的「- [ ] 」，原来的照原文', () => {
    const { lute, ir } = open('- [ ] a\n- [ ]\n')
    const added = '<li class="vditor-task" data-marker="-"><input type="checkbox"> </li>'
    expect(lute.VditorIRDOM2Md(ir.replace('</li></ul>', `</li>${added}</ul>`))).toBe('- [ ] a\n- [ ]\n- [ ] \n')
    expect(lute.VditorIRDOM2Md(ir.replace(' a</li>', ` a</li>${added}`))).toBe('- [ ] a\n- [ ] \n- [ ]\n')
  })
})

describe('保存（keepSourceBlocks）：只有改了的那一行变了', () => {
  const DOC = '# 作业\n\n| a | bbbb |\n|---|---|\n| 1 | 2 |\n\n任务：\n\n- [x] 做完的\n- [ ] 没做完的\n  - [ ] 套着的 `code`\n\n```md\n- [x]  代码里的\n```\n\n最后一段\n'

  function openSave(md: string): { lute: LuteEngine; ir: string; save: (html: string) => string } {
    const { lute, ir } = open(md)
    const held = holdDollars(lute)
    const save = keepSourceBlocks(lute, md, ir)
    return { lute, ir, save: (html) => save(closeDollarLines(html, held.spin)) }
  }

  it('没改、改了别的段落：任务列表一个字节都不变', () => {
    const { ir, save } = openSave(DOC)
    expect(save(ir)).toBe(DOC)
    expect(save(ir.replace('最后一段', '最后一段改'))).toBe(DOC.replace('最后一段', '最后一段改'))
  })

  it('在任务项里打字、打勾：只有这一行变了', () => {
    const { lute, ir, save } = openSave(DOC)
    expect(save(type(lute, ir, '没做完的', 'Z'))).toBe(DOC.replace('没做完的', '没做完的Z'))
    expect(save(type(lute, ir, '套着的 ', 'Y'))).toBe(DOC.replace('套着的 ', '套着的 Y'))
    const at = ir.indexOf('没做完的')
    const box = ir.lastIndexOf('<input', at)
    const ticked = ir.slice(0, box) + '<input type="checkbox" checked="checked">' + ir.slice(ir.indexOf('>', box) + 1)
    expect(save(ticked)).toBe(DOC.replace('- [ ] 没做完的', '- [x] 没做完的'))
  })

  it('勾选框后面是标题的列表、字一样的项、代码块里像任务的行：改了别的项只有这一行变了', () => {
    const md = '# 作业\n\n- [ ] # 第一题\n- [X] 同上\n- [x] 同上\n- [ ]  旧的\n- [ ] 改这项\n\n```md\n- [X]  同上\n```\n'
    const { lute, ir, save } = openSave(md)
    expect(save(type(lute, ir, '改这项', 'Z'))).toBe(md.replace('改这项', '改这项Z'))
  })

  it('任务项里行首打的 $$（markdownDollars.ts）：按空公式块存，勾选框后面一个空格', () => {
    const { ir, save } = openSave('- [ ] alpha\n- [ ] beta\n')
    const held = ir.replace(`${TASK} beta</li>`, () => `<li ${PENDING}="" data-marker="-" class="vditor-task"><input type="checkbox"> $$</li>`)
    expect(save(held)).toBe('- [ ] alpha\n- [ ] \n  $$\n\n\n  $$\n')
  })
})
