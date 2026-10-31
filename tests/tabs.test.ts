// 作业工作区打开过的标签（api/tabs.ts）：每个作业一份、只在内存里；paths 为空就不再记；校验参数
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
})
