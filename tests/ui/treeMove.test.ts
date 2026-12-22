// 文件树里多选、拖动移动（#38）渲染层的纯函数：选中模型、能不能放（不能放进自己里面）、重名时一个一个问、移动 / 撤销之后路径跟着变、提示、自动滚动、拖到编辑区上开在哪；
// 文件栏的撤销 / 重做：哪个键、提示怎么说
import { describe, expect, it } from 'vitest'
import type { FileNode, MoveConflict } from '@shared/types'
import {
  applyChoice,
  autoScrollStep,
  dragItemsOf,
  dropCheck,
  dropHintOf,
  expandedAfter,
  groupOfZone,
  hasTreeFiles,
  historyKeyOf,
  isGoneNode,
  isTreeDrag,
  moveMessage,
  nextConflict,
  openZoneOf,
  remapPath,
  selectHowOf,
  selectRows,
  stepLabel,
  topLevel,
  trashMessage,
  TREE_DRAG_TYPE,
  TREE_FILES_TYPE,
  treeDragItems,
  undoneMessage,
  visibleSelection,
  type TreeSelection
} from '../../src/renderer/src/hooks/treeMove'

const A = 'assignment-01'
// 看得见的行：docs（展开着）、docs/x.md、images、笔记.md、答案.md、data.csv
const order = [`${A}/docs`, `${A}/docs/x.md`, `${A}/images`, `${A}/笔记.md`, `${A}/答案.md`, `${A}/data.csv`]
const none: TreeSelection = { paths: null, anchor: null }

describe('选中模型（selectRows）', () => {
  it('平常的点：不再多选，记下 anchor', () => {
    expect(selectRows({ paths: [order[0], order[1]], anchor: order[0] }, order[3], 'plain', order)).toEqual({ paths: null, anchor: order[3] })
  })

  it('⌘ 点：从平常高亮着的行开始加上 / 去掉；去掉最后一个回到平常', () => {
    const a = selectRows(none, order[4], 'toggle', order, [order[3]])
    expect(a).toEqual({ paths: [order[3], order[4]], anchor: order[4] })
    // 按看得见的顺序排
    const b = selectRows(a, order[0], 'toggle', order)
    expect(b.paths).toEqual([order[0], order[3], order[4]])
    const c = selectRows(selectRows(b, order[3], 'toggle', order), order[4], 'toggle', order)
    expect(c).toEqual({ paths: [order[0]], anchor: order[4] })
    expect(selectRows(c, order[0], 'toggle', order)).toEqual({ paths: null, anchor: order[0] })
  })

  it('⇧ 点：从 anchor（最近点的那一行）到它，按看得见的顺序，往上往下都行', () => {
    const plain = selectRows(none, order[3], 'plain', order)
    expect(selectRows(plain, order[5], 'range', order).paths).toEqual([order[3], order[4], order[5]])
    expect(selectRows(plain, order[1], 'range', order)).toEqual({ paths: [order[1], order[2], order[3]], anchor: order[3] })
    // 多选着时 anchor 不动，范围换成新的
    const r = selectRows(selectRows(plain, order[5], 'range', order), order[2], 'range', order)
    expect(r.paths).toEqual([order[2], order[3]])
    // 还没点过：从高亮着的那一行（当前打开的文件）开始；也没有就只选它
    expect(selectRows(none, order[5], 'range', order, [order[4]]).paths).toEqual([order[4], order[5]])
    expect(selectRows(none, order[5], 'range', order).paths).toEqual([order[5]])
    // anchor 收起来看不见了：换成高亮着的
    expect(selectRows({ paths: null, anchor: `${A}/images/a.png` }, order[5], 'range', order, [order[3]]).paths).toEqual([order[3], order[4], order[5]])
  })

  it('⇧↑↓（键盘）：没在多选时从焦点所在的那一行开始，多选着时从 anchor 开始', () => {
    const plain = selectRows(none, order[0], 'plain', order)
    const down = selectRows(plain, order[4], 'range', order, [], order[3])
    expect(down).toEqual({ paths: [order[3], order[4]], anchor: order[3] })
    expect(selectRows(down, order[5], 'range', order, [], order[4]).paths).toEqual([order[3], order[4], order[5]])
    expect(selectRows(down, order[3], 'range', order, [], order[4]).paths).toEqual([order[3]])
  })

  it('看不见的行点不了；多选着、收起来看不见的不算', () => {
    const sel = { paths: [order[1], order[3]], anchor: order[3] }
    expect(selectRows(sel, `${A}/images/a.png`, 'toggle', order)).toBe(sel)
    const collapsed = order.filter((p) => p !== order[1])
    expect(visibleSelection(sel, collapsed)).toEqual([order[3]])
    expect(visibleSelection({ paths: [order[1]], anchor: null }, collapsed)).toBeNull()
    expect(visibleSelection(none, order)).toBeNull()
  })
})

describe('拖哪些、能不能放', () => {
  const types: Record<string, 'file' | 'dir'> = { [`${A}/docs`]: 'dir', [`${A}/docs/x.md`]: 'file', [`${A}/images`]: 'dir', [`${A}/笔记.md`]: 'file', [`${A}/gone.md`]: 'file' }
  const typeOf = (p: string): 'file' | 'dir' | undefined => types[p]
  const can = (p: string): boolean => p !== `${A}/gone.md`

  it('拖选中的一行就拖所有选中的（文件夹里面的不重复），拖没选中的只拖它；已删除的不拖', () => {
    const sel = [`${A}/docs`, `${A}/docs/x.md`, `${A}/笔记.md`, `${A}/gone.md`]
    expect(dragItemsOf(sel, `${A}/笔记.md`, typeOf, can)).toEqual([
      { path: `${A}/docs`, type: 'dir' },
      { path: `${A}/笔记.md`, type: 'file' }
    ])
    expect(dragItemsOf(sel, `${A}/images`, typeOf, can)).toEqual([{ path: `${A}/images`, type: 'dir' }])
    expect(dragItemsOf(null, `${A}/笔记.md`, typeOf, can)).toEqual([{ path: `${A}/笔记.md`, type: 'file' }])
    expect(dragItemsOf(null, `${A}/gone.md`, typeOf, can)).toEqual([])
    expect(topLevel([`${A}/docs/x.md`, `${A}/docs`, `${A}/docs`, `${A}/docs2`])).toEqual([`${A}/docs`, `${A}/docs2`])
  })

  it('文件夹不能放进它自己、它里面的文件夹（名字只是前缀相同的可以）；都已经在那里了是 same', () => {
    const docs = { path: `${A}/docs`, type: 'dir' as const }
    const note = { path: `${A}/笔记.md`, type: 'file' as const }
    expect(dropCheck([docs], `${A}/docs`)).toBe('self')
    expect(dropCheck([docs], `${A}/docs/sub/deep`)).toBe('self')
    expect(dropCheck([note, docs], `${A}/docs/sub`)).toBe('self')
    expect(dropCheck([docs], `${A}/docs2`)).toBe('ok')
    expect(dropCheck([docs, note], A)).toBe('same')
    expect(dropCheck([note, { path: `${A}/docs/x.md`, type: 'file' }], A)).toBe('ok')
    expect(dropCheck([{ path: `${A}/docs/x.md`, type: 'file' }], `${A}/docs`)).toBe('same')
  })

  it('dataTransfer：只认文件树里拖出来的类型，读出来的不对就是空的', () => {
    const dt = (types: string[], data = ''): DataTransfer => ({ types, getData: (t: string) => (t === TREE_DRAG_TYPE ? data : '') }) as unknown as DataTransfer
    expect(isTreeDrag(dt([TREE_DRAG_TYPE]))).toBe(true)
    expect(isTreeDrag(dt(['Files']))).toBe(false)
    expect(isTreeDrag(null)).toBe(false)
    // 拖的里面有文件（拖到编辑区上能打开）另外标着
    expect(hasTreeFiles(dt([TREE_DRAG_TYPE, TREE_FILES_TYPE]))).toBe(true)
    expect(hasTreeFiles(dt([TREE_DRAG_TYPE]))).toBe(false)
    expect(hasTreeFiles(undefined)).toBe(false)
    expect(treeDragItems(dt([TREE_DRAG_TYPE], JSON.stringify([{ path: 'a/b.md', type: 'file' }, { path: '', type: 'file' }, { path: 'c', type: 'link' }, 7])))).toEqual([
      { path: 'a/b.md', type: 'file' }
    ])
    expect(treeDragItems(dt([TREE_DRAG_TYPE], '{oops'))).toEqual([])
    expect(treeDragItems(dt([TREE_DRAG_TYPE], '{"path":"a"}'))).toEqual([])
  })
})

describe('重名时怎么问（nextConflict / applyChoice）', () => {
  const c = (from: string, canReplace = true): MoveConflict => ({ from, type: 'file', existing: `${A}/docs/${from.split('/').pop()}`, existingType: 'file', canReplace })
  const list = [c(`${A}/a.md`), c(`${A}/b.md`, false), c(`${A}/c.md`)]

  it('按顺序一个一个问；答了的不再问', () => {
    expect(nextConflict(list, {})).toBe(list[0])
    const r = applyChoice(list, {}, list[0], 'skip', false)
    expect(r).toEqual({ [`${A}/a.md`]: 'skip' })
    expect(nextConflict(list, r)).toBe(list[1])
    expect(nextConflict(list, { ...r, [`${A}/b.md`]: 'keepBoth', [`${A}/c.md`]: 'replace' })).toBeNull()
  })

  it('「对所有冲突都这样」：没问到的都这样；替换时不能替换的那个还要单独问', () => {
    const all = applyChoice(list, {}, list[0], 'keepBoth', true)
    expect(all).toEqual({ [`${A}/a.md`]: 'keepBoth', [`${A}/b.md`]: 'keepBoth', [`${A}/c.md`]: 'keepBoth' })
    const replace = applyChoice(list, {}, list[0], 'replace', true)
    expect(replace).toEqual({ [`${A}/a.md`]: 'replace', [`${A}/c.md`]: 'replace' })
    expect(nextConflict(list, replace)).toBe(list[1])
    // 已经答了的不改
    expect(applyChoice(list, { [`${A}/c.md`]: 'skip' }, list[0], 'replace', true)[`${A}/c.md`]).toBe('skip')
  })
})

describe('移动 / 撤销之后：路径、展开着的文件夹跟着走；提示', () => {
  const moves = [
    { from: `${A}/images`, to: `${A}/docs/images` },
    { from: `${A}/笔记.md`, to: `${A}/docs/笔记 2.md` }
  ]

  it('remapPath：移动了的和它里面的换路径，前缀相同的别的不动', () => {
    expect(remapPath(`${A}/images`, moves)).toBe(`${A}/docs/images`)
    expect(remapPath(`${A}/images/old/b.png`, moves)).toBe(`${A}/docs/images/old/b.png`)
    expect(remapPath(`${A}/images2/x`, moves)).toBe(`${A}/images2/x`)
    expect(remapPath(`${A}/笔记.md`, moves)).toBe(`${A}/docs/笔记 2.md`)
  })

  it('expandedAfter：展开着的跟着走，移过去的所在的文件夹（到作业文件夹为止）都展开', () => {
    expect(expandedAfter([`${A}/images`, `${A}/images/old`, `${A}/other`], moves, moves.map((m) => m.to), A)).toEqual([
      `${A}/docs/images`,
      `${A}/docs/images/old`,
      `${A}/other`,
      `${A}/docs`
    ])
    expect(expandedAfter([], [{ from: `${A}/a.md`, to: `${A}/x/y/a.md` }], [`${A}/x/y/a.md`], A)).toEqual([`${A}/x/y`, `${A}/x`])
  })

  it('撤销：主进程放回去了的（移动后 → 原来的位置）反过来走一遍，回到移动之前', () => {
    const keys = [`${A}/images`, `${A}/images/old`]
    const after = expandedAfter(keys, moves, moves.map((m) => m.to), A)
    const restored = moves.map((m) => ({ from: m.to, to: m.from }))
    const back = expandedAfter(after, restored, restored.map((m) => m.to), A)
    expect(back).toEqual([...keys, `${A}/docs`])
    expect(remapPath(remapPath(`${A}/images/old/b.png`, moves), restored)).toBe(`${A}/images/old/b.png`)
  })

  it('提示：一项 / 几项，重名改了名字、替换了的说一下', () => {
    expect(moveMessage([{ from: `${A}/a.md`, to: `${A}/docs/a.md` }], `${A}/docs`, 0)).toBe('已移到「docs」')
    expect(moveMessage(moves, `${A}/docs`, 0)).toBe('已把 2 项移到「docs」，重名的改叫「笔记 2.md」')
    expect(moveMessage([moves[0]], A, 1)).toBe(`已移到「${A}」，替换了 1 项（原来的会移到废纸篓）`)
    const renamed = [
      { from: 'a/x.md', to: 'b/x 2.md' },
      { from: 'a/y.md', to: 'b/y 2.md' }
    ]
    expect(moveMessage(renamed, 'b', 0)).toBe('已把 2 项移到「b」，2 项重名的名字后面加了编号')
  })
})

describe('拖到两头时自动滚动、拖到编辑区上开在哪', () => {
  it('autoScrollStep：靠边越近越快，中间不滚，文件栏太矮时不滚', () => {
    expect(autoScrollStep(300, 100, 600)).toBe(0)
    expect(autoScrollStep(100, 100, 600)).toBe(-12)
    expect(autoScrollStep(114, 100, 600)).toBe(-6)
    expect(autoScrollStep(40, 100, 600)).toBe(-12)
    expect(autoScrollStep(600, 100, 600)).toBe(12)
    expect(autoScrollStep(586, 100, 600)).toBe(6)
    expect(autoScrollStep(100, 100, 160)).toBe(0)
  })

  it('openZoneOf：不分栏时左半边 / 右半边，分栏时按右边那栏的左边分；没有标签时整块都是这里', () => {
    const area = { left: 300, right: 1100 }
    expect(openZoneOf(400, area, null, false, false)).toBe('main')
    expect(openZoneOf(750, area, null, false, false)).toBe('half')
    expect(openZoneOf(1000, area, null, false, true)).toBe('main')
    expect(openZoneOf(600, area, 640, true, false)).toBe(0)
    expect(openZoneOf(700, area, 640, true, false)).toBe(1)
    expect([groupOfZone('main'), groupOfZone('half'), groupOfZone(0), groupOfZone(1)]).toEqual([0, 1, 0, 1])
  })
})

describe('文件栏里的小判断：点的时候按着哪个键、哪些拖不动、底部的提示', () => {
  it('selectHowOf：⇧ 选一段（同时按着 ⌘ 也是），⌘ / Ctrl 加上去掉，都没按是平常的点', () => {
    const e = (k: Partial<Record<'shiftKey' | 'metaKey' | 'ctrlKey', boolean>>) => ({ shiftKey: false, metaKey: false, ctrlKey: false, ...k })
    expect(selectHowOf(e({}))).toBe('plain')
    expect(selectHowOf(e({ metaKey: true }))).toBe('toggle')
    expect(selectHowOf(e({ ctrlKey: true }))).toBe('toggle')
    expect(selectHowOf(e({ shiftKey: true }))).toBe('range')
    expect(selectHowOf(e({ shiftKey: true, metaKey: true }))).toBe('range')
  })

  it('isGoneNode：已删除的文件；里面全是已删除的文件夹（空文件夹不算）', () => {
    const f = (name: string, gitStatus?: FileNode['gitStatus']): FileNode => ({ name, path: `a/${name}`, type: 'file', ...(gitStatus ? { gitStatus } : {}) })
    const d = (children: FileNode[]): FileNode => ({ name: 'd', path: 'a/d', type: 'dir', children })
    expect(isGoneNode(f('x.md', 'deleted'))).toBe(true)
    expect(isGoneNode(f('x.md', 'modified'))).toBe(false)
    expect(isGoneNode(d([f('x.md', 'deleted'), d([f('y.md', 'deleted')])]))).toBe(true)
    expect(isGoneNode(d([f('x.md', 'deleted'), f('y.md')]))).toBe(false)
    expect(isGoneNode(d([]))).toBe(false)
  })

  it('dropHintOf：在文件栏里拖是移动（不能放进自己里面时红色），从 Finder 拖进来是复制，都没有是 null', () => {
    expect(dropHintOf({ dir: 'a/images', ok: true }, null)).toEqual({ text: '松开鼠标，移到「images」', denied: false })
    expect(dropHintOf({ dir: 'a/images/old', ok: false }, null)).toEqual({ text: '不能把文件夹移到它自己里面', denied: true })
    expect(dropHintOf(null, 'a/docs')).toEqual({ text: '松开鼠标，复制到「docs」文件夹', denied: false })
    expect(dropHintOf(null, null)).toBeNull()
    // 笔记：最外层（''）显示文件夹的名字
    expect(dropHintOf({ dir: '', ok: true }, null, '我的笔记')).toEqual({ text: '松开鼠标，移到「我的笔记」', denied: false })
    expect(dropHintOf(null, '', '我的笔记')).toEqual({ text: '松开鼠标，复制到「我的笔记」文件夹', denied: false })
    expect(moveMessage([{ from: '数学/a.md', to: 'a.md' }], '', 0, '我的笔记')).toBe('已移到「我的笔记」')
  })
})

describe('文件栏的撤销 / 重做：⌘Z / ⇧⌘Z、提示怎么说', () => {
  const key = (k: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing', boolean>> = {}) =>
    historyKeyOf({ key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods })

  it('historyKeyOf：⌘Z 撤销、⇧⌘Z 重做（Windows 上 Ctrl）；别的键、⌥、输入法正在输入时不管', () => {
    expect(key('z', { metaKey: true })).toBe('undo')
    expect(key('Z', { metaKey: true, shiftKey: true })).toBe('redo')
    expect(key('z', { ctrlKey: true })).toBe('undo')
    expect(key('z')).toBeNull()
    expect(key('z', { shiftKey: true })).toBeNull()
    expect(key('z', { metaKey: true, altKey: true })).toBeNull()
    expect(key('y', { metaKey: true })).toBeNull()
    expect(key('z', { metaKey: true, isComposing: true })).toBeNull()
  })

  it('stepLabel / undoneMessage / trashMessage', () => {
    expect(stepLabel('move', ['笔记.md'])).toBe('移动「笔记.md」')
    expect(stepLabel('delete', ['a', 'b', 'c'])).toBe('删除 3 项')
    expect(stepLabel('rename', ['旧.md'])).toBe('重命名「旧.md」')
    expect(stepLabel('create', ['新.md'])).toBe('新建「新.md」')
    expect(stepLabel('import', ['图.png', '资料'])).toBe('复制 2 项')
    expect(stepLabel('move', [])).toBe('移动')
    const r = { kind: 'move' as const, names: ['笔记.md'], moves: [{ from: 'a/d/笔记.md', to: 'a/笔记.md' }], restored: [], removed: [], failed: [] }
    expect(undoneMessage(true, r)).toBe('已撤销：移动「笔记.md」')
    expect(undoneMessage(false, { ...r, kind: 'delete', names: ['a', 'b', 'c'], moves: [], removed: ['a/a'] })).toBe('已重做：删除 3 项')
    const failed = [{ path: 'a/x', error: '「a」里已经有「x」了，没有覆盖它' }]
    expect(undoneMessage(true, { ...r, names: ['笔记.md', 'x'], failed })).toBe('已撤销：移动 2 项，但有 1 项没能撤销：「a」里已经有「x」了，没有覆盖它')
    expect(undoneMessage(false, { ...r, moves: [], failed })).toBe('没能重做：移动「笔记.md」。「a」里已经有「x」了，没有覆盖它')
    expect(trashMessage(1)).toBe('已移到废纸篓')
    expect(trashMessage(3)).toBe('已把 3 项移到废纸篓')
  })
})
