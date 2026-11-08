// Markdown 编辑器的撤销（markdownUndo.ts）：用一个照 Vditor 的撤销（node_modules/vditor/src/ts/undo/index.ts）做的小模型——
// 每次改动后 Vditor 重新定一次计时（ir.processTimeoutId 换了），停够 800ms 时到时记一步；撤销、重做自己也定一次计时，到时不记。
// 刚打完字就撤销：先把还没记下的这一段记成一步，只撤掉它，重做还回来；撤销后打了字再重做：字不丢；没有新改动时撤销、重做不多记一步；
// 第一次改动之前（按键、点击、粘贴…）还没记下打开时的样子就马上记下、清掉打开时的那次计时；Vditor 给打开时的样子补光标只在它记得上时交给它；
// ⌘Z 的按键先记下（撤销按钮灰着时 Vditor 不调撤销），macOS 上的 Ctrl+Z（不撤销）不记；base 刚在这个按键里记下时 Vditor 补光标不再记一遍
import type Vditor from 'vditor'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isUndoKey, keepUndo } from '../../src/renderer/src/components/workspace/markdownUndo'

// editorKeys.ts（isMod）一加载就读 navigator 看是不是 macOS：在 macOS 上（node 里没有 navigator）
vi.hoisted(() => vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }))

/** Vditor 撤销的小模型：栈里放整篇的字（真的是补丁），记一步、撤销、重做和它一样 */
function fakeEditor(text = 'start') {
  const doc = { text }
  const ir = { processTimeoutId: 1, element: {} }
  const stack = { undoStack: [] as string[], redoStack: [] as string[], lastText: '', hasUndo: false }
  const undo = {
    ir: stack,
    addToUndoStack() {
      if (doc.text === stack.lastText && stack.undoStack.length) return
      stack.lastText = doc.text
      stack.undoStack.push(doc.text)
      if (stack.hasUndo) {
        stack.redoStack = []
        stack.hasUndo = false
      }
    },
    undo() {
      if (stack.undoStack.length < 2) return
      stack.redoStack.push(stack.undoStack.pop()!)
      doc.text = stack.lastText = stack.undoStack[stack.undoStack.length - 1]
      stack.hasUndo = true
      ir.processTimeoutId++
    },
    redo() {
      const state = stack.redoStack.pop()
      if (!state) return
      stack.undoStack.push(state)
      doc.text = stack.lastText = state
      ir.processTimeoutId++
    },
    recordFirstPosition: vi.fn()
  }
  const v = { undo, ir } as unknown as Vditor['vditor']
  return {
    v,
    doc,
    stack,
    /** 打字：内容变了，Vditor 重新定计时 */
    type(s: string) {
      doc.text += s
      ir.processTimeoutId++
    },
    /** 停够了 800ms：计时到了，Vditor 记一步（经过 v.undo，和 Vditor 一样） */
    idle() {
      v.undo!.addToUndoStack(v)
    },
    undo: () => v.undo!.undo(v),
    redo: () => v.undo!.redo(v)
  }
}

/** 编辑器外层收到的事件（node 里没有 KeyboardEvent：带上要看的几个字段） */
function fire(target: EventTarget, type: string, key: Partial<KeyboardEvent> = {}): KeyboardEvent {
  const e = Object.assign(new Event(type), { key: '', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, ...key })
  target.dispatchEvent(e)
  return e as unknown as KeyboardEvent
}

beforeEach(() => {
  // 光标不在编辑区里（node 里没有选区）
  vi.stubGlobal('getSelection', () => null)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('撤销前先记下还没记下的改动', () => {
  it('停够了的一段、刚打的一段：撤销只撤掉刚打的，重做还回来，再撤再重做每段各一步', () => {
    const ed = fakeEditor()
    keepUndo(ed.v, new EventTarget())
    ed.idle()
    ed.type(' AAA')
    ed.idle()
    ed.type(' BBB')
    ed.undo()
    expect(ed.doc.text).toBe('start AAA')
    ed.redo()
    expect(ed.doc.text).toBe('start AAA BBB')
    ed.undo()
    ed.undo()
    expect(ed.doc.text).toBe('start')
    ed.undo()
    expect(ed.doc.text).toBe('start')
    ed.redo()
    ed.redo()
    expect(ed.doc.text).toBe('start AAA BBB')
    expect(ed.stack.undoStack).toEqual(['start', 'start AAA', 'start AAA BBB'])
  })

  it('撤销后又打了字再重做：字不丢（没有能重做的了），撤销只撤掉它', () => {
    const ed = fakeEditor()
    keepUndo(ed.v, new EventTarget())
    ed.idle()
    ed.type(' AAA')
    ed.idle()
    ed.type(' BBB')
    ed.idle()
    ed.undo()
    ed.type(' CCC')
    ed.redo()
    expect(ed.doc.text).toBe('start AAA CCC')
    expect(ed.stack.redoStack).toEqual([])
    ed.undo()
    expect(ed.doc.text).toBe('start AAA')
  })

  it('没有新改动时不多记：撤销、重做自己定的计时不算改动，计时到了也不记', () => {
    const ed = fakeEditor()
    keepUndo(ed.v, new EventTarget())
    ed.idle()
    ed.type(' AAA')
    ed.idle()
    ed.undo()
    ed.undo()
    expect(ed.stack.undoStack).toEqual(['start'])
    ed.redo()
    expect(ed.stack.undoStack).toEqual(['start', 'start AAA'])
    expect(ed.stack.redoStack).toEqual([])
    ed.redo()
    expect(ed.doc.text).toBe('start AAA')
  })

  it('打开时的样子还没记下时撤销：什么都不做（第一次改动前已经记下了，这时还空着就是没改过）', () => {
    const ed = fakeEditor()
    keepUndo(ed.v, new EventTarget())
    ed.undo()
    expect(ed.stack.undoStack).toEqual([])
    expect(ed.doc.text).toBe('start')
  })
})

describe('第一次改动前记下打开时的样子', () => {
  it('打开后马上打字（打开时的计时还没到）：按键时先记下，撤销回到打开时的样子；打开时的那次计时清掉', () => {
    const clear = vi.spyOn(globalThis, 'clearTimeout')
    const ed = fakeEditor()
    const target = new EventTarget()
    keepUndo(ed.v, target)
    fire(target, 'keydown', { key: ' ' })
    expect(ed.stack.undoStack).toEqual(['start'])
    expect(clear).toHaveBeenCalledWith(1)
    ed.type(' fast')
    ed.idle()
    ed.undo()
    expect(ed.doc.text).toBe('start')
    ed.redo()
    expect(ed.doc.text).toBe('start fast')
  })

  it.each(['beforeinput', 'paste', 'cut', 'drop', 'click', 'compositionstart'])('%s 之前也先记下', (type) => {
    const ed = fakeEditor()
    const target = new EventTarget()
    keepUndo(ed.v, target)
    fire(target, type)
    expect(ed.stack.undoStack).toEqual(['start'])
  })

  it('已经记下了就不动：不再记、不清计时', () => {
    const ed = fakeEditor()
    const target = new EventTarget()
    keepUndo(ed.v, target)
    ed.idle()
    ed.type(' AAA')
    const clear = vi.spyOn(globalThis, 'clearTimeout')
    fire(target, 'keydown', { key: 'b' })
    expect(ed.stack.undoStack).toEqual(['start'])
    expect(clear).not.toHaveBeenCalled()
  })

  it('打开时的计时已经被改动换掉了：不去清它（那是改动的计时，到时要报告内容）', () => {
    const ed = fakeEditor()
    const kept = keepUndo(ed.v, new EventTarget())
    ed.type('x')
    const clear = vi.spyOn(globalThis, 'clearTimeout')
    kept.base()
    expect(clear).not.toHaveBeenCalled()
  })
})

describe('Vditor 给打开时的样子补上光标（recordFirstPosition）', () => {
  it('只在撤销栈里只有打开时的样子、之后还没改过时交给它；改了、记了第二步、撤销回来之后都不交给它', () => {
    const ed = fakeEditor()
    const first = ed.v.undo!.recordFirstPosition as ReturnType<typeof vi.fn>
    keepUndo(ed.v, new EventTarget())
    const press = (): void => ed.v.undo!.recordFirstPosition(ed.v, {} as KeyboardEvent)
    press()
    expect(first).not.toHaveBeenCalled()
    ed.idle()
    press()
    expect(first).toHaveBeenCalledTimes(1)
    ed.type(' AAA')
    press()
    ed.idle()
    press()
    ed.undo()
    press()
    expect(first).toHaveBeenCalledTimes(1)
  })

  it('base 刚在这个按键里记下打开时的样子（光标就是现在的）：同一个按键里不再交给它（长文件少复制两遍编辑区）；下一个按键照常交给它', () => {
    const ed = fakeEditor()
    const first = ed.v.undo!.recordFirstPosition as ReturnType<typeof vi.fn>
    const target = new EventTarget()
    keepUndo(ed.v, target)
    const key = fire(target, 'keydown', { key: 'PageDown' })
    expect(ed.stack.undoStack).toEqual(['start'])
    ed.v.undo!.recordFirstPosition(ed.v, key)
    expect(first).not.toHaveBeenCalled()
    const next = fire(target, 'keydown', { key: 'PageDown' })
    ed.v.undo!.recordFirstPosition(ed.v, next)
    expect(first).toHaveBeenCalledTimes(1)
    expect(first).toHaveBeenCalledWith(ed.v, next)
  })

  it('点击时记下的（不是按键）：之后第一次按键照常交给它', () => {
    const ed = fakeEditor()
    const first = ed.v.undo!.recordFirstPosition as ReturnType<typeof vi.fn>
    const target = new EventTarget()
    keepUndo(ed.v, target)
    fire(target, 'click')
    const key = fire(target, 'keydown', { key: 'ArrowLeft' })
    ed.v.undo!.recordFirstPosition(ed.v, key)
    expect(first).toHaveBeenCalledTimes(1)
  })
})

describe('⌘Z 的按键', () => {
  it('先记下还没记下的一段（栈里只有打开时的样子时 Vditor 的撤销按钮是灰的，不会调撤销）', () => {
    const ed = fakeEditor()
    const target = new EventTarget()
    keepUndo(ed.v, target)
    fire(target, 'keydown', { key: ' ' })
    ed.type(' fast')
    fire(target, 'keydown', { key: 'z', metaKey: true })
    expect(ed.stack.undoStack).toEqual(['start', 'start fast'])
  })

  it('输入法正在输入、⇧⌘Z、别的键、macOS 上的 Ctrl+Z（Vditor 不撤销）：不记，打了一半的一段不被截成一步', () => {
    const ed = fakeEditor()
    const target = new EventTarget()
    keepUndo(ed.v, target)
    ed.idle()
    ed.type(' fast')
    fire(target, 'keydown', { key: 'z', metaKey: true, isComposing: true })
    fire(target, 'keydown', { key: 'z', metaKey: true, shiftKey: true })
    fire(target, 'keydown', { key: 'b', metaKey: true })
    fire(target, 'keydown', { key: 'z', ctrlKey: true })
    expect(ed.stack.undoStack).toEqual(['start'])
  })
})

type Mods = Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>>
const keyOf = (key: string, mods: Mods = {}): KeyboardEvent => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods }) as KeyboardEvent

describe('isUndoKey（和 Vditor 认的撤销键一样）', () => {
  it('macOS：⌘Z（大小写都算）；Ctrl+Z、⌃⌘Z、⇧⌘Z、⌥⌘Z、Z 不算', () => {
    const k = (key: string, mods?: Mods): boolean => isUndoKey(keyOf(key, mods))
    expect(k('z', { metaKey: true })).toBe(true)
    expect(k('Z', { metaKey: true })).toBe(true)
    expect(k('z', { ctrlKey: true })).toBe(false)
    expect(k('z', { metaKey: true, ctrlKey: true })).toBe(false)
    expect(k('z', { metaKey: true, shiftKey: true })).toBe(false)
    expect(k('z', { metaKey: true, altKey: true })).toBe(false)
    expect(k('z')).toBe(false)
    expect(k('y', { metaKey: true })).toBe(false)
  })

  it('Windows：Ctrl+Z（大小写都算）；Win+Z、Ctrl+⇧Z 不算', async () => {
    vi.resetModules()
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
    const win = await import('../../src/renderer/src/components/workspace/markdownUndo')
    const k = (key: string, mods?: Mods): boolean => win.isUndoKey(keyOf(key, mods))
    expect(k('z', { ctrlKey: true })).toBe(true)
    expect(k('Z', { ctrlKey: true })).toBe(true)
    expect(k('z', { metaKey: true })).toBe(false)
    expect(k('z', { ctrlKey: true, shiftKey: true })).toBe(false)
  })
})
