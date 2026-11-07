// 作业工作区打开过的标签（api/tabs.ts）：每个作业一份、只在内存里；paths 为空就不再记；校验参数；分成两栏时记两栏各自的标签和焦点
import { describe, expect, it } from 'vitest'
import { createTabsApi } from '../src/main/api/tabs'

describe('记住打开的标签（主进程内存）', () => {
  it('每个作业各记各的，按原来的顺序和当前标签；没记过的返回 null', async () => {
    const tabs = createTabsApi()
    expect(await tabs.get('c1/a1')).toBeNull()
    await tabs.set('c1/a1', { paths: ['a1/README.md', 'a1/b.md', 'a1/c.py'], active: 'a1/b.md' })
    await tabs.set('c1/a2', { paths: ['a2/x.md'], active: 'a2/x.md' })
    expect(await tabs.get('c1/a1')).toEqual({ paths: ['a1/README.md', 'a1/b.md', 'a1/c.py'], active: 'a1/b.md' })
    expect(await tabs.get('c1/a2')).toEqual({ paths: ['a2/x.md'], active: 'a2/x.md' })
    // 换了顺序、关了一个：整个替换
    await tabs.set('c1/a1', { paths: ['a1/c.py', 'a1/README.md'], active: 'a1/c.py' })
    expect(await tabs.get('c1/a1')).toEqual({ paths: ['a1/c.py', 'a1/README.md'], active: 'a1/c.py' })
    // 另一个实例（重新启动应用）什么都没记着
    expect(await createTabsApi().get('c1/a1')).toBeNull()
  })

  it('标签全关了就不再记；重复的路径只记一次；当前标签不在里面时记成 null', async () => {
    const tabs = createTabsApi()
    await tabs.set('c1/a1', { paths: ['a1/a.md', 'a1/b.md', 'a1/a.md'], active: 'a1/gone.md' })
    expect(await tabs.get('c1/a1')).toEqual({ paths: ['a1/a.md', 'a1/b.md'], active: null })
    await tabs.set('c1/a1', { paths: [], active: null })
    expect(await tabs.get('c1/a1')).toBeNull()
  })

  it('参数不对时报错，记着的不变', async () => {
    const tabs = createTabsApi()
    await tabs.set('c1/a1', { paths: ['a1/a.md'], active: 'a1/a.md' })
    const bad: unknown[][] = [
      ['', { paths: ['a1/a.md'], active: null }],
      [1, { paths: ['a1/a.md'], active: null }],
      ['c1/a1', null],
      ['c1/a1', { paths: 'a1/a.md', active: null }],
      ['c1/a1', { paths: [1], active: null }]
    ]
    for (const args of bad) await expect((tabs.set as (...a: unknown[]) => Promise<void>)(...args)).rejects.toThrow('参数不对')
    expect(await tabs.get('c1/a1')).toEqual({ paths: ['a1/a.md'], active: 'a1/a.md' })
  })

  describe('分成两栏', () => {
    const group = (paths: string[], active: string | null = paths[0] ?? null) => ({ paths, active })

    it('记两栏各自的标签、当前标签和焦点；paths 是两栏合起来的（左边在前），active 是焦点那一栏的', async () => {
      const tabs = createTabsApi()
      await tabs.set('c1/a1', { paths: ['随便'], active: null, groups: [group(['a1/README.md', 'a1/b.md'], 'a1/b.md'), group(['a1/c.py'])], focused: 1 })
      expect(await tabs.get('c1/a1')).toEqual({
        paths: ['a1/README.md', 'a1/b.md', 'a1/c.py'],
        active: 'a1/c.py',
        groups: [
          { paths: ['a1/README.md', 'a1/b.md'], active: 'a1/b.md' },
          { paths: ['a1/c.py'], active: 'a1/c.py' }
        ],
        focused: 1
      })
      // 没给 focused：焦点在左边；当前标签不在那一栏里的、没给的记成 null
      await tabs.set('c1/a1', { paths: [], active: null, groups: [group(['a1/a.md'], 'a1/c.py'), { paths: ['a1/c.py'] } as unknown as { paths: string[]; active: null }] })
      expect(await tabs.get('c1/a1')).toEqual({
        paths: ['a1/a.md', 'a1/c.py'],
        active: null,
        groups: [
          { paths: ['a1/a.md'], active: null },
          { paths: ['a1/c.py'], active: null }
        ],
        focused: 0
      })
    })

    it('一个文件只记在一栏里（重复的留在左边、同一栏里重复的只记一次）；有一栏空了按一栏记（和以前一样）；两栏都空了不再记', async () => {
      const tabs = createTabsApi()
      await tabs.set('c1/a1', { paths: [], active: null, groups: [group(['a1/a.md', 'a1/b.md', 'a1/a.md']), group(['a1/b.md', 'a1/c.md', 'a1/c.md'], 'a1/c.md')], focused: 1 })
      expect(await tabs.get('c1/a1')).toMatchObject({
        paths: ['a1/a.md', 'a1/b.md', 'a1/c.md'],
        groups: [{ paths: ['a1/a.md', 'a1/b.md'] }, { paths: ['a1/c.md'], active: 'a1/c.md' }]
      })
      // 右边的都和左边重复：只剩一栏
      await tabs.set('c1/a1', { paths: [], active: null, groups: [group(['a1/a.md', 'a1/b.md'], 'a1/b.md'), group(['a1/a.md'])], focused: 1 })
      expect(await tabs.get('c1/a1')).toEqual({ paths: ['a1/a.md', 'a1/b.md'], active: 'a1/b.md' })
      // 左边空了：右边的按一栏记
      await tabs.set('c1/a1', { paths: [], active: null, groups: [group([]), group(['a1/x.md', 'a1/y.md'], 'a1/y.md')], focused: 1 })
      expect(await tabs.get('c1/a1')).toEqual({ paths: ['a1/x.md', 'a1/y.md'], active: 'a1/y.md' })
      await tabs.set('c1/a1', { paths: [], active: null, groups: [group([]), group([])], focused: 0 })
      expect(await tabs.get('c1/a1')).toBeNull()
    })

    it('两栏一共最多记 200 个（左边的先记）', async () => {
      const tabs = createTabsApi()
      const many = (prefix: string, n: number): string[] => Array.from({ length: n }, (_, i) => `a1/${prefix}${i}.md`)
      await tabs.set('c1/a1', { paths: [], active: null, groups: [group(many('l', 150)), group(many('r', 100))], focused: 0 })
      const got = (await tabs.get('c1/a1'))!
      expect(got.paths).toHaveLength(200)
      expect(got.groups![0].paths).toHaveLength(150)
      expect(got.groups![1].paths).toEqual(many('r', 50))
    })

    it('groups / focused 不对时报错，记着的不变', async () => {
      const tabs = createTabsApi()
      await tabs.set('c1/a1', { paths: ['a1/a.md'], active: 'a1/a.md' })
      const ok = group(['a1/a.md'])
      const bad: unknown[] = [
        { paths: [], active: null, groups: 'x' },
        { paths: [], active: null, groups: [ok] },
        { paths: [], active: null, groups: [ok, ok, ok] },
        { paths: [], active: null, groups: [ok, null] },
        { paths: [], active: null, groups: [ok, { paths: 'a1/b.md', active: null }] },
        { paths: [], active: null, groups: [ok, { paths: [2], active: null }] },
        { paths: [], active: null, groups: [ok, { paths: ['a1/b.md'], active: 3 }] },
        { paths: [], active: null, groups: [ok, group(['a1/b.md'])], focused: 2 },
        { paths: [], active: null, groups: [ok, group(['a1/b.md'])], focused: '1' }
      ]
      for (const t of bad) await expect((tabs.set as (...a: unknown[]) => Promise<void>)('c1/a1', t)).rejects.toThrow('参数不对')
      expect(await tabs.get('c1/a1')).toEqual({ paths: ['a1/a.md'], active: 'a1/a.md' })
    })
  })
})
