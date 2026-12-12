// AI 检查「会发送的内容」：取消勾选记成什么（文件、整个子文件夹）、列表怎么分组（根目录的文件、第一层子文件夹）、勾选框和每行怎么发
import { describe, expect, it } from 'vitest'
import { isExcluded, setFileIncluded, setFolderIncluded, topFolder } from '@shared/aiCheckSelect'
import type { AiCheckFile, AiCheckPreview } from '@shared/types'
import { folderFiles, sendList } from '../../src/renderer/src/hooks/aiCheckFiles'

const D = 'report-01'
const CODE = `${D}/code/`

describe('取消勾选', () => {
  it('文件按完整路径认，子文件夹（以 / 结尾）里的都算', () => {
    const ex = [`${D}/a.md`, CODE]
    expect(isExcluded(ex, `${D}/a.md`)).toBe(true)
    expect(isExcluded(ex, `${D}/a.md.bak`)).toBe(false)
    expect(isExcluded(ex, `${D}/code/src/x.js`)).toBe(true)
    expect(isExcluded(ex, `${D}/code2/x.js`)).toBe(false)
    expect(topFolder(`${D}/code/src/x.js`, D)).toBe(CODE)
    expect(topFolder(`${D}/a.md`, D)).toBeNull()
  })

  it('一个一个取消到整个子文件夹都取消了：记成这个文件夹；整个取消了又勾上一个：其余的逐个记上', () => {
    const folder = { prefix: CODE, files: [`${D}/code/a.js`, `${D}/code/b.js`] }
    let ex = setFileIncluded([], `${D}/code/a.js`, false, folder)
    expect(ex).toEqual([`${D}/code/a.js`])
    ex = setFileIncluded(ex, `${D}/code/b.js`, false, folder)
    expect(ex).toEqual([CODE])
    ex = setFileIncluded(ex, `${D}/code/b.js`, true, folder)
    expect(ex).toEqual([`${D}/code/a.js`])
    ex = setFileIncluded(ex, `${D}/code/a.js`, true, folder)
    expect(ex).toEqual([])
    // 根目录的文件
    expect(setFileIncluded([`${D}/x.md`], `${D}/y.md`, false)).toEqual([`${D}/x.md`, `${D}/y.md`])
    expect(setFileIncluded([`${D}/x.md`, `${D}/y.md`], `${D}/x.md`, true)).toEqual([`${D}/y.md`])
    expect(setFileIncluded([CODE], `${D}/code/a.js`, false, folder)).toEqual([CODE])
  })

  it('整个子文件夹：里面逐个记着的都去掉，取消时记上这个文件夹', () => {
    expect(setFolderIncluded([`${D}/a.md`, `${D}/code/a.js`], CODE, false)).toEqual([`${D}/a.md`, CODE])
    expect(setFolderIncluded([`${D}/a.md`, CODE], CODE, true)).toEqual([`${D}/a.md`])
  })
})

const file = (path: string, send: AiCheckFile['send']): AiCheckFile => ({ path: `${D}/${path}`, size: 1, send })
const preview = (files: AiCheckFile[], exclude: string[] = []): AiCheckPreview => ({
  provider: { name: 'DeepSeek', host: 'api.deepseek.com', model: 'deepseek-flash' },
  hasKey: true,
  needsConsent: false,
  readme: `${D}/README.md`,
  files,
  moreFiles: 0,
  totalChars: 1,
  exclude
})

describe('列表', () => {
  it('根目录的文件一行一个，第一层子文件夹一组（隐藏的排后面）；数出会发送的、勾上了但超出上限的', () => {
    const p = preview(
      [
        file('Topic 0.md', 'full'),
        file('Topic 1.md', 'truncated'),
        file('Topic 2.md', 'over'),
        file('code/index.html', 'count'),
        file('pictures/a.png', 'binary'),
        file('code/src/b.js', 'count'),
        file('.omo/x.md', 'excluded'),
        file('.gitignore', 'count')
      ],
      [`${D}/.omo/`]
    )
    const list = sendList(p, D)
    expect(list.root.map((r) => [r.name, r.send, r.checked])).toEqual([
      ['Topic 0.md', 'full', true],
      ['Topic 1.md', 'truncated', true],
      ['Topic 2.md', 'over', true],
      ['.gitignore', 'count', true]
    ])
    expect(list.folders.map((g) => [g.name, g.checked, g.selectable, g.rows.length, g.sent, g.cut])).toEqual([
      ['code/', 'all', true, 2, 0, 2],
      ['pictures/', 'none', false, 1, 0, 0],
      ['.omo/', 'none', true, 1, 0, 0]
    ])
    expect(list.folders[0].rows.map((r) => [r.name, r.rel])).toEqual([
      ['index.html', 'code/index.html'],
      ['src/b.js', 'code/src/b.js']
    ])
    expect(list.folders[1].rows[0]).toMatchObject({ send: 'binary', checked: false, selectable: false })
    expect([list.sent, list.cut, list.pending]).toEqual([2, 4, 0])
    expect(folderFiles(p, CODE)).toEqual([`${D}/code/index.html`, `${D}/code/src/b.js`])
    expect(folderFiles(p, `${D}/pictures/`)).toEqual([])
  })

  it('刚点过、主进程还没算好：勾选框按新的；刚取消的算不发，刚勾上的待定；子文件夹勾了一部分', () => {
    const p = preview([file('a.md', 'full'), file('b.md', 'excluded'), file('code/x.js', 'full'), file('code/y.js', 'full')], [`${D}/a.md`, `${D}/code/x.js`])
    const list = sendList(p, D)
    expect(list.root.map((r) => [r.name, r.send, r.checked])).toEqual([
      ['a.md', 'excluded', false],
      ['b.md', null, true]
    ])
    expect(list.folders[0].checked).toBe('some')
    expect([list.sent, list.pending]).toEqual([1, 1])
    expect(sendList(null, D)).toEqual({ root: [], folders: [], sent: 0, cut: 0, pending: 0 })
  })
})
