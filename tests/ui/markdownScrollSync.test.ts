// 源码 + 预览两边一起滚（markdownScrollSync.ts）：每块是原文的哪几行（用应用里同一个 Lute；边打字边找时记着画过的块），按块对齐的位置换算（块里按比例），
// 块数对不上、文件太长时按比例；预览边打字边更新时只换变了的块（previewPatch.ts 的 diffBlocks）
import { beforeAll, describe, expect, it } from 'vitest'
import { topBlocks, type BlockLute } from '../../src/renderer/src/components/workspace/markdownBlocks'
import { mathOptions } from '../../src/renderer/src/components/workspace/markdownMath'
import {
  alignedBlocks,
  blockLines,
  mapScroll,
  memoLute,
  swapPoints,
  syncPoints,
  SYNC_MAX_CHARS
} from '../../src/renderer/src/components/workspace/markdownScrollSync'
import { diffBlocks } from '../../src/renderer/src/components/workspace/previewPatch'

interface LuteEngine extends BlockLute {
  SetInlineMathAllowDigitAfterOpenMarker(allow: boolean): void
  SetVditorCodeBlockPreview(enable: boolean): void
  SetSanitize(enable: boolean): void
  Md2HTML(md: string): string
}

// lute.min.js 不是模块：执行后挂到 globalThis.Lute 上
const LUTE_PATH = '../../node_modules/vditor/dist/js/lute/lute.min.js'
let lute: LuteEngine

beforeAll(async () => {
  await import(/* @vite-ignore */ LUTE_PATH)
  lute = (globalThis as unknown as { Lute: { New(): LuteEngine } }).Lute.New()
  lute.SetInlineMathAllowDigitAfterOpenMarker(mathOptions().inlineDigit)
  lute.SetVditorCodeBlockPreview(false)
  lute.SetSanitize(true)
})

const DOC = `---
title: 作业
---

# 标题

第一段[^1]，有[链接][ref]。
第一段的第二行

$$
x^2
$$

- 第一层
    - 第二层
- 第一层的第二项

[ref]: https://example.com

| a | b |
|---|---|
| 1 | 2 |

<details>
<summary>点开</summary>

里面的段落

</details>

最后一段

[^1]: 脚注内容
`

/** Md2HTML 的顶层元素（和预览里的一样）的标签名 */
function previewTags(md: string): string[] {
  return topBlocks(lute.Md2HTML(md)).map((b) => /^<([a-z0-9]+)/.exec(b)?.[1] ?? '#text')
}

describe('每块是原文的哪几行', () => {
  it('YAML 头、标题、段落、公式、嵌套列表、表格、HTML 块：行号对；引用式链接的地址、脚注不算一块', () => {
    const map = blockLines(lute, DOC)!
    const lines = DOC.split('\n')
    const firstLine = (i: number): string => lines[map.lines[i][0]]
    expect(map.lines.map((_, i) => firstLine(i))).toEqual([
      '---',
      '# 标题',
      '第一段[^1]，有[链接][ref]。',
      '$$',
      '- 第一层',
      '| a | b |',
      '<details>',
      '里面的段落',
      '</details>',
      '最后一段'
    ])
    // 每块的最后一行
    expect(lines[map.lines[2][1]]).toBe('第一段的第二行')
    expect(lines[map.lines[3][1]]).toBe('$$')
    expect(lines[map.lines[4][1]]).toBe('- 第一层的第二项')
    expect(map.count).toBe(10)
    // <details> 在预览里和里面的段落合成一个元素：这之前的一一对应
    expect(map.exact).toBe(6)
  })

  it('没有 HTML 块的文件：块数和预览里的顶层元素一样多', () => {
    const md = DOC.replace(/<details>[\s\S]*<\/details>\n\n/, '')
    const map = blockLines(lute, md)!
    // 预览：pre(YAML) h1 p div(公式) ul table p，再加上最后的脚注 div
    expect(previewTags(md)).toEqual(['pre', 'h1', 'p', 'div', 'ul', 'table', 'p', 'div'])
    expect(map.count).toBe(7)
    expect(alignedBlocks(map, map.count)).toBe(map.count)
    expect(map.exact).toBe(map.count)
  })

  it('预览里的块数对不上时只按第一个 HTML 块之前的对齐；太长的文件不找（按比例）', () => {
    const map = blockLines(lute, DOC)!
    expect(alignedBlocks(map, map.count)).toBe(map.lines.length)
    expect(alignedBlocks(map, 8)).toBe(6)
    expect(alignedBlocks(map, 3)).toBe(3)
    expect(alignedBlocks(null, 5)).toBe(0)
    expect(blockLines(lute, 'a\n\n'.repeat(SYNC_MAX_CHARS / 3 + 1))).toBeNull()
  })

  it('边打字边找（memoLute）：和每次从头找的一样，只有改了的块要 Lute 再画；只记着上一次用到的', () => {
    let calls = 0
    const counted: BlockLute = {
      Md2VditorIRDOM: (md) => (calls++, lute.Md2VditorIRDOM(md)),
      VditorIRDOM2Md: (html) => (calls++, lute.VditorIRDOM2Md(html))
    }
    const memo = memoLute(counted)
    memo.next()
    expect(blockLines(lute, DOC, memo)).toEqual(blockLines(lute, DOC))
    const first = calls
    expect(first).toBeGreaterThan(10)
    // 改最后一段、在中间加一段：结果都和从头找的一样
    for (const next of [DOC.replace('最后一段', '最后一段改了'), DOC.replace('# 标题\n', '# 标题\n\n新加的一段\n')]) {
      calls = 0
      memo.next()
      expect(blockLines(lute, next, memo)).toEqual(blockLines(lute, next))
      expect(calls).toBeLessThan(first / 3)
    }
    // 隔了一次没用到的就忘了：又要重新画（两次都用到的垫在前面的那一段除外）
    memo.next()
    blockLines(lute, '# 别的\n', memo)
    memo.next()
    blockLines(lute, '# 别的\n', memo)
    calls = 0
    memo.next()
    blockLines(lute, DOC, memo)
    expect(calls).toBeGreaterThan(first * 0.8)
  })

  it('\\r\\n 的原文、文件开头不是块', () => {
    const map = blockLines(lute, '\r\n\r\n# 一\r\n\r\n二\r\n三\r\n')!
    expect(map.lines).toEqual([
      [2, 2],
      [4, 5]
    ])
  })
})

describe('位置换算', () => {
  // 原文里两块：0–100、150–200；预览里：40–440、480–520；原文最多滚到 1000，预览 600
  const points = syncPoints(
    [
      { a0: 0, a1: 100, b0: 40, b1: 440 },
      { a0: 150, a1: 200, b0: 480, b1: 520 }
    ],
    1000,
    600
  )

  it('块里按比例，块之间也按比例', () => {
    expect(mapScroll(points, 0)).toBe(0)
    expect(mapScroll(points, 50)).toBe(240)
    expect(mapScroll(points, 100)).toBe(440)
    expect(mapScroll(points, 125)).toBe(460)
    expect(mapScroll(points, 175)).toBe(500)
  })

  it('反过来也一样', () => {
    const back = swapPoints(points)
    expect(mapScroll(back, 240)).toBe(50)
    expect(mapScroll(back, 500)).toBe(175)
  })

  it('最后一块之后到两边都滚到底', () => {
    expect(mapScroll(points, 1000)).toBe(600)
    expect(mapScroll(points, 600)).toBe(560)
  })

  it('没有块：按比例；往回走了的位置（量出来不对）不要', () => {
    const plain = syncPoints([], 1000, 500)
    expect(mapScroll(plain, 400)).toBe(200)
    const odd = syncPoints(
      [
        { a0: 0, a1: 100, b0: 0, b1: 300 },
        { a0: 50, a1: 120, b0: 280, b1: 320 }
      ],
      200,
      400
    )
    expect(odd.every((p, i) => !i || (p.a >= odd[i - 1].a && p.b >= odd[i - 1].b))).toBe(true)
    expect(mapScroll(odd, 100)).toBe(300)
  })

  it('滚过了最后一个对应的位置：一样多（预览滚不了那么多时由浏览器停在底上）', () => {
    const short = syncPoints([{ a0: 0, a1: 100, b0: 0, b1: 900 }], 50, 500)
    expect(mapScroll(short, 150)).toBe(950)
  })
})

describe('预览只换变了的块', () => {
  it('前后一样的不动', () => {
    expect(diffBlocks(['a', 'b', 'c'], ['a', 'B', 'c'])).toEqual({ start: 1, remove: 1, insert: ['B'] })
    expect(diffBlocks(['a', 'b'], ['a', 'x', 'b'])).toEqual({ start: 1, remove: 0, insert: ['x'] })
    expect(diffBlocks(['a', 'x', 'b'], ['a', 'b'])).toEqual({ start: 1, remove: 1, insert: [] })
    expect(diffBlocks(['a', 'a'], ['a', 'a', 'a'])).toEqual({ start: 2, remove: 0, insert: ['a'] })
  })
  it('一样的什么都不换；全变了整个换', () => {
    expect(diffBlocks(['a', 'b'], ['a', 'b'])).toEqual({ start: 2, remove: 0, insert: [] })
    expect(diffBlocks(['a'], ['b', 'c'])).toEqual({ start: 0, remove: 1, insert: ['b', 'c'] })
    expect(diffBlocks([], ['a'])).toEqual({ start: 0, remove: 0, insert: ['a'] })
  })
})
