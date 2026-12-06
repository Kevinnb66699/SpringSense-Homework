// 源码 + 预览模式的工具条、按键对原文的改动（markdownSource.ts）：标题、加粗（光标在词里时加整个词）、链接、列表、公式、表格插的 Markdown 记号，改完之后的光标、选区；
// ⇧↵ 在段落、表格、标题、公式块里和即时渲染一样；粘贴的东西里有图片时存不存；\r\n 的文件在编辑器里是 \n、存回去还是 \r\n
import { describe, expect, it } from 'vitest'
import {
  BOLD_ACROSS_TIP,
  boldEdit,
  BREAK_ACROSS_TIP,
  breakEdit,
  CELL_BREAK,
  eolOf,
  fromLf,
  HARD_BREAK,
  HEADING_BREAK_TIP,
  headingEdit,
  imageMarkdown,
  LINK_ACROSS_TIP,
  linkEdit,
  listEdit,
  mathBlockOf,
  mathEdit,
  pastesImages,
  replaceEdit,
  tableEdit,
  toLf,
  type BreakPlace,
  type SourceEdit
} from '../../src/renderer/src/components/workspace/markdownSource'
import { PUNCT_ONLY_TIP } from '../../src/renderer/src/components/workspace/markdownEmphasis'

/** 改完的原文，选区用 [ 和 ]（光标那头）标出来 */
function run(doc: string, edit: SourceEdit | { tip: string } | null): string {
  if (!edit) return 'null'
  if ('tip' in edit) return `tip: ${edit.tip}`
  const out = doc.slice(0, edit.from) + edit.insert + doc.slice(edit.to)
  const a = Math.min(edit.anchor, edit.head)
  const b = Math.max(edit.anchor, edit.head)
  return a === b ? out.slice(0, a) + '|' + out.slice(a) : out.slice(0, a) + '[' + out.slice(a, b) + ']' + out.slice(b)
}

/** 原文里的 | 是光标，[ ] 是选区（从 [ 拖到 ]） */
function at(marked: string): { doc: string; sel: { anchor: number; head: number } } {
  const caret = marked.indexOf('|')
  if (caret >= 0) return { doc: marked.replace('|', ''), sel: { anchor: caret, head: caret } }
  const a = marked.indexOf('[')
  const b = marked.indexOf(']') - 1
  return { doc: marked.replace('[', '').replace(']', ''), sel: { anchor: a, head: b } }
}

describe('标题', () => {
  it('段落变成标题，光标跟着字走', () => {
    const { doc, sel } = at('第一段\n\n第二|段\n')
    expect(run(doc, headingEdit(doc, sel, 2))).toBe('第一段\n\n## 第二|段\n')
  })
  it('换级别、去掉（正文）', () => {
    const { doc, sel } = at('### 小标|题\n')
    expect(run(doc, headingEdit(doc, sel, 1))).toBe('# 小标|题\n')
    expect(run(doc, headingEdit(doc, sel, null))).toBe('小标|题\n')
  })
  it('光标在 # 里面：放到新的 # 后面', () => {
    const { doc, sel } = at('#|# 标题')
    expect(run(doc, headingEdit(doc, sel, 3))).toBe('### |标题')
  })
  it('选了几行：每行都变，空行不动；选区停在下一行开头时不算那一行', () => {
    const { doc, sel } = at('[一\n\n二\n]三')
    expect(run(doc, headingEdit(doc, sel, 2))).toBe('[## 一\n\n## 二\n]三')
  })
  it('空行上：插入 # ', () => {
    const { doc, sel } = at('a\n|\nb')
    expect(run(doc, headingEdit(doc, sel, 2))).toBe('a\n## |\nb')
  })
  it('文件以空行开头、光标在最前面（⌘↑）：改的是第一行（不是到后面去）', () => {
    const { doc, sel } = at('|\n第一段\n')
    expect(run(doc, headingEdit(doc, sel, 1))).toBe('# |\n第一段\n')
    // 选区停在第二行开头：只算第一行
    const head = at('[\n]abc')
    expect(run(head.doc, headingEdit(head.doc, head.sel, 2))).toBe('[## \n]abc')
  })
})

describe('列表', () => {
  it('段落变成无序、有序（从 1 编号）、任务列表', () => {
    const { doc, sel } = at('[苹果\n香蕉]\n')
    expect(run(doc, listEdit(doc, sel, 'list'))).toBe('[- 苹果\n- 香蕉]\n')
    expect(run(doc, listEdit(doc, sel, 'ordered-list'))).toBe('[1. 苹果\n2. 香蕉]\n')
    expect(run(doc, listEdit(doc, sel, 'check'))).toBe('[- [ ] 苹果\n- [ ] 香蕉]\n')
  })
  it('已经是这种列表：去掉记号；别的列表换记号，缩进不变', () => {
    const { doc, sel } = at('- 一|\n')
    expect(run(doc, listEdit(doc, sel, 'list'))).toBe('一|\n')
    const nested = at('    - [x] 做|完')
    expect(run(nested.doc, listEdit(nested.doc, nested.sel, 'ordered-list'))).toBe('    1. 做|完')
    expect(run(nested.doc, listEdit(nested.doc, nested.sel, 'check'))).toBe('    做|完')
  })
  it('文件以空行开头、光标在最前面', () => {
    const { doc, sel } = at('|\n第一段\n')
    expect(run(doc, listEdit(doc, sel, 'list'))).toBe('- |\n第一段\n')
    const head = at('[\n]abc')
    expect(run(head.doc, listEdit(head.doc, head.sel, 'ordered-list'))).toBe('[1. \n]abc')
  })
})

describe('加粗', () => {
  it('包上 **，选中里面的字；选区两头的空格留在外面', () => {
    const { doc, sel } = at('这是 [重点 ]内容')
    expect(run(doc, boldEdit(doc, sel))).toBe('这是 **[重点]** 内容')
  })
  it('已经加粗的去掉（选中里面的字、或连 ** 一起选中）', () => {
    const a = at('**[重点]**')
    expect(run(a.doc, boldEdit(a.doc, a.sel))).toBe('[重点]')
    const b = at('[**重点**]')
    expect(run(b.doc, boldEdit(b.doc, b.sel))).toBe('[重点]')
  })
  it('没选中、光标在词的边上（空格、标点旁边）：插入 ****，光标在中间；再按一次去掉', () => {
    const { doc, sel } = at('一，|二')
    expect(run(doc, boldEdit(doc, sel))).toBe('一，**|**二')
    const again = at('一，**|**二')
    expect(run(again.doc, boldEdit(again.doc, again.sel))).toBe('一，|二')
    const end = at('one two|')
    expect(run(end.doc, boldEdit(end.doc, end.sel))).toBe('one two**|**')
    // 汉字和字母挨着的地方是两个词的边界
    const mixed = at('中文|abc')
    expect(run(mixed.doc, boldEdit(mixed.doc, mixed.sel))).toBe('中文**|**abc')
  })
  it('没选中、光标在词中间：加粗整个词（连着的汉字算一个词），光标还在原来那个字前面；再按一次去掉（和即时渲染一样）', () => {
    const a = at('one t|wo three')
    expect(run(a.doc, boldEdit(a.doc, a.sel))).toBe('one **t|wo** three')
    const again = at('one **t|wo** three')
    expect(run(again.doc, boldEdit(again.doc, again.sel))).toBe('one t|wo three')
    const cjk = at('这是重|点内容，后面')
    expect(run(cjk.doc, boldEdit(cjk.doc, cjk.sel))).toBe('**这是重|点内容**，后面')
    const snake = at('call snake_c|ase()')
    expect(run(snake.doc, boldEdit(snake.doc, snake.sel))).toBe('call **snake_c|ase**()')
  })
  it('跨了几段：不加', () => {
    const { doc, sel } = at('[一\n\n二]')
    expect(boldEdit(doc, sel)).toEqual({ tip: BOLD_ACROSS_TIP })
    expect(BOLD_ACROSS_TIP).toContain('跨了几段')
    // 同一段里的换行可以
    const line = at('[一\n二]')
    expect(run(line.doc, boldEdit(line.doc, line.sel))).toBe('**[一\n二]**')
  })
})

describe('加粗：两头的标点挪到 ** 外面（#35，和即时渲染里的 ⌘B 一样）', () => {
  it('里面挨着标点、外面挨着字时挪出去', () => {
    const a = at('这是[「重点」]内容')
    expect(run(a.doc, boldEdit(a.doc, a.sel))).toBe('这是「**[重点]**」内容')
    const b = at('[重点：]说明')
    expect(run(b.doc, boldEdit(b.doc, b.sel))).toBe('**[重点]**：说明')
    const c = at('这是[（注）]')
    expect(run(c.doc, boldEdit(c.doc, c.sel))).toBe('这是（**[注]**）')
  })
  it('本来就能显示的不动', () => {
    const a = at('[Note:] text')
    expect(run(a.doc, boldEdit(a.doc, a.sel))).toBe('**[Note:]** text')
    const b = at('前文[重点。]')
    expect(run(b.doc, boldEdit(b.doc, b.sel))).toBe('前文**[重点。]**')
  })
  it('旁边是别的加粗时也挪出去；行内代码、记号不挪', () => {
    const a = at('**粗**[「重点」]')
    expect(run(a.doc, boldEdit(a.doc, a.sel))).toBe('**粗**「**[重点]**」')
    const b = at('这是[`x`]内容')
    expect(run(b.doc, boldEdit(b.doc, b.sel))).toBe('这是**[`x`]**内容')
  })
  it('只选中了标点：不加，给提示', () => {
    const { doc, sel } = at('用[？！]后文')
    expect(boldEdit(doc, sel)).toEqual({ tip: PUNCT_ONLY_TIP })
  })
  it('emoji 等两个码元的字前后位置不乱', () => {
    const { doc, sel } = at('😀[「重点」]内容')
    expect(run(doc, boldEdit(doc, sel))).toBe('😀「**[重点]**」内容')
  })
})

describe('链接 ⌘K（和即时渲染一样）', () => {
  it('选中了字：写成 [字](https://)，选中占位的 https://', () => {
    const { doc, sel } = at('one [two] three')
    expect(run(doc, linkEdit(doc, sel))).toBe('one [two]([https://]) three')
  })
  it('选中的是网址：直接当地址，选中链接的字', () => {
    const { doc, sel } = at('see [https://example.com/a?b=1] now')
    expect(run(doc, linkEdit(doc, sel))).toBe('see [[https://example.com/a?b=1]](https://example.com/a?b=1) now')
  })
  it('没选中：插入 [](https://)，光标在 [] 里', () => {
    const { doc, sel } = at('one|')
    expect(run(doc, linkEdit(doc, sel))).toBe('one[|](https://)')
  })
  it('跨了几段：不加', () => {
    const { doc, sel } = at('[一\n\n二]')
    expect(linkEdit(doc, sel)).toEqual({ tip: LINK_ACROSS_TIP })
  })
})

describe('公式、表格、图片、⇧↵', () => {
  it('公式块单独成一块，光标放在中间的空行', () => {
    const mid = at('前面|后面')
    expect(run(mid.doc, mathEdit(mid.doc, mid.sel))).toBe('前面\n\n$$\n|\n$$\n\n后面')
    const start = at('|')
    expect(run(start.doc, mathEdit(start.doc, start.sel))).toBe('$$\n|\n$$')
    const lineStart = at('一段\n|')
    expect(run(lineStart.doc, mathEdit(lineStart.doc, lineStart.sel))).toBe('一段\n\n$$\n|\n$$')
  })
  it('选中了公式：放进公式块里', () => {
    const { doc, sel } = at('[E = mc^2]')
    expect(run(doc, mathEdit(doc, sel))).toBe('$$\n[E = mc^2]\n$$')
  })
  it('表格插在选区后面，选中第一个表头；选中的字不动', () => {
    const { doc, sel } = at('[说明]\n\n下一段')
    expect(run(doc, tableEdit(doc, sel))).toBe('说明\n\n| [col1] | col2 | col3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n\n下一段')
  })
  it('图片、⇧↵ 替换选中的，光标在后面', () => {
    const { doc, sel } = at('看[这里]')
    expect(run(doc, replaceEdit(sel, imageMarkdown('assets/图 1.png')))).toBe('看![](assets/图 1.png)|')
    const br = at('第一行|第二行')
    expect(run(br.doc, replaceEdit(br.sel, HARD_BREAK))).toBe('第一行  \n|第二行')
  })
})

describe('⇧↵（和即时渲染一样）', () => {
  const none: BreakPlace = { code: false, heading: false, across: false }
  /**
   * 按了 ⇧↵ 之后的原文；不换的是提示，普通的换行（交给 CodeMirror）是 plain。表格里有 |，光标用 ‸ 标（选区还是 [ ]），
   * 改完的原文里光标也是 ‸
   */
  function brk(marked: string, place: Partial<BreakPlace> = {}): string {
    const { doc, sel } = at(marked.replace('‸', '\u0000').replace(/\|/g, '\u0001').replace('\u0000', '|'))
    const r = breakEdit(doc.replace(/\u0001/g, '|'), sel, { ...none, ...place })
    if (!r) return 'plain'
    if ('tip' in r) return r.tip
    const out = run(doc, { ...r, insert: r.insert.replace(/\|/g, '\u0001') })
    return out.replace('|', '‸').replace(/\u0001/g, '|')
  }

  it('段落、列表里：行末两个空格再换行', () => {
    expect(brk('重点内容‸')).toBe('重点内容  \n‸')
    expect(brk('- 一‸二')).toBe('- 一  \n‸二')
    // 表格前面的一段不是表格
    expect(brk('说明‸\n| a | b |\n|---|---|')).toBe('说明  \n‸\n| a | b |\n|---|---|')
  })
  it('表格的一格里：插入 <br />（表头、内容、紧接着的没有 | 的一行都是表格）；分隔行上什么都不做', () => {
    const table = '| 甲 | 乙 |\n|---|:-:|\n| 1 | 2 |'
    expect(brk('| 甲‸ | 乙 |\n|---|:-:|\n| 1 | 2 |')).toBe(`| 甲${CELL_BREAK}‸ | 乙 |\n|---|:-:|\n| 1 | 2 |`)
    expect(brk(`${table}\n| 3‸ | 4 |`)).toBe(`${table}\n| 3<br />‸ | 4 |`)
    expect(brk(`${table}\n接着的一行‸\n\n后面`)).toBe(`${table}\n接着的一行<br />‸\n\n后面`)
    expect(brk('| 甲 | 乙 |\n|--‸|-:|\n| 1 | 2 |')).toBe('| 甲 | 乙 |\n|--‸|-:|\n| 1 | 2 |')
    // 隔了空行的不是表格
    expect(brk(`${table}\n\n后面‸`)).toBe(`${table}\n\n后面  \n‸`)
    // 格数和分隔行不一样（a | b 下面的 --- 是标题的线）、分隔行没有 |：不是表格
    expect(brk('a | b‸\n---|---|---')).toBe('a | b  \n‸\n---|---|---')
    expect(brk('| 甲 |\n--- \n| 1‸')).toBe('| 甲 |\n--- \n| 1  \n‸')
  })
  it('标题里、选中的跨了几段（表格里跨了几行）：不换，给提示', () => {
    expect(brk('# 标题‸', { heading: true })).toBe(HEADING_BREAK_TIP)
    expect(brk('[一\n\n二]')).toBe(BREAK_ACROSS_TIP)
    expect(brk('- [一\n- 二]', { across: true })).toBe(BREAK_ACROSS_TIP)
    expect(brk('| [甲 | 乙 |\n|---|---|\n| 1 ]| 2 |')).toBe(BREAK_ACROSS_TIP)
    // 同一段里选中了几行：换成换行
    expect(brk('第一[行\n第二]行')).toBe('第一  \n‸行')
  })
  it('代码块、HTML 块、$$ 公式块里：普通的换行', () => {
    expect(brk('```\ncode‸\n```', { code: true })).toBe('plain')
    expect(brk('$$\nx^2‸\n$$')).toBe('plain')
    expect(brk('$$x‸^2$$')).toBe('plain')
    // 公式块里可以有空行，没写完的一直到最后
    expect(brk('$$\na\n\nb‸\n$$')).toBe('plain')
    expect(brk('前面\n\n$$\n\nx‸')).toBe('plain')
    // 公式块后面、代码块里的 $$ 不算
    expect(brk('$$\nx\n$$\n\n后面‸')).toBe('$$\nx\n$$\n\n后面  \n‸')
    expect(brk('$$E = mc^2$$\n\n后面‸')).toBe('$$E = mc^2$$\n\n后面  \n‸')
    expect(brk('```\n$$\n```\n\n段落‸')).toBe('```\n$$\n```\n\n段落  \n‸')
  })
})

describe('mathBlockOf：第几行在哪个 $$ 公式块里（粘贴公式时看光标在不在公式里）', () => {
  const doc = ['- $$', '  y', '  $$', '', '中间', '', '$$', 'E', '$$', '', '后面 $$a$$', '$$x$$', '> $$', '> z']
  const lines = doc.map((_, i) => mathBlockOf(doc, i))

  it('列表项、引用里写在标记后面的 $$ 也是开头（Lute 存列表项里的公式块就这样写）；后面的段落不受影响', () => {
    expect(lines.map((b) => (b ? `${b.open}-${b.close}` : '·'))).toEqual(['0-2', '0-2', '0-2', '·', '·', '·', '6-8', '6-8', '6-8', '·', '·', '11-11', '12-13', '12-13'])
  })

  it('开头那一行 $$ 后面、结尾那一行 $$ 在第几个字；一行写完的 $$x$$；没有结尾的到最后一行', () => {
    expect(lines[0]).toEqual({ open: 0, close: 2, start: 4, end: 2 })
    expect(lines[6]).toEqual({ open: 6, close: 8, start: 2, end: 0 })
    expect(lines[11]).toEqual({ open: 11, close: 11, start: 2, end: 3 })
    expect(lines[12]).toEqual({ open: 12, close: 13, start: 4, end: Infinity })
  })
})

describe('粘贴的东西里有图片时存不存图片（和即时渲染一样）', () => {
  it('截图、「拷贝图像」（没有文字）：存图片', () => {
    expect(pastesImages(['image/png'], '', '')).toBe(true)
    expect(pastesImages(['image/png'], '', '<meta charset="utf-8"><img src="https://example.com/a.png">')).toBe(true)
  })
  it('Word、Excel、WPS、Pages 复制的一段字（文字、HTML，还带着这段字的截图）：粘贴文字', () => {
    expect(pastesImages(['image/png'], '从 Word 复制的一段文字', '<p>从 Word 复制的一段文字</p>')).toBe(false)
  })
  it('没有文件、有文字没有图片：粘贴文字；有文件没有文字的照旧（不是图片时提示只能插入图片）', () => {
    expect(pastesImages([], '文字', '<b>文字</b>')).toBe(false)
    expect(pastesImages(['application/pdf'], 'a.pdf', '')).toBe(false)
    expect(pastesImages(['image/png'], 'a.png', '')).toBe(true)
    expect(pastesImages(['application/pdf'], '', '')).toBe(true)
  })
})

describe('换行', () => {
  it('看文件里大多是哪种换行；编辑器里是 \\n，存回去照原来的', () => {
    const crlf = '# 标题\r\n\r\n一段\r\n'
    expect(eolOf(crlf)).toBe('\r\n')
    expect(eolOf('a\nb\n')).toBe('\n')
    expect(eolOf('一行')).toBe('\n')
    expect(toLf(crlf)).toBe('# 标题\n\n一段\n')
    expect(fromLf(toLf(crlf), '\r\n')).toBe(crlf)
    expect(fromLf('a\nb', '\n')).toBe('a\nb')
  })
})
