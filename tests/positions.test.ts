// 每个文件读到哪了（api/positions.ts）：每门课一份、按路径、只在内存里；改名跟着走、删掉了就不记；每门课只留最近的 200 个；校验参数
import { describe, expect, it } from 'vitest'
import { createPositionsApi } from '../src/main/api/positions'

describe('记住每个文件读到哪（主进程内存）', () => {
  it('按课程、按路径各记各的；记了再记是整条换掉；null 不再记；另一个实例（重新启动应用）什么都没有', async () => {
    const pos = createPositionsApi()
    expect(await pos.get('c1')).toEqual({})
    await pos.set('c1', { 'a1/a.md': { view: 'edit', top: 1200, height: 9000, count: 200, block: 150, offset: 12, caret: { anchor: 30, head: 34 } } })
    await pos.set('c1', { 'a1/b.py': { view: 'code', top: 400, height: 8000, count: 400, caret: { anchor: 5, head: 5 } } })
    await pos.set('c2', { 'a1/a.md': { view: 'read', top: 50, height: 900 } })
    expect(await pos.get('c1')).toEqual({
      'a1/a.md': { view: 'edit', top: 1200, height: 9000, count: 200, block: 150, offset: 12, caret: { anchor: 30, head: 34 } },
      'a1/b.py': { view: 'code', top: 400, height: 8000, count: 400, caret: { anchor: 5, head: 5 } }
    })
    expect(await pos.get('c2')).toEqual({ 'a1/a.md': { view: 'read', top: 50, height: 900 } })
    // 渲染进程交来的是合好的整条
    await pos.set('c1', { 'a1/a.md': { view: 'edit', top: 10 }, 'a1/b.py': null })
    expect(await pos.get('c1')).toEqual({ 'a1/a.md': { view: 'edit', top: 10 } })
    // 图片的缩放（null = 适应窗口）、视频播到哪
    await pos.set('c1', { 'a1/p.png': { view: 'image', zoom: null, top: 3, left: 4 }, 'a1/v.mp4': { view: 'media', time: 12.5 } })
    expect((await pos.get('c1'))['a1/p.png']).toEqual({ view: 'image', zoom: null, top: 3, left: 4 })
    expect((await pos.get('c1'))['a1/v.mp4']).toEqual({ view: 'media', time: 12.5 })
    expect(await createPositionsApi().get('c1')).toEqual({})
  })

  it('改名：文件、文件夹下面的都跟过去（名字只是开头一样的不算）；删掉：它和下面的都不记', async () => {
    const pos = createPositionsApi()
    await pos.set('c1', {
      'a1/notes/x.md': { top: 1 },
      'a1/notes/sub/y.md': { top: 2 },
      'a1/notes2/z.md': { top: 3 },
      'a1/a.md': { top: 4 }
    })
    await pos.rename('c1', 'a1/notes', 'a1/笔记')
    await pos.rename('c1', 'a1/a.md', 'a1/答案.md')
    expect(await pos.get('c1')).toEqual({
      'a1/笔记/x.md': { top: 1 },
      'a1/笔记/sub/y.md': { top: 2 },
      'a1/notes2/z.md': { top: 3 },
      'a1/答案.md': { top: 4 }
    })
    // 别的课、没记着的不管
    await pos.rename('c2', 'a1/x', 'a1/y')
    await pos.forget('c2', 'a1')
    await pos.forget('c1', 'a1/笔记')
    expect(await pos.get('c1')).toEqual({ 'a1/notes2/z.md': { top: 3 }, 'a1/答案.md': { top: 4 } })
    await pos.forget('c1', 'a1/答案.md')
    expect(await pos.get('c1')).toEqual({ 'a1/notes2/z.md': { top: 3 } })
  })

  it('每门课只留最近记的 200 个：再记一次的算最近', async () => {
    const pos = createPositionsApi()
    for (let i = 0; i < 200; i++) await pos.set('c1', { [`a1/f${i}.md`]: { top: i } })
    await pos.set('c2', { 'a1/other.md': { top: 1 } })
    // f0 又记了一次：最早的变成 f1
    await pos.set('c1', { 'a1/f0.md': { top: 99 } })
    await pos.set('c1', { 'a1/new1.md': { top: 1 }, 'a1/new2.md': { top: 2 } })
    const files = Object.keys(await pos.get('c1'))
    expect(files).toHaveLength(200)
    expect(files).not.toContain('a1/f1.md')
    expect(files).not.toContain('a1/f2.md')
    expect(files).toContain('a1/f0.md')
    expect(files).toContain('a1/f3.md')
    expect(files.slice(-3)).toEqual(['a1/f0.md', 'a1/new1.md', 'a1/new2.md'])
    // 别的课不受影响
    expect(await pos.get('c2')).toEqual({ 'a1/other.md': { top: 1 } })
  })

  it('只留认识的字段（数字不对的不要）；参数不对时报错，记着的不变', async () => {
    const pos = createPositionsApi()
    await pos.set('c1', {
      'a1/a.md': {
        view: 'edit',
        top: Number.NaN,
        height: Infinity,
        count: 3,
        caret: { anchor: 1, head: 'x' },
        zoom: 'big',
        extra: 'x'
      } as never,
      'a1/b.md': { view: 'nope', time: 2, caret: { anchor: 1, head: 2 } } as never
    })
    expect(await pos.get('c1')).toEqual({ 'a1/a.md': { view: 'edit', count: 3 }, 'a1/b.md': { time: 2, caret: { anchor: 1, head: 2 } } })
    const bad: unknown[][] = [
      ['', { 'a1/a.md': { top: 1 } }],
      [1, { 'a1/a.md': { top: 1 } }],
      ['c1', null],
      ['c1', 'a1/a.md'],
      ['c1', { '': { top: 1 } }],
      ['c1', { 'a1/a.md': 5 }],
      ['c1', { 'a1/a.md': [1] }]
    ]
    for (const args of bad) await expect((pos.set as (...a: unknown[]) => Promise<void>)(...args)).rejects.toThrow('参数不对')
    for (const args of [['c1', '', 'x'], ['c1', 'x', 1], [null, 'a', 'b']]) await expect((pos.rename as (...a: unknown[]) => Promise<void>)(...args)).rejects.toThrow('参数不对')
    await expect((pos.forget as (...a: unknown[]) => Promise<void>)('c1', '')).rejects.toThrow('参数不对')
    expect(Object.keys(await pos.get('c1'))).toEqual(['a1/a.md', 'a1/b.md'])
  })

  it('光标记着是在哪种编辑器里数的（即时渲染 edit / 代码编辑器 code），别的不认', async () => {
    const pos = createPositionsApi()
    await pos.set('c1', {
      'a1/a.md': { view: 'edit', caret: { anchor: 3, head: 4, view: 'edit' } },
      'a1/b.md': { view: 'code', caret: { anchor: 5, head: 5, view: 'code' } },
      'a1/c.md': { caret: { anchor: 6, head: 7, view: 'read' } } as never
    })
    expect(await pos.get('c1')).toEqual({
      'a1/a.md': { view: 'edit', caret: { anchor: 3, head: 4, view: 'edit' } },
      'a1/b.md': { view: 'code', caret: { anchor: 5, head: 5, view: 'code' } },
      'a1/c.md': { caret: { anchor: 6, head: 7 } }
    })
  })
})
