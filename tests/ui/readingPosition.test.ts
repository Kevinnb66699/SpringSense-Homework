// 编辑区里一个文件读到哪了（components/workspace/readingPosition.ts）里不碰真浏览器的部分：
// 还原到哪（同一种视图、块数没变时按原来那一块 / 原来的 px，不然按比例）、量出顶上是哪一块、
// 光标第几个字 ↔ 文字节点里的位置（每块开头多算一个字，上一段末尾和下一段开头不混；超出了放到最后）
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
  contains(n: FakeNode | null): boolean
}

function node(nodeType: number, data?: string, children: FakeNode[] = [], tagName?: string): FakeNode {
  const n: FakeNode = {
    nodeType,
    tagName,
    data,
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
})
