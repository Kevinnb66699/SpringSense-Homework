// 只重写改了的块（markdownBlocks.ts）：用应用里同一个 Lute（Vditor 自带），和编辑器一样先换上保留硬换行的函数（markdownBreaks.ts）。
// 打开一个有 YAML 头、硬换行、表格、指向中文文件名的链接、嵌套列表和列表里的代码、任务列表、公式、引用的文件，
// 改一段 / 改表格、列表、任务、公式 / 删一段 / 加一段：保存出来的只有那一块变了（按 Lute 的格式写），别的块一个字节都不变
import { beforeAll, describe, expect, it } from 'vitest'
import { replaceOnce } from '@shared/aiFix'
import { keepSourceBlocks, sourceChunks, topBlocks, type SourceBlocks } from '../../src/renderer/src/components/workspace/markdownBlocks'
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

/** 编辑器打开 md（浏览器的 innerHTML 把 <br /> 写成 <br>）：返回 Lute、编辑区的 HTML 和取内容的函数 */
function open(md: string): { lute: LuteEngine; ir: string; save: SourceBlocks } {
  const lute = newLute()
  keepHardBreaks(lute, md)
  const ir = lute.Md2VditorIRDOM(md).replace(/<br \/>/g, '<br>')
  return { lute, ir, save: keepSourceBlocks(lute, md, ir) }
}

/** 编辑区里第一个含 has 的顶层块换成 change 的结果（空字符串：删掉） */
function edit(ir: string, has: string, change: (block: string) => string): string {
  const blocks = topBlocks(ir)
  const k = blocks.findIndex((b) => b.includes(has))
  if (k < 0) throw new Error(`找不到 ${has}`)
  return blocks.map((b, i) => (i === k ? change(b) : b)).join('')
}

/** Lute 再读一遍，转出每一块：保存的内容再打开是什么 */
function reopen(lute: LuteEngine, md: string): string[] {
  return topBlocks(lute.Md2VditorIRDOM(md)).map((b) => lute.VditorIRDOM2Md(b).trim())
}

const TABLE = '| 题号 | 答案 | 分数 |\n|---|---|---|\n| 1 | $x^2$ | 5 |\n| 2 | [链式法则](链式法则.md) | 10 |'
const LIST = '- 第一层\n    - 第二层（四个空格缩进）\n\n        ```python\n        print("列表里的代码")\n        ```\n- 第一层的第二项'
const TASKS = '- [ ] 没做完的任务\n- [x] 做完的任务'
const DOC = `---
title: 作业 3
---

# 第三次作业

说明段落，第一行
第二行（两个空格的硬换行）\\
第三行（反斜杠）

${TABLE}

参考：[链式法则](链式法则.md)、[导数](../笔记/导数.md)

${LIST}

任务：

${TASKS}

1. 第一步
2. 第二步

$$
\\int_0^1 x\\,dx = \\frac{1}{2}
$$

$$E = mc^2$$

> 引用
> 第二行

最后一段。
`
// Lute 转出的链式法则.md
const ENCODED = '%E9%93%BE%E5%BC%8F%E6%B3%95%E5%88%99.md'

describe('Lute 本身（为什么要 markdownBlocks）', () => {
  it('不改内容转回 Markdown 也改了格式：表格重新对齐、中文链接被百分号编码、列表缩进、任务列表多空格、公式换行、YAML 头后面的空行', () => {
    const { lute, ir } = open(DOC)
    const md = lute.VditorIRDOM2Md(ir)
    expect(md).not.toBe(DOC)
    expect(md).toContain('---\n# 第三次作业')
    expect(md).toContain('| 题号 | 答案                                                | 分数 |')
    expect(md).toContain(`[链式法则](${ENCODED})、[导数](../%E7%AC%94%E8%AE%B0/%E5%AF%BC%E6%95%B0.md)`)
    expect(md).toContain('- 第一层\n  - 第二层（四个空格缩进）\n\n    ```python')
    expect(md).toContain('- [ ]  没做完的任务\n- [X]  做完的任务')
    expect(md).toContain('$$\nE = mc^2\n$$')
  })
})

describe('打开再取内容：原样不变', () => {
  it('没改', () => {
    const { ir, save } = open(DOC)
    expect(save(ir)).toBe(DOC)
  })

  it('改了又改回来', () => {
    const { ir, save } = open(DOC)
    expect(save(edit(ir, '最后一段', (b) => b.replace('最后一段', '最后一段改')))).not.toBe(DOC)
    expect(save(ir)).toBe(DOC)
  })

  it('不走「没改」的捷径时一块一块拼出来也一样', () => {
    const { lute, ir } = open(DOC)
    expect(keepSourceBlocks(lute, DOC, '<p data-block="0">别的</p>')(ir)).toBe(DOC)
  })

  it('文件结尾没有换行、有几个空行，开头有空行', () => {
    for (const md of ['段一\n\n段二', '段一\n\n段二\n\n\n', '\n\n段一\n\n段二\n']) {
      const { lute, ir } = open(md)
      expect(keepSourceBlocks(lute, md, '<p data-block="0">别的</p>')(ir)).toBe(md)
    }
  })
})

describe('改了一段：只有这一段变了', () => {
  it('最后一段、中间的段落', () => {
    const { ir, save } = open(DOC)
    expect(save(edit(ir, '最后一段', (b) => b.replace('最后一段', '最后一段，加了字')))).toBe(DOC.replace('最后一段', '最后一段，加了字'))
    expect(save(edit(ir, '任务：', (b) => b.replace('任务', '任务（改）')))).toBe(DOC.replace('任务：', '任务（改）：'))
  })

  it('有硬换行的这一段：没改的行照原样（反斜杠还是反斜杠）', () => {
    const { ir, save } = open(DOC)
    expect(save(edit(ir, '说明段落', (b) => b.replace('说明段落', '说明段落（改）')))).toBe(DOC.replace('说明段落', '说明段落（改）'))
  })

  it('⇧↵ 在这一段里插入的换行存成两个空格', () => {
    const { ir, save } = open(DOC)
    expect(save(edit(ir, '最后一段', (b) => b.replace('最后一段。', '最后一段。<br>新的一行')))).toBe(DOC.replace('最后一段。', '最后一段。  \n新的一行'))
  })

  it('改了的这一段按 Lute 的写（链接被编码），表格里同样的链接不变', () => {
    const { ir, save } = open(DOC)
    const out = save(edit(ir, '参考：', (b) => b.replace('参考：', '参考（改）：')))
    expect(out).toBe(DOC.replace('参考：[链式法则](链式法则.md)、[导数](../笔记/导数.md)', `参考（改）：[链式法则](${ENCODED})、[导数](../%E7%AC%94%E8%AE%B0/%E5%AF%BC%E6%95%B0.md)`))
    expect(out).toContain(TABLE)
  })
})

describe('改了别的块：只有这一块变了（按 Lute 的格式写）', () => {
  it('表格的一格：整张表重新对齐，前后的空行照原文', () => {
    const { ir, save } = open(DOC)
    const table = [
      '| 题号 | 答案                                                | 分数 |',
      '| ---- | --------------------------------------------------- | ---- |',
      '| 1    | $x^2$                                               | 6    |',
      `| 2    | [链式法则](${ENCODED}) | 10   |`
    ].join('\n')
    expect(save(edit(ir, '题号', (b) => b.replace('<td>5</td>', '<td>6</td>')))).toBe(DOC.replace(TABLE, table))
  })

  it('嵌套列表、列表里的代码：这个列表按 Lute 的缩进', () => {
    const { ir, save } = open(DOC)
    const list = '- 第一层\n  - 第二层（四个空格缩进）\n\n    ```python\n    print("列表里的代码")\n    ```\n- 第一层的第二项（改）'
    expect(save(edit(ir, '第一层的第二项', (b) => b.replace('第一层的第二项', '第一层的第二项（改）')))).toBe(DOC.replace(LIST, list))
  })

  it('勾上任务', () => {
    const { ir, save } = open(DOC)
    expect(save(edit(ir, '没做完的任务', (b) => b.replace('<input type="checkbox" />', '<input checked="" type="checkbox" />')))).toBe(
      DOC.replace(TASKS, '- [X]  没做完的任务\n- [X]  做完的任务')
    )
  })

  it('公式', () => {
    const { ir, save } = open(DOC)
    expect(save(edit(ir, 'E = mc^2', (b) => b.replace(/E = mc\^2/g, 'E = mc^3')))).toBe(DOC.replace('$$E = mc^2$$', () => '$$\nE = mc^3\n$$'))
  })
})

describe('删掉、加上块', () => {
  it('删掉一段：连同后面的空行', () => {
    const { ir, save } = open(DOC)
    expect(save(edit(ir, '任务：', () => ''))).toBe(DOC.replace('任务：\n\n', ''))
    expect(save(edit(ir, '最后一段', () => ''))).toBe(DOC.replace('\n\n最后一段。', ''))
    expect(save(edit(ir, '第三次作业', () => ''))).toBe(DOC.replace('# 第三次作业\n\n', ''))
  })

  it('加一段：空行照旁边的', () => {
    const { ir, save } = open(DOC)
    const add = (has: string): string => save(edit(ir, has, (b) => b + '<p data-block="0">新的一段</p>'))
    expect(add('第三次作业')).toBe(DOC.replace('# 第三次作业\n\n', '# 第三次作业\n\n新的一段\n\n'))
    expect(add('最后一段')).toBe(DOC.replace('最后一段。\n', '最后一段。\n\n新的一段\n'))
  })

  it('原文两块之间没有空行（标题紧接着段落）：加的段落前后用 Lute 的空行', () => {
    const md = '# 标题\n正文\n'
    const { ir, save } = open(md)
    expect(save(edit(ir, '标题', (b) => b + '<p data-block="0">新的一段</p>'))).toBe('# 标题\n\n新的一段\n\n正文\n')
    expect(save(edit(ir, '正文', (b) => b.replace('正文', '正文改')))).toBe('# 标题\n正文改\n')
  })
})

describe('同样的块有几处、Lute 单独转和在整篇里转得不一样', () => {
  it('两张一样的表格写法不同：改了别处，两张表都照原文', () => {
    const md = '答：\n\n| a | b |\n|-|-|\n| 1 | 2 |\n\n答：\n\n|a|b|\n|---|---|\n|1|2|\n\n结尾\n'
    const { ir, save } = open(md)
    expect(save(edit(ir, '结尾', (b) => b.replace('结尾', '结尾改')))).toBe(md.replace('结尾', '结尾改'))
    // 删掉第一处「答：」
    expect(save(edit(ir, '答：', () => ''))).toBe(md.replace('答：\n\n', ''))
  })

  it('列表项里代码块后面接着字：整篇里 Lute 在代码块后面多空一行，改了别的段落这个列表不变', () => {
    const md = '说明\n\n* 第一项\n* 第二项：\n  ```text\n  伪代码\n  ```\n  请写出来。\n\n结尾\n'
    const { lute, ir, save } = open(md)
    expect(lute.VditorIRDOM2Md(ir)).toContain('  ```\n\n  请写出来。')
    expect(save(edit(ir, '结尾', (b) => b.replace('结尾', '结尾改')))).toBe(md.replace('结尾', '结尾改'))
    expect(save(edit(ir, '说明', (b) => b.replace('说明', '说明改')))).toBe(md.replace('说明', '说明改'))
  })
})

describe('Windows 上写的文件（\\r\\n 换行）', () => {
  it('改了的块、加的块也用 \\r\\n，别的块照原文', () => {
    const md = '# 标题\r\n\r\n| a | b |\r\n|-|-|\r\n| 1 | 2 |\r\n\r\n段落一  \r\n第二行\r\n\r\n- x\r\n    - y\r\n\r\n最后\r\n'
    const { ir, save } = open(md)
    expect(save(ir)).toBe(md)
    expect(save(edit(ir, '最后', (b) => b.replace('最后', '最后改')))).toBe(md.replace('最后', '最后改'))
    expect(save(edit(ir, '>b<', (b) => b.replace('<td>2</td>', '<td>3</td>')))).toBe(md.replace('| a | b |\r\n|-|-|\r\n| 1 | 2 |', '| a | b |\r\n| - | - |\r\n| 1 | 3 |'))
    expect(save(edit(ir, '标题', (b) => b + '<p data-block="0">新的</p>'))).toBe(md.replace('# 标题\r\n\r\n', '# 标题\r\n\r\n新的\r\n\r\n'))
  })
})

describe('拼出来的意思变了：退回 Lute 的写法，内容不丢', () => {
  it('段落改成了列表，下面原来缩进的段落会被并进列表：整篇用 Lute 的', () => {
    const md = '段落一\n\n  缩进的段落二\n'
    const { lute, ir, save } = open(md)
    const html = edit(ir, '段落一', () => '<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-">段落一</li></ul>')
    const out = save(html)
    expect(out).toBe(lute.VditorIRDOM2Md(html))
    expect(reopen(lute, out)).toEqual(['- 段落一', '缩进的段落二'])
  })

  it('删掉了两个列表中间的段落（两个列表连成一个，以前保存的也是这样）：只有那一段没了', () => {
    const md = '- a\n- b\n\n中间\n\n- c\n- d\n\n结尾\n'
    const { lute, ir, save } = open(md)
    const out = save(edit(ir, '中间', () => ''))
    expect(out).toBe('- a\n- b\n\n- c\n- d\n\n结尾\n')
    expect(reopen(lute, out)).toEqual(reopen(lute, lute.VditorIRDOM2Md(edit(ir, '中间', () => ''))))
  })
})

describe('原文里每一块的位置（sourceChunks）', () => {
  const chunks = (md: string): string[] => {
    const lute = newLute()
    const blocks = topBlocks(lute.Md2VditorIRDOM(md))
    const spans = sourceChunks(
      lute,
      md,
      blocks,
      blocks.map((b) => lute.VditorIRDOM2Md(b).trim().split('\n').length)
    )
    expect(spans).toHaveLength(blocks.length)
    return spans.map((s) => md.slice(s.start, s.end))
  }

  it('YAML 头、分隔线（不当成 YAML 头）、两行的标题、标题紧接着段落、松散列表、里面有空行的代码块、缩进的代码', () => {
    expect(chunks('---\na: 1\n---\n\n段落\n\n---\n\n后面\n')).toEqual(['---\na: 1\n---', '段落', '---', '后面'])
    expect(chunks('标题\n===\n# 一级\n正文\n- 列表\n')).toEqual(['标题\n===', '# 一级', '正文', '- 列表'])
    expect(chunks('- a\n\n- b\n\n\n- c\n\n```\nx\n\n\ny\n```\n\n    缩进的\n\n    代码\n')).toEqual(['- a\n\n- b\n\n\n- c', '```\nx\n\n\ny\n```', '    缩进的\n\n    代码'])
  })

  it('标签不配对的 HTML 块（<details> 中间空了行、多出来的 </div>）、引用式链接、同样的标题', () => {
    expect(chunks('<details>\n<summary>s</summary>\n\n正文\n\n</details>\n\n<div>\n</div>\n</div>\n\n后面\n')).toEqual([
      '<details>\n<summary>s</summary>',
      '正文',
      '</details>',
      '<div>\n</div>\n</div>',
      '后面'
    ])
    expect(chunks('见 [链接][x]。\n\n[x]: https://example.com\n\n## 题\n\n## 题\n')).toEqual(['见 [链接][x]。', '[x]: https://example.com', '## 题', '## 题'])
  })

  it('预览被过滤过的 HTML 块（onclick 去掉了、open 写成了 open=""）也不切错', () => {
    expect(chunks('前面\n\n<div onclick="x">\n</div>\n</div>\n\n<details open>\n<summary>s</summary>\n\n正文\n\n</details>\n</div>\n\n后面\n')).toEqual([
      '前面',
      '<div onclick="x">\n</div>\n</div>',
      '<details open>\n<summary>s</summary>',
      '正文',
      '</details>\n</div>',
      '后面'
    ])
  })

  it('脚注：编号跟着定义的先后，提示是定义的内容', () => {
    expect(chunks('段一[^1]\n\n[^1]: 注释\n\n段二[^2]和[^1]\n\n[^2]: 二\n')).toEqual(['段一[^1]', '[^1]: 注释', '段二[^2]和[^1]', '[^2]: 二'])
  })
})

describe('评审时找到的', () => {
  it('有脚注的文件：改了别的段落，脚注和别的块照原文', () => {
    const md = '段一[^1]\n\n[^1]: 注释\n\n段二\n\n段三\n'
    const { ir, save } = open(md)
    expect(save(edit(ir, '段三', (b) => b.replace('段三', '段三改')))).toBe(md.replace('段三', '段三改'))
  })

  it('有预览被过滤过的 HTML 块：后面没改的表格照原文', () => {
    const md = '前面\n\n<div onclick="x">\n</div>\n</div>\n\n| a | b |\n|-|-|\n| 1 | 2 |\n\n后面\n'
    const { ir, save } = open(md)
    expect(save(edit(ir, '后面', (b) => b.replace('后面', '后面改')))).toBe(md.replace('后面', '后面改'))
  })

  it('\\r\\n 的文件有脚注：结尾的 \\r\\n 不变', () => {
    const md = '段落\r\n\r\n段一[^1]\r\n\r\n[^1]: 注释\r\n'
    const { ir, save } = open(md)
    expect(save(edit(ir, '段落', (b) => b.replace('段落', '段落改')))).toBe(md.replace('段落', '段落改'))
  })
})

describe('topBlocks', () => {
  it('Lute 画的 HTML 块预览里不配对的标签不影响分块', () => {
    const lute = newLute()
    expect(topBlocks(lute.Md2VditorIRDOM('<div class="x">\n  inner\n</div>\n</div>\n\nafter\n'))).toHaveLength(2)
    const blocks = topBlocks(lute.Md2VditorIRDOM('<template #a>\n  x\n\n</template>\n\nafter\n'))
    expect(blocks.map((b) => lute.VditorIRDOM2Md(b).trim())).toEqual(['<template #a>\nx', '</template>', 'after'])
  })

  it('浏览器的编辑区：元素之间的空白不算，字算一块，注释里的标签不算', () => {
    expect(topBlocks('<p>a</p>\n<hr>\n<!-- <div> -->x<ul><li>b</li></ul>')).toEqual(['<p>a</p>', '<hr>', '\n<!-- <div> -->x', '<ul><li>b</li></ul>'])
  })
})

describe('AI 订正「应用」之后（rebase）', () => {
  /** 和编辑器一样：在现在的内容里换掉一处，整篇重画，取内容改成按换好的原文对齐 */
  const apply = (lute: LuteEngine, save: SourceBlocks, html: string, find: string, replace: string): { text: string; ir: string } => {
    const text = replaceOnce(save(html), find, replace)
    if (text === null) throw new Error(`找不到 ${find}`)
    const ir = lute.Md2VditorIRDOM(text).replace(/<br \/>/g, '<br>')
    save.rebase(text, ir)
    return { text, ir }
  }

  it('老师写的表格里接连两处订正：取到的和订正后的一字不差（表格不重新对齐），后一处的原文还找得到；之后改别的块表格不动；撤销回去照那时的原文', () => {
    const md = '# 答案\n\n| 题号 | 答案 |\n|---|---|\n| 1 | 3 |\n| 2 | 5 |\n\n第一段。\n'
    const { lute, ir, save } = open(md)
    const one = apply(lute, save, ir, '| 1 | 3 |', '| 1 | 4 |')
    expect(save(one.ir)).toBe(md.replace('| 1 | 3 |', '| 1 | 4 |'))
    const two = apply(lute, save, one.ir, '| 2 | 5 |', '| 2 | 6 |')
    expect(save(two.ir)).toBe('# 答案\n\n| 题号 | 答案 |\n|---|---|\n| 1 | 4 |\n| 2 | 6 |\n\n第一段。\n')
    // 之后在别的段落里打字：只有那一段变了
    const typed = edit(two.ir, '第一段', (b) => b.replace('第一段。', '第一段。补'))
    expect(save(typed)).toBe('# 答案\n\n| 题号 | 答案 |\n|---|---|\n| 1 | 4 |\n| 2 | 6 |\n\n第一段。补\n')
    // ⌘Z 撤回订正：回到应用之前、打开时的样子
    expect(save(one.ir)).toBe(one.text)
    expect(save(ir)).toBe(md)
  })
})
