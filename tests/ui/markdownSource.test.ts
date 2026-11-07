// 源码 + 预览模式的工具条、按键对原文的改动（markdownSource.ts）：标题、加粗、列表、公式、表格插的 Markdown 记号，改完之后的光标、选区；
// \r\n 的文件在编辑器里是 \n、存回去还是 \r\n
import { describe, expect, it } from 'vitest'
import {
  BOLD_ACROSS_TIP,
  boldEdit,
  eolOf,
  fromLf,
  HARD_BREAK,
  headingEdit,
  imageMarkdown,
  listEdit,
  mathEdit,
  replaceEdit,
  tableEdit,
  toLf,
  type SourceEdit
} from '../../src/renderer/src/components/workspace/markdownSource'

/** 改完的原文，选区用 [ 和 ]（光标那头）标出来 */
function run(doc: string, edit: SourceEdit | null): string {
  if (!edit) return 'null'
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
  it('没选中：插入 ****，光标在中间；再按一次去掉', () => {
    const { doc, sel } = at('一|二')
    expect(run(doc, boldEdit(doc, sel))).toBe('一**|**二')
    const again = at('一**|**二')
    expect(run(again.doc, boldEdit(again.doc, again.sel))).toBe('一|二')
  })
  it('跨了几段：不加', () => {
    const { doc, sel } = at('[一\n\n二]')
    expect(boldEdit(doc, sel)).toBeNull()
    expect(BOLD_ACROSS_TIP).toContain('跨了几段')
    // 同一段里的换行可以
    const line = at('[一\n二]')
    expect(run(line.doc, boldEdit(line.doc, line.sel))).toBe('**[一\n二]**')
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
