// 表格的行和列（#45，tableActions.ts）里不碰 DOM 的部分：认快捷键、哪些不能做。改表格本身（交给 Vditor、补的几处、光标）在 e2e/table-rows-columns.spec.ts
import { describe, expect, it, vi } from 'vitest'
import { blockedReason, tableActionOfKey, TABLE_ACTIONS, type TableCell } from '../../src/renderer/src/components/workspace/tableActions'

// editorKeys.ts（isMod）、tableActions.ts 一加载就读 navigator 看是不是 macOS：在 macOS 上（node 里没有 navigator）
vi.hoisted(() => vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel' }))

const key = (k: string, mods: { shift?: boolean; alt?: boolean; ctrl?: boolean; meta?: boolean } = {}): KeyboardEvent =>
  ({ key: k, metaKey: mods.meta ?? true, shiftKey: !!mods.shift, altKey: !!mods.alt, ctrlKey: !!mods.ctrl }) as KeyboardEvent

describe('表格的快捷键', () => {
  it('Vditor 的那几个都认，⇧ 时 + _（有的键盘、系统给的）也认；大写字母一样', () => {
    expect(tableActionOfKey(key('='))).toBe('rowBelow')
    expect(tableActionOfKey(key('-'))).toBe('deleteRow')
    expect(tableActionOfKey(key('f', { shift: true }))).toBe('rowAbove')
    expect(tableActionOfKey(key('F', { shift: true }))).toBe('rowAbove')
    expect(tableActionOfKey(key('g', { shift: true }))).toBe('colLeft')
    expect(tableActionOfKey(key('=', { shift: true }))).toBe('colRight')
    expect(tableActionOfKey(key('+', { shift: true }))).toBe('colRight')
    expect(tableActionOfKey(key('-', { shift: true }))).toBe('deleteCol')
    expect(tableActionOfKey(key('_', { shift: true }))).toBe('deleteCol')
    expect(tableActionOfKey(key('l', { shift: true }))).toBe('alignLeft')
    expect(tableActionOfKey(key('c', { shift: true }))).toBe('alignCenter')
    expect(tableActionOfKey(key('r', { shift: true }))).toBe('alignRight')
  })

  it('别的不认：没有 ⌘、带了 ⌥、macOS 上的 Ctrl，⌘F ⌘C ⌘G（查找、拷贝、行内代码）', () => {
    expect(tableActionOfKey(key('=', { meta: false }))).toBeNull()
    expect(tableActionOfKey(key('=', { alt: true }))).toBeNull()
    expect(tableActionOfKey(key('=', { meta: false, ctrl: true }))).toBeNull()
    for (const k of ['f', 'c', 'g', 'l', 'r', 'z']) expect(tableActionOfKey(key(k)), k).toBeNull()
    expect(tableActionOfKey(key('z', { shift: true }))).toBeNull()
  })

  it('工具条、菜单里写的快捷键和认的一样', () => {
    const symbol = (keys: string): KeyboardEvent => key(keys.slice(-1), { shift: keys.startsWith('⇧') })
    for (const a of TABLE_ACTIONS) expect(tableActionOfKey(symbol(a.keys)), a.keys).toBe(a.action)
  })
})

describe('不能做的', () => {
  const at = (header: boolean, columns: number): TableCell => ({ header, columns, row: header ? 0 : 1, col: 0, align: null }) as unknown as TableCell
  it('表头那一行不能删行，只剩一列不能删列；别的都能做', () => {
    expect(blockedReason('deleteRow', at(true, 2))).toMatch(/表头/)
    expect(blockedReason('deleteRow', at(false, 2))).toBeNull()
    expect(blockedReason('deleteCol', at(false, 1))).toMatch(/只剩一列/)
    expect(blockedReason('deleteCol', at(true, 2))).toBeNull()
    for (const a of TABLE_ACTIONS.filter((x) => !x.action.startsWith('delete'))) expect(blockedReason(a.action, at(true, 1)), a.action).toBeNull()
  })
})
