// 渲染层数据/逻辑 hooks：用一个极简的 hooks 运行时代替 React（项目没有 DOM 测试环境），api / antd / 反馈全部换成假的
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Cell {
  state?: unknown
  setState?: (v: unknown) => void
  ref?: { current: unknown }
  fn?: unknown
  deps?: readonly unknown[]
  cleanup?: unknown
}

/**
 * 只支持一个组件的 hooks 运行时，实现被测 hooks 用到的 useState / useRef / useCallback / useEffect：
 * 状态更新后在微任务里重新渲染；effect 在渲染后按声明顺序执行；卸载时按声明顺序执行清理
 */
function createHookRuntime() {
  const cells: Cell[] = []
  let index = 0
  let effects: (() => void)[] = []
  let rerender: (() => void) | null = null
  let scheduled = false
  const next = (): Cell => (cells[index++] ??= {})
  const same = (a?: readonly unknown[], b?: readonly unknown[]): boolean =>
    !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
  const schedule = (): void => {
    if (scheduled || !rerender) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      rerender?.()
    })
  }
  const react = {
    useState(init: unknown) {
      const c = next()
      if (!c.setState) {
        c.state = typeof init === 'function' ? (init as () => unknown)() : init
        c.setState = (v) => {
          const s = typeof v === 'function' ? (v as (prev: unknown) => unknown)(c.state) : v
          if (Object.is(s, c.state)) return
          c.state = s
          schedule()
        }
      }
      return [c.state, c.setState]
    },
    useRef(init: unknown) {
      const c = next()
      c.ref ??= { current: init }
      return c.ref
    },
    useCallback(fn: unknown, deps: readonly unknown[]) {
      const c = next()
      if (!c.fn || !same(c.deps, deps)) {
        c.fn = fn
        c.deps = deps
      }
      return c.fn
    },
    useEffect(fn: () => unknown, deps?: readonly unknown[]) {
      const c = next()
      if (same(c.deps, deps)) return
      c.deps = deps
      effects.push(() => {
        if (typeof c.cleanup === 'function') c.cleanup()
        c.cleanup = fn()
      })
    }
  }
  function mount<T>(hook: () => T): { readonly current: T; unmount(): void } {
    let current!: T
    const render = (): void => {
      index = 0
      current = hook()
      const run = effects
      effects = []
      for (const e of run) e()
    }
    rerender = render
    render()
    return {
      get current() {
        return current
      },
      unmount() {
        rerender = null
        for (const c of cells) if (typeof c.cleanup === 'function') c.cleanup()
      }
    }
  }
  return { react, mount }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

class FakeApiError extends Error {
  constructor(
    message: string,
    public readonly detail?: string
  ) {
    super(message)
  }
}

let rt: ReturnType<typeof createHookRuntime>
let saveHandlers: Set<() => Promise<boolean>>
let api: {
  conflicts: Record<'get' | 'versions' | 'abort' | 'complete', ReturnType<typeof vi.fn>>
  courses: Record<'list', ReturnType<typeof vi.fn>>
  files: Record<'read' | 'write', ReturnType<typeof vi.fn>>
  git: Record<'changes' | 'submit' | 'push' | 'log' | 'revertCommit', ReturnType<typeof vi.fn>>
}
let setUnsaved: ReturnType<typeof vi.fn>
let feedback: Record<'success' | 'warning' | 'error' | 'confirm', ReturnType<typeof vi.fn>>
let message: Record<'info' | 'success' | 'warning' | 'error', ReturnType<typeof vi.fn>>
let store: Record<'sync' | 'restoreStash', ReturnType<typeof vi.fn>>

const R = '../src/renderer/src/'

/** 动态导入渲染层模块（路径不是字面量：渲染层文件不属于 tsconfig.node.json 的类型检查范围） */
const load = async (path: string): Promise<any> => import(R + path)

/** 模拟主进程关闭窗口前的"全部保存"（与 preload 一致：没有注册保存函数算失败） */
const saveAll = async (): Promise<boolean> =>
  saveHandlers.size > 0 && (await Promise.all([...saveHandlers].map((h) => h()))).every((r) => r === true)
const lastUnsaved = (): unknown => setUnsaved.mock.calls.at(-1)?.[0]
const text = (content: string): { kind: 'text'; content: string } => ({ kind: 'text', content })

beforeEach(() => {
  vi.resetModules()
  rt = createHookRuntime()
  saveHandlers = new Set()
  api = {
    conflicts: { get: vi.fn(), versions: vi.fn(), abort: vi.fn(), complete: vi.fn() },
    courses: { list: vi.fn(async () => []) },
    files: { read: vi.fn(), write: vi.fn(async () => {}) },
    git: { changes: vi.fn(async () => []), submit: vi.fn(), push: vi.fn(), log: vi.fn(async () => []), revertCommit: vi.fn() }
  }
  setUnsaved = vi.fn()
  feedback = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), confirm: vi.fn(async () => true) }
  message = { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() }
  store = { sync: vi.fn(), restoreStash: vi.fn() }
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
  vi.doMock('react', () => rt.react)
  vi.doMock('antd', () => ({ App: { useApp: () => ({ message, modal: {} }) } }))
  vi.doMock(R + 'lib/api', () => ({
    api,
    ApiError: FakeApiError,
    setUnsaved,
    onSaveAllRequest: (h: () => Promise<boolean>) => {
      saveHandlers.add(h)
      return () => saveHandlers.delete(h)
    }
  }))
  vi.doMock(R + 'lib/feedback', () => ({ useFeedback: () => feedback }))
  vi.doMock(R + 'store/courses', () => ({ useCourses: { getState: () => store } }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  for (const m of ['react', 'antd', R + 'lib/api', R + 'lib/feedback', R + 'store/courses']) vi.doUnmock(m)
})

const conflictState = {
  kind: 'merge',
  files: [{ path: 'README.md', binary: false, mineExists: true, incomingExists: true, baseExists: true, resolved: false }]
}

/** 打开解决冲突页，对 README.md 开始手动编辑并改动草稿 */
async function editingConflict(onDone = vi.fn()) {
  const { useConflictResolver } = await load('hooks/useConflictResolver')
  api.conflicts.get.mockResolvedValue(conflictState)
  api.conflicts.versions.mockResolvedValue({
    mine: text('mine\n'),
    incoming: text('theirs\n'),
    working: text('<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> origin\n')
  })
  const h = rt.mount(() => useConflictResolver('c1', onDone))
  await flush()
  h.current.startEdit()
  await flush()
  h.current.setDraft('<<<<<<< HEAD\nmine 改了一半\n=======\ntheirs\n>>>>>>> origin\n')
  await flush()
  expect(h.current.editing).toBe(true)
  expect(lastUnsaved()).toBe(true)
  return h
}

describe('解决冲突页：放弃/完成合并后不再写回手动编辑的草稿', () => {
  for (const action of ['abort', 'complete'] as const) {
    it(`${action} 返回错误（如恢复暂存失败）：草稿在调用前就丢弃，之后关闭窗口保存、离开页面都不写回文件`, async () => {
      const onDone = vi.fn()
      const h = await editingConflict(onDone)
      let savedDuringCall: boolean | undefined
      api.conflicts[action].mockImplementation(async () => {
        // 主进程处理期间用户关闭窗口 → "全部保存"
        savedDuringCall = await saveAll()
        return { courseId: 'c1', ok: false, newCommits: 0, error: '恢复暂存的修改失败：README.md 挡路' }
      })
      await h.current[action]()
      await flush()
      expect(api.conflicts[action]).toHaveBeenCalledTimes(1)
      expect(savedDuringCall).toBe(true)
      expect(feedback.error).toHaveBeenCalledTimes(1)
      expect(h.current.editing).toBe(false)
      expect(lastUnsaved()).toBe(false)
      expect(await saveAll()).toBe(true)
      h.unmount()
      await flush()
      expect(api.files.write).not.toHaveBeenCalled()
      expect(onDone).not.toHaveBeenCalled()
    })
  }

  it('取消"放弃合并"的确认：草稿保留，离开页面时照常写回文件', async () => {
    const h = await editingConflict()
    feedback.confirm.mockResolvedValueOnce(false)
    await h.current.abort()
    expect(api.conflicts.abort).not.toHaveBeenCalled()
    expect(h.current.editing).toBe(true)
    h.unmount()
    await flush()
    expect(api.files.write).toHaveBeenCalledWith('c1', 'README.md', expect.stringContaining('mine 改了一半'))
  })
})

describe('notice 补充说明（文件被改名另存等）', () => {
  it('完成/放弃合并：成功或失败都显示 notice', async () => {
    const onDone = vi.fn()
    const { useConflictResolver } = await load('hooks/useConflictResolver')
    api.conflicts.get.mockResolvedValue({ ...conflictState, files: [{ ...conflictState.files[0], resolved: true }] })
    api.conflicts.versions.mockResolvedValue({ mine: null, incoming: null, working: text('ok\n') })
    const h = rt.mount(() => useConflictResolver('c1', onDone))
    await flush()
    api.conflicts.complete.mockResolvedValueOnce({ courseId: 'c1', ok: true, newCommits: 0, notice: '你的 answer.md 已另存为 answer（我的）.md' })
    await h.current.complete()
    expect(message.info).toHaveBeenLastCalledWith({ content: '你的 answer.md 已另存为 answer（我的）.md', duration: 10 })
    expect(onDone).toHaveBeenCalledTimes(1)
    api.conflicts.abort.mockResolvedValueOnce({ courseId: 'c1', ok: false, newCommits: 0, error: '恢复失败', notice: 'hw1/answer.md 已改名为 answer（我的）.md' })
    await h.current.abort()
    expect(feedback.error).toHaveBeenCalledTimes(1)
    expect(message.info).toHaveBeenLastCalledWith({ content: 'hw1/answer.md 已改名为 answer（我的）.md', duration: 10 })
  })

  it('提交并推送、重试推送：显示 SubmitResult.notice', async () => {
    const { useSubmitPanel } = await load('hooks/useSubmitPanel')
    api.git.changes.mockResolvedValue([{ path: 'hw1/a.md', status: 'modified', inAssignment: true }])
    const h = rt.mount(() => useSubmitPanel('c1', 'hw1'))
    await flush()
    api.git.submit.mockResolvedValueOnce({ committed: true, pushed: true, notice: '提交前合并：answer.md 已改名为 answer（我的）.md' })
    await h.current.submit()
    expect(api.git.submit).toHaveBeenCalledWith('c1', { paths: ['hw1/a.md'], message: expect.any(String) })
    expect(message.info).toHaveBeenLastCalledWith({ content: '提交前合并：answer.md 已改名为 answer（我的）.md', duration: 10 })
    api.git.push.mockResolvedValueOnce({ committed: false, pushed: true, notice: '重试推送：b.md 已改名为 b（我的）.md' })
    await h.current.push()
    expect(message.info).toHaveBeenLastCalledWith({ content: '重试推送：b.md 已改名为 b（我的）.md', duration: 10 })
    api.git.push.mockResolvedValueOnce({ committed: false, pushed: true })
    await h.current.push()
    expect(message.info).toHaveBeenCalledTimes(2)
  })

  it('推送成功后又改了文件：自动收起"已提交"结果，重新显示提交表单；只提交了一部分时结果保留', async () => {
    const { useSubmitPanel } = await load('hooks/useSubmitPanel')
    const a = { path: 'hw1/a.md', status: 'modified' as const, inAssignment: true }
    const b = { path: 'hw1/b.md', status: 'modified' as const, inAssignment: true }
    api.git.changes.mockResolvedValue([a, b])
    const h = rt.mount(() => useSubmitPanel('c1', 'hw1'))
    await flush()
    h.current.toggle('hw1/b.md', false)
    // 只提交 a，b 还没提交：结果应保留
    api.git.changes.mockResolvedValue([b])
    api.git.submit.mockResolvedValueOnce({ committed: true, pushed: true, commit: 'abc1234' })
    await h.current.submit()
    await flush()
    expect(h.current.result?.pushed).toBe(true)
    // 再次编辑 a：改动列表变了，结果收起
    api.git.changes.mockResolvedValue([a, b])
    await h.current.reload()
    await flush()
    expect(h.current.result).toBeNull()
  })

  it('撤回提交：显示 SubmitResult.notice', async () => {
    const { useCommitHistory } = await load('hooks/useCommitHistory')
    const h = rt.mount(() => useCommitHistory('c1', 'hw1'))
    await flush()
    api.git.revertCommit.mockResolvedValueOnce({ committed: true, pushed: true, notice: 'c.md 已改名为 c（我的）.md' })
    await h.current.revert({ sha: 'abc' })
    expect(feedback.success).toHaveBeenCalled()
    expect(message.info).toHaveBeenCalledWith({ content: 'c.md 已改名为 c（我的）.md', duration: 10 })
  })

  it('课程同步出现冲突时也显示 notice', async () => {
    const { useSyncCourse } = await load('components/courses/useSyncCourse')
    store.sync.mockResolvedValueOnce({ courseId: 'c1', ok: false, newCommits: 1, conflict: conflictState, notice: 'answer.md 已改名为 answer（我的）.md' })
    await useSyncCourse()('c1')
    expect(feedback.warning).toHaveBeenCalledWith('同步时有文件冲突，请先解决')
    expect(message.info).toHaveBeenCalledWith({ content: 'answer.md 已改名为 answer（我的）.md', duration: 10 })
  })
})

describe('离开页面时的自动保存', () => {
  async function editedTab() {
    const { useEditorTabs } = await load('hooks/useEditorTabs')
    api.files.read.mockResolvedValue(text('old'))
    const h = rt.mount(() => useEditorTabs('c1'))
    await h.current.open('hw1/a.md')
    await flush()
    h.current.change('hw1/a.md', 'new')
    await flush()
    expect(lastUnsaved()).toBe(true)
    return h
  }

  it('写完之前主进程仍认为有未保存的修改，关闭窗口时的"全部保存"等它写完', async () => {
    const h = await editedTab()
    let finishWrite!: () => void
    api.files.write.mockImplementationOnce(() => new Promise<void>((r) => (finishWrite = r)))
    h.unmount()
    expect(api.files.write).toHaveBeenCalledWith('c1', 'hw1/a.md', 'new')
    expect(lastUnsaved()).toBe(true)
    let saved: boolean | undefined
    void saveAll().then((ok) => (saved = ok))
    await flush()
    expect(saved).toBeUndefined()
    finishWrite()
    await flush()
    expect(saved).toBe(true)
    expect(lastUnsaved()).toBe(false)
    expect(saveHandlers.size).toBe(0)
    expect(api.files.write).toHaveBeenCalledTimes(1)
  })

  it('自动保存失败：提示用户，"全部保存"报告失败', async () => {
    const h = await editedTab()
    let failWrite!: (err: Error) => void
    api.files.write.mockImplementationOnce(() => new Promise<void>((_r, reject) => (failWrite = reject)))
    h.unmount()
    const saving = saveAll()
    failWrite(new Error('磁盘已满'))
    expect(await saving).toBe(false)
    expect(feedback.error).toHaveBeenCalledWith(expect.objectContaining({ message: '磁盘已满' }), expect.stringContaining('a.md'))
    await flush()
    expect(lastUnsaved()).toBe(false)
  })

  it('解决冲突页离开时写回草稿：写完之前同样算未保存', async () => {
    const h = await editingConflict()
    let finishWrite!: () => void
    api.files.write.mockImplementationOnce(() => new Promise<void>((r) => (finishWrite = r)))
    h.unmount()
    expect(api.files.write).toHaveBeenCalledTimes(1)
    expect(lastUnsaved()).toBe(true)
    finishWrite()
    await flush()
    expect(lastUnsaved()).toBe(false)
  })
})
