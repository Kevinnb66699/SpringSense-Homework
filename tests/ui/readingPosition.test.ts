// 编辑区里一个文件读到哪了（components/workspace/readingPosition.ts）里不碰真浏览器的部分：
// 还原到哪（同一种视图、块数没变时按原来那一块 / 原来的 px，不然按比例）、量出顶上是哪一块、
// 光标第几个字 ↔ 文字节点里的位置（每块开头、每个 <br> 多算一个字，上一段末尾和下一段开头、⇧↵ 前后两行不混；
// 公式等的预览不数，画没画好都一样；超出了放到最后）
import { describe, expect, it } from 'vitest'
import { anchorOf, blockTop, caretOf, restoreTop, textOffset, textPoint } from '../../src/renderer/src/components/workspace/readingPosition'

/** 极简的假 DOM 节点：文字节点和元素，够 textOffset / textPoint / caretOf 用 */
interface FakeNode {
  nodeType: number
  tagName?: string
  data?: string
  parentNode: FakeNode | null
  firstChild: FakeNode | null
  lastChild: FakeNode | null
  nextSibling: FakeNode | null
  previousSibling: FakeNode | null
  textContent: string
  classList: { contains(c: string): boolean }
  contains(n: FakeNode | null): boolean
}

function node(nodeType: number, data?: string, children: FakeNode[] = [], tagName?: string, className = ''): FakeNode {
  const n: FakeNode = {
    nodeType,
    tagName,
    data,
    classList: { contains: (c) => className.split(' ').includes(c) },
    parentNode: null,
    firstChild: children[0] ?? null,
    lastChild: children[children.length - 1] ?? null,
    nextSibling: null,
    previousSibling: null,
    get textContent(): string {
      return nodeType === 3 || nodeType === 8 ? (data ?? '') : children.filter((c) => c.nodeType !== 8).map((c) => c.textContent).join('')
    },
    contains(other) {
      for (let x = other; x; x = x.parentNode) if (x === n) return true
      return false
    }
  }
  children.forEach((c, i) => {
    c.parentNode = n
    c.previousSibling = children[i - 1] ?? null
    c.nextSibling = children[i + 1] ?? null
  })
  return n
}
const t = (s: string): FakeNode => node(3, s)
const el = (tag: string, ...children: FakeNode[]): FakeNode => node(1, undefined, children, tag)
/** 带 class 的元素 */
const elc = (tag: string, className: string, ...children: FakeNode[]): FakeNode => node(1, undefined, children, tag, className)
const comment = (s: string): FakeNode => node(8, s)
const N = (n: FakeNode): Node => n as unknown as Node

describe('还原到哪', () => {
  const now = { view: 'edit' as const, count: 200, height: 9000, blockTop: (i: number) => (i < 200 ? i * 40 : null) }

  it('同一种视图、块数没变：按原来顶上那一块现在在哪（图片撑开了也停在这一块）；没有块信息时用原来的 px', () => {
    expect(restoreTop({ view: 'edit', top: 6000, height: 9000, count: 200, block: 150, offset: 12 }, now)).toBe(150 * 40 + 12)
    expect(restoreTop({ view: 'edit', top: 6000, height: 9000, count: 200, block: 150, offset: 12 }, { ...now, blockTop: (i) => i * 40 + 300 })).toBe(
      150 * 40 + 312
    )
    expect(restoreTop({ view: 'code', top: 777, height: 8000, count: 400 }, { view: 'code', count: 400, height: 8100 })).toBe(777)
    expect(restoreTop({ view: 'edit', top: 500, height: 9000, count: 200 }, now)).toBe(500)
  })

  it('块数变了（文件在别处改过）、视图不一样（作业说明预览 ↔ 编辑器）、没记视图：按比例', () => {
    expect(restoreTop({ view: 'edit', top: 6000, height: 9000, count: 200, block: 150, offset: 12 }, { ...now, count: 30, height: 1500 })).toBe(1000)
    expect(restoreTop({ view: 'read', top: 3000, height: 6000, count: 123, block: 80, offset: 0 }, { ...now, count: 123 })).toBe(4500)
    expect(restoreTop({ view: 'code', top: 400, height: 8000, count: 400 }, { view: 'code', count: 380, height: 7600 })).toBe(380)
    expect(restoreTop({ top: 400, height: 800 }, { view: 'code', count: 1, height: 1600 })).toBe(800)
    // 记着的那一块不在了：也按比例
    expect(restoreTop({ view: 'edit', top: 900, height: 9000, count: 200, block: 250, offset: 0 }, now)).toBe(900)
    // 没有高度：从头开始
    expect(restoreTop({ view: 'edit', top: 900 }, { ...now, count: 3 })).toBe(0)
  })
})

describe('滚动区顶上是哪一块', () => {
  /** 滚动区在窗口里 top = 100，滚到 scrollTop；每块高 h（从内容顶上 28px 开始，块之间空 10px） */
  function fake(scrollTop: number, heights: number[]) {
    const scroller = { scrollTop, getBoundingClientRect: () => ({ top: 100 }) }
    let y = 28
    const blocks = heights.map((h) => {
      const top = y
      y += h + 10
      return { getBoundingClientRect: () => ({ top: 100 + top - scroller.scrollTop, bottom: 100 + top + h - scroller.scrollTop }) }
    })
    return { scroller: scroller as unknown as Element, blocks: blocks as unknown as Element[] }
  }

  it('第一块底边在顶上之下的；往下滚进去多少 px（在两块之间的空隙里时是负数）', () => {
    const heights = Array.from({ length: 100 }, (_, i) => (i % 7 === 3 ? 400 : 30))
    const { scroller, blocks } = fake(0, heights)
    expect(anchorOf(scroller, blocks)).toEqual({ block: 0, offset: -28 })
    for (const top of [0, 27, 28, 57, 58, 68, 1000, 2345, 4000]) {
      ;(scroller as unknown as { scrollTop: number }).scrollTop = top
      const a = anchorOf(scroller, blocks)!
      // 那一块的底边在顶上之下，它前面那块的底边不在
      expect(blocks[a.block].getBoundingClientRect().bottom - 100).toBeGreaterThan(0)
      if (a.block) expect(blocks[a.block - 1].getBoundingClientRect().bottom - 100).toBeLessThanOrEqual(0)
      // 块的位置 + 滚进去的 = 原来的 scrollTop
      expect(blockTop(scroller, blocks[a.block]) + a.offset).toBe(top)
    }
    expect(anchorOf(scroller, [])).toBeNull()
  })
})

describe('光标第几个字', () => {
  // <pre><p>ab<b>cd<!--x--></b>e</p><p></p><p>fg</p></pre>（编辑区本身不算一块）
  const ab = t('ab')
  const cd = t('cd')
  const b = el('B', cd, comment('x'))
  const e = t('e')
  const fg = t('fg')
  const empty = el('P')
  const root = el('PRE', el('P', ab, b, e), empty, el('P', fg))

  it('前面一共几个字：只数文字节点（注释不算），每块开头多算一个；位置可以是元素里的第几个子节点', () => {
    expect(textOffset(N(root), N(ab), 0)).toBe(1)
    expect(textOffset(N(root), N(ab), 2)).toBe(3)
    expect(textOffset(N(root), N(cd), 1)).toBe(4)
    expect(textOffset(N(root), N(e), 1)).toBe(6)
    expect(textOffset(N(root), N(b), 2)).toBe(5)
    expect(textOffset(N(root), N(empty), 0)).toBe(7)
    expect(textOffset(N(root), N(fg), 0)).toBe(8)
    expect(textOffset(N(root), N(fg), 2)).toBe(10)
    expect(textOffset(N(root), N(root), 3)).toBe(10)
  })

  it('第几个字在哪：上一段末尾、空段落、下一段开头各是各的；和 textOffset 来回一样；超出了放到最后，负数放到开头', () => {
    expect(textPoint(N(root), 1)).toEqual({ node: ab, offset: 0 })
    expect(textPoint(N(root), 4)).toEqual({ node: cd, offset: 1 })
    // 正好在两个文字节点中间：放到前面那个的末尾
    expect(textPoint(N(root), 5)).toEqual({ node: cd, offset: 2 })
    expect(textPoint(N(root), 6)).toEqual({ node: e, offset: 1 })
    expect(textPoint(N(root), 7)).toEqual({ node: empty, offset: 0 })
    expect(textPoint(N(root), 8)).toEqual({ node: fg, offset: 0 })
    for (let i = 1; i <= 10; i++) {
      const p = textPoint(N(root), i)
      expect(textOffset(N(root), p.node, p.offset)).toBe(i)
    }
    expect(textPoint(N(root), 500)).toEqual({ node: fg, offset: 2 })
    expect(textPoint(N(root), 0)).toEqual({ node: ab, offset: 0 })
    expect(textPoint(N(root), -3)).toEqual({ node: ab, offset: 0 })
    expect(textPoint(N(root), 3.7)).toEqual({ node: ab, offset: 2 })
    // 一个字都没有
    const blank = el('PRE', el('SPAN'), comment('x'))
    expect(textPoint(N(blank), 3)).toEqual({ node: blank, offset: 0 })
  })

  it('选区两头（方向照原来的）；不在这个编辑区里是 null', () => {
    const sel = (anchorNode: FakeNode | null, anchorOffset: number, focusNode: FakeNode | null, focusOffset: number) =>
      ({ anchorNode, anchorOffset, focusNode, focusOffset }) as unknown as Selection
    expect(caretOf(N(root), sel(fg, 1, cd, 0))).toEqual({ anchor: 9, head: 3 })
    expect(caretOf(N(root), sel(e, 0, e, 0))).toEqual({ anchor: 5, head: 5 })
    expect(caretOf(N(root), sel(t('别处'), 0, t('别处'), 0))).toBeNull()
    expect(caretOf(N(root), sel(null, 0, null, 0))).toBeNull()
    expect(caretOf(N(root), null)).toBeNull()
  })

  it('⇧↵ 的 <br> 算一个字：这一行末尾、下一行开头、后面空着的新一行各是各的，来回一样', () => {
    // <pre><p>ab<br>cd</p><p>ef<br><br></p><p><br>gh</p></pre>：第二段是 ⇧↵ 之后还没打字（后面一个是占位的），第三段以换行开头
    const ab = t('ab')
    const cd = t('cd')
    const ef = t('ef')
    const gh = t('gh')
    const p1 = el('P', ab, el('BR'), cd)
    const p2 = el('P', ef, el('BR'), el('BR'))
    const p3 = el('P', el('BR'), gh)
    const root = el('PRE', p1, p2, p3)
    expect(textOffset(N(root), N(ab), 2)).toBe(3)
    expect(textOffset(N(root), N(cd), 0)).toBe(4)
    expect(textOffset(N(root), N(p1), 2)).toBe(4)
    expect(textOffset(N(root), N(p2), 2)).toBe(10)
    expect(textOffset(N(root), N(p3), 0)).toBe(12)
    expect(textOffset(N(root), N(gh), 0)).toBe(13)
    expect(textPoint(N(root), 3)).toEqual({ node: ab, offset: 2 })
    // 下一行开头：<br> 后面（后面是字时放到字的开头），不是上一行末尾
    expect(textPoint(N(root), 4)).toEqual({ node: cd, offset: 0 })
    expect(textPoint(N(root), 10)).toEqual({ node: p2, offset: 2 })
    expect(textPoint(N(root), 12)).toEqual({ node: p3, offset: 0 })
    expect(textPoint(N(root), 13)).toEqual({ node: gh, offset: 0 })
    for (let i = 1; i <= 15; i++) {
      const p = textPoint(N(root), i)
      expect(textOffset(N(root), p.node, p.offset)).toBe(i)
    }
    expect(caretOf(N(root), { anchorNode: cd, anchorOffset: 0, focusNode: cd, focusOffset: 0 } as unknown as Selection)).toEqual({ anchor: 4, head: 4 })
  })

  it('Mermaid 的图（没有字的 div.ss-mermaid，正在离开的 .ss-mermaid-out）不数：有没有图数出来一样，光标不会放进图里', () => {
    const doc = (diagram: boolean) => {
      const after = t('after')
      const code = el('CODE', t('graph TD\nA-->B\n'))
      const node = elc(
        'DIV',
        'vditor-ir__node',
        elc('SPAN', 'vditor-ir__marker', t('```')),
        elc('SPAN', 'vditor-ir__marker--info', t('mermaid')),
        elc('PRE', 'vditor-ir__marker--pre vditor-ir__marker', code),
        ...(diagram ? [elc('DIV', 'ss-mermaid', el('IMG')), elc('DIV', 'ss-mermaid-out', elc('DIV', 'ss-mermaid', el('IMG')))] : []),
        elc('SPAN', 'vditor-ir__marker', t('```'))
      )
      return { root: el('PRE', node, el('P', after)), after, code }
    }
    const plain = doc(false)
    const drawn = doc(true)
    expect(textOffset(N(drawn.root), N(drawn.after), 0)).toBe(textOffset(N(plain.root), N(plain.after), 0))
    expect(textOffset(N(drawn.root), N(drawn.after), 0)).toBe(31)
    // 以前的版本（没有图）记下的「after 开头」放回去还在 after 开头，不在藏着的结尾标记里
    expect(textPoint(N(drawn.root), 31)).toEqual({ node: drawn.after, offset: 0 })
    for (let i = 0; i <= 40; i++) {
      const p = textPoint(N(drawn.root), i)
      expect(p.node.nodeType === 1 && (p.node as unknown as FakeNode).classList.contains('ss-mermaid')).toBe(false)
      expect(textOffset(N(drawn.root), p.node as Node, p.offset)).toBe(textOffset(N(plain.root), textPoint(N(plain.root), i).node as Node, textPoint(N(plain.root), i).offset))
    }
  })

  it('公式等的预览不数：画好前（原来的 TeX）、画好后（KaTeX）数出来一样；位置在预览里时算在它开头', () => {
    const doc = (preview: FakeNode[]) => {
      const after = t('后面的字')
      const pre = elc('PRE', 'vditor-ir__preview', ...preview)
      const math = elc('DIV', 'vditor-ir__node', t('$$'), elc('PRE', 'vditor-ir__marker--pre vditor-ir__marker', el('CODE', t('x^2'))), t('$$'), pre)
      return { root: el('PRE', el('P', t('前面')), math, el('P', after)), after, pre }
    }
    const raw = doc([el('CODE', t('x^2'))])
    const drawn = doc([el('SPAN', t('x'), el('SPAN', t('2')), elc('SPAN', 'katex-mathml', t('x^2 很多别的字')))])
    const at = textOffset(N(raw.root), N(raw.after), 1)
    expect(textOffset(N(drawn.root), N(drawn.after), 1)).toBe(at)
    expect(textPoint(N(raw.root), at)).toEqual({ node: raw.after, offset: 1 })
    expect(textPoint(N(drawn.root), at)).toEqual({ node: drawn.after, offset: 1 })
    expect(textOffset(N(drawn.root), N(drawn.pre.firstChild!.firstChild!), 1)).toBe(textOffset(N(drawn.root), N(drawn.pre.parentNode!), 4))
  })
})
