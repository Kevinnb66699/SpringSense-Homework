// 渲染层数据/逻辑 hooks：用一个极简的 hooks 运行时代替 React（项目没有 DOM 测试环境），api / antd / 反馈全部换成假的；window / document 也是假的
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
  function mount<T>(hook: () => T): { readonly current: T; rerender(): void; unmount(): void } {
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
      /** 外部状态（被替换的 store）变了：重新渲染 */
      rerender: render,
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
  app: Record<'getRefreshState' | 'refreshAll', ReturnType<typeof vi.fn>>
  conflicts: Record<'get' | 'versions' | 'abort' | 'complete', ReturnType<typeof vi.fn>>
  courses: Record<'list', ReturnType<typeof vi.fn>>
  files: Record<'read' | 'write', ReturnType<typeof vi.fn>>
  git: Record<'changes' | 'submit' | 'push' | 'log' | 'revertCommit', ReturnType<typeof vi.fn>>
}
let setUnsaved: ReturnType<typeof vi.fn>
let feedback: Record<'success' | 'warning' | 'error' | 'confirm', ReturnType<typeof vi.fn>>
let message: Record<'info' | 'success' | 'warning' | 'error', ReturnType<typeof vi.fn>>
let store: Record<'sync' | 'restoreStash', ReturnType<typeof vi.fn>>
/** useCourses(selector) 看到的课程状态 */
let statuses: unknown[]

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
    app: { getRefreshState: vi.fn(), refreshAll: vi.fn() },
    conflicts: { get: vi.fn(), versions: vi.fn(), abort: vi.fn(), complete: vi.fn() },
    courses: { list: vi.fn(async () => []) },
    files: { read: vi.fn(), write: vi.fn(async () => {}) },
    git: { changes: vi.fn(async () => []), submit: vi.fn(), push: vi.fn(), log: vi.fn(async () => []), revertCommit: vi.fn() }
  }
  setUnsaved = vi.fn()
  feedback = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), confirm: vi.fn(async () => true) }
  message = { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() }
  store = { sync: vi.fn(), restoreStash: vi.fn() }
  statuses = []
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
  vi.doMock(R + 'store/courses', () => ({ useCourses: Object.assign((sel: (s: unknown) => unknown) => sel({ ...store, statuses }), { getState: () => store }) }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  for (const m of ['react', 'antd', 'react-router-dom', R + 'lib/api', R + 'lib/feedback', R + 'store/courses', R + 'store/refresh']) vi.doUnmock(m)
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
  // 设计里 notice 用警告样式的轻提示（lib/feedback 的 warning，停留 10 秒），不再用 antd 的 message.info
  afterEach(() => expect(message.info).not.toHaveBeenCalled())

  it('完成/放弃合并：成功或失败都显示 notice', async () => {
    const onDone = vi.fn()
    const { useConflictResolver } = await load('hooks/useConflictResolver')
    api.conflicts.get.mockResolvedValue({ ...conflictState, files: [{ ...conflictState.files[0], resolved: true }] })
    api.conflicts.versions.mockResolvedValue({ mine: null, incoming: null, working: text('ok\n') })
    const h = rt.mount(() => useConflictResolver('c1', onDone))
    await flush()
    api.conflicts.complete.mockResolvedValueOnce({ courseId: 'c1', ok: true, newCommits: 0, notice: '你的 answer.md 已另存为 answer（我的）.md' })
    await h.current.complete()
    expect(feedback.warning).toHaveBeenLastCalledWith('你的 answer.md 已另存为 answer（我的）.md', { duration: 10 })
    expect(onDone).toHaveBeenCalledTimes(1)
    api.conflicts.abort.mockResolvedValueOnce({ courseId: 'c1', ok: false, newCommits: 0, error: '恢复失败', notice: 'hw1/answer.md 已改名为 answer（我的）.md' })
    await h.current.abort()
    expect(feedback.error).toHaveBeenCalledTimes(1)
    expect(feedback.warning).toHaveBeenLastCalledWith('hw1/answer.md 已改名为 answer（我的）.md', { duration: 10 })
  })

  it('提交并推送、重试推送：显示 SubmitResult.notice', async () => {
    const { useSubmitPanel } = await load('hooks/useSubmitPanel')
    api.git.changes.mockResolvedValue([{ path: 'hw1/a.md', status: 'modified', inAssignment: true }])
    const h = rt.mount(() => useSubmitPanel('c1', 'hw1'))
    await flush()
    api.git.submit.mockResolvedValueOnce({ committed: true, pushed: true, notice: '提交前合并：answer.md 已改名为 answer（我的）.md' })
    await h.current.submit()
    expect(api.git.submit).toHaveBeenCalledWith('c1', { paths: ['hw1/a.md'], message: expect.any(String) })
    expect(feedback.warning).toHaveBeenLastCalledWith('提交前合并：answer.md 已改名为 answer（我的）.md', { duration: 10 })
    api.git.push.mockResolvedValueOnce({ committed: false, pushed: true, notice: '重试推送：b.md 已改名为 b（我的）.md' })
    await h.current.push()
    expect(feedback.warning).toHaveBeenLastCalledWith('重试推送：b.md 已改名为 b（我的）.md', { duration: 10 })
    api.git.push.mockResolvedValueOnce({ committed: false, pushed: true })
    await h.current.push()
    expect(feedback.warning).toHaveBeenCalledTimes(2)
  })

  it('推送失败：记下原因和 git 原始输出（「查看详情」的技术详情），关掉结果卡片后还在，推送成功后清掉', async () => {
    const { useSubmitPanel } = await load('hooks/useSubmitPanel')
    api.git.changes.mockResolvedValue([{ path: 'hw1/a.md', status: 'modified', inAssignment: true }])
    const h = rt.mount(() => useSubmitPanel('c1', 'hw1'))
    await flush()
    expect(h.current.lastPushError).toBeNull()
    const detail = '$ git push origin HEAD:refs/heads/main\nremote: error: GH001: Large files detected.\n ! [remote rejected] HEAD -> main (pre-receive hook declined)'
    api.git.submit.mockResolvedValueOnce({ committed: true, pushed: false, commit: 'abc1234', pushError: '推送被 GitHub 拒绝', pushErrorDetail: detail })
    await h.current.submit()
    await flush()
    expect(h.current.lastPushError).toEqual({ message: '推送被 GitHub 拒绝', detail })
    h.current.clearResult()
    await flush()
    expect(h.current.result).toBeNull()
    expect(h.current.lastPushError).toEqual({ message: '推送被 GitHub 拒绝', detail })
    api.git.push.mockResolvedValueOnce({ committed: false, pushed: true })
    await h.current.push()
    await flush()
    expect(h.current.lastPushError).toBeNull()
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
    expect(feedback.warning).toHaveBeenCalledWith('c.md 已改名为 c（我的）.md', { duration: 10 })
  })

  it('课程同步出现冲突时也显示 notice', async () => {
    const { useSyncCourse } = await load('components/courses/useSyncCourse')
    store.sync.mockResolvedValueOnce({ courseId: 'c1', ok: false, newCommits: 1, conflict: conflictState, notice: 'answer.md 已改名为 answer（我的）.md' })
    await useSyncCourse()('c1')
    expect(feedback.warning).toHaveBeenCalledWith('同步时有文件冲突，请先解决')
    expect(feedback.warning).toHaveBeenCalledWith('answer.md 已改名为 answer（我的）.md', { duration: 10 })
  })
})

describe('全局刷新：启动时自动刷新的结果也显示在顶栏刷新按钮里', () => {
  const status = (id: string, state: unknown) => ({ course: { id, name: `课${id}` }, state })
  const conflict = { courseId: 'A', kind: 'merge', source: 'upstream', files: conflictState.files }

  it('刷新 store：只有结束事件带 results，更新结果并计数；刷新中保留上次的结果；load 不计数', async () => {
    const { useRefresh } = await load('store/refresh')
    const old = [{ courseId: 'A', ok: true, newCommits: 0, notice: '旧的说明' }]
    api.app.getRefreshState.mockResolvedValueOnce({ running: false, lastAt: 't0', results: old })
    await useRefresh.getState().load()
    expect(useRefresh.getState()).toMatchObject({ results: old, finished: 0 })
    useRefresh.getState().setState({ running: true, progress: { done: 0, total: 1 }, lastAt: 't0' })
    expect(useRefresh.getState()).toMatchObject({ state: { running: true }, results: old, finished: 0 })
    const next = [{ courseId: 'A', ok: true, newCommits: 1 }]
    useRefresh.getState().setState({ running: false, lastAt: 't1', results: next })
    expect(useRefresh.getState()).toMatchObject({ state: { running: false, lastAt: 't1' }, results: next, finished: 1 })
  })

  it('刷新结束：notice 用警告提示 10 秒；弹层列出冲突（附 notice）和只有 notice 的课，成功汇总也用这次的结果', async () => {
    statuses = [status('A', { kind: 'conflict', conflict }), status('B', { kind: 'ok' }), status('C', { kind: 'ok' })]
    // 挂载前就结束的刷新（如重新加载页面后从 getRefreshState 读到的）：列在弹层里，但不再提示
    let refresh: Record<string, unknown> = {
      state: { running: false, lastAt: '2026-10-17T02:00:00.000Z' },
      results: [{ courseId: 'B', ok: true, newCommits: 0, notice: '旧的说明' }],
      finished: 0
    }
    const useRefresh = Object.assign((sel: (s: unknown) => unknown) => sel(refresh), { getState: () => refresh })
    vi.doMock(R + 'store/refresh', () => ({ useRefresh }))
    vi.doMock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))
    const { default: GlobalRefresh } = await load('components/RefreshButton')
    const h = rt.mount(() => GlobalRefresh())
    await flush()
    expect(feedback.warning).not.toHaveBeenCalled()
    expect(h.current.props.problems).toEqual([
      expect.objectContaining({ courseId: 'A', kind: 'conflict', message: '课程库的更新和你的修改冲突（1 个文件）', notice: undefined }),
      expect.objectContaining({ courseId: 'B', kind: 'notice', message: '旧的说明' })
    ])

    // 启动时的自动刷新结束（主进程的 refresh-state 事件带上了结果）
    const renamed = '课程库新增的 hw/a.md 与你未提交的文件同名，你的文件已改名为 hw/a（我的）.md'
    refresh = {
      state: { running: false, lastAt: '2026-10-17T03:00:00.000Z' },
      results: [
        { courseId: 'A', ok: false, newCommits: 1, conflict, notice: renamed },
        { courseId: 'B', ok: true, newCommits: 0, notice: 'b.md 已改名为 b（我的）.md' },
        { courseId: 'C', ok: true, newCommits: 2 }
      ],
      finished: 1
    }
    h.rerender()
    await flush()
    expect(feedback.warning).toHaveBeenCalledTimes(2)
    expect(feedback.warning).toHaveBeenCalledWith(`课A：${renamed}`, { duration: 10 })
    expect(feedback.warning).toHaveBeenCalledWith('课B 已同步。b.md 已改名为 b（我的）.md', { duration: 10 })
    const p = h.current.props
    expect(p.problems).toEqual([
      expect.objectContaining({ courseId: 'A', kind: 'conflict', notice: renamed }),
      expect.objectContaining({ courseId: 'B', kind: 'notice', message: 'b.md 已改名为 b（我的）.md' })
    ])
    expect(p.okCount).toBe(1)
    expect(p.okSummary).toBe('课C 拉取了 2 个更新。')

    // 没有新的刷新结束：不重复提示
    h.rerender()
    await flush()
    expect(feedback.warning).toHaveBeenCalledTimes(2)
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

describe('实际用时（useActiveTime）：窗口在前台、有操作的时间；每分钟、到后台、离开作业时报给主进程', () => {
  const KEY = 'c1/assignment-01'
  const S = 1000
  let focused: boolean
  let doc: EventTarget & { visibilityState: string; hasFocus(): boolean; activeElement: { tagName: string } | null }
  let win: EventTarget
  let addTime: ReturnType<typeof vi.fn>
  let idleMs: ReturnType<typeof vi.fn>
  let setSpent: ReturnType<typeof vi.fn>
  const fire = (target: EventTarget, type: string): void => void target.dispatchEvent(new Event(type))
  /** 假时钟往前走（每分钟的 setInterval 跟着走），再等报给主进程的 Promise */
  const pass = async (ms: number): Promise<void> => {
    vi.advanceTimersByTime(ms)
    await flush()
  }
  const reported = (): unknown[] => addTime.mock.calls.map((c) => c[1])

  beforeEach(() => {
    // 只换掉 setInterval 和 Date：flush() 用的 setTimeout 还是真的
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: 0 })
    focused = true
    win = new EventTarget()
    doc = Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => focused, activeElement: null })
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', doc)
    let total = 0
    addTime = vi.fn(async (_key: string, ms: number) => (total += ms))
    idleMs = vi.fn(async () => 0)
    setSpent = vi.fn()
    Object.assign(api, { assignments: { addTime } })
    Object.assign(api.app, { idleMs })
    vi.doMock(R + 'store/assignments', () => ({ useAssignments: { getState: () => ({ setSpent }) } }))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.doUnmock(R + 'store/assignments')
  })

  it('有操作的时间每分钟报一次；窗口到后台马上报，后台的时间不算；离开作业时报最后一段，之后不再记', async () => {
    const { useActiveTime } = await load('hooks/useActiveTime')
    const h = rt.mount(() => useActiveTime(KEY, true))
    await pass(30 * S)
    fire(win, 'keydown')
    await pass(30 * S)
    expect(reported()).toEqual([30 * S])
    expect(setSpent).toHaveBeenLastCalledWith(KEY, 30 * S)

    // 第 30 秒到第 80 秒都在操作（上一分钟报的是第 0 到 30 秒）
    await pass(20 * S)
    fire(win, 'pointermove')
    focused = false
    fire(win, 'blur')
    await flush()
    expect(reported()).toEqual([30 * S, 50 * S])
    // 在别的程序里：操作不算，每分钟也不报
    await pass(4 * 60 * S)
    fire(win, 'keydown')
    await pass(60 * S)
    expect(reported()).toHaveLength(2)

    focused = true
    fire(win, 'focus')
    await pass(10 * S)
    fire(win, 'wheel')
    await pass(5 * S)
    h.unmount()
    await flush()
    expect(reported()).toEqual([30 * S, 50 * S, 15 * S])
    expect(setSpent).toHaveBeenLastCalledWith(KEY, 95 * S)
    fire(win, 'keydown')
    await pass(2 * 60 * S)
    expect(reported()).toHaveLength(3)
  })

  it('报给主进程失败：放回去，下次一起报；enabled = false 时不记', async () => {
    const { useActiveTime } = await load('hooks/useActiveTime')
    addTime.mockRejectedValueOnce(new Error('磁盘已满'))
    const h = rt.mount(() => useActiveTime(KEY, true))
    await pass(40 * S)
    fire(win, 'keydown')
    await pass(20 * S)
    await pass(20 * S)
    fire(win, 'keydown')
    await pass(40 * S)
    expect(reported()).toEqual([40 * S, 80 * S])
    h.unmount()
    await flush()
    expect(reported()).toEqual([40 * S, 80 * S, 40 * S])

    const off = rt.mount(() => useActiveTime(KEY, false))
    fire(win, 'keydown')
    await pass(2 * 60 * S)
    off.unmount()
    expect(reported()).toHaveLength(3)
  })

  it('点进 PDF 预览（iframe）：窗口收到 blur 但还在前台，不算离开；里面的操作按整台电脑的空闲时间算；焦点在里面时切到别的程序，那段不算', async () => {
    const { useActiveTime } = await load('hooks/useActiveTime')
    const h = rt.mount(() => useActiveTime(KEY, true))
    await pass(10 * S)
    // 点进 PDF：焦点到了 iframe，document.hasFocus() 仍为 true
    doc.activeElement = { tagName: 'IFRAME' }
    fire(win, 'blur')
    await flush()
    expect(reported()).toEqual([])
    expect(idleMs).not.toHaveBeenCalled()

    // 第 1 分钟：20 秒前还在 PDF 里滚动 → 算到第 40 秒
    idleMs.mockResolvedValueOnce(20 * S)
    await pass(50 * S)
    expect(reported()).toEqual([40 * S])
    // 第 2 分钟：80 秒没动了（最后一次还是第 40 秒），不重复算
    idleMs.mockResolvedValueOnce(80 * S)
    await pass(60 * S)
    expect(reported()).toEqual([40 * S])
    // 第 3 分钟：10 秒前又滚动了 → 第 40 到 170 秒都算（间隔不超过 5 分钟）
    idleMs.mockResolvedValueOnce(10 * S)
    await pass(60 * S)
    expect(reported()).toEqual([40 * S, 130 * S])
    // 太久没动（超过 5 分钟）：不算
    idleMs.mockResolvedValueOnce(6 * 60 * S)
    await pass(60 * S)
    expect(reported()).toHaveLength(2)

    // 5 秒前又动了：第 170 到 295 秒算
    idleMs.mockResolvedValueOnce(5 * S)
    await pass(60 * S)
    expect(reported()).toEqual([40 * S, 130 * S, 125 * S])
    // 焦点还在 PDF 里时切到了别的程序（收不到 blur）：下一分钟发现不在前台，第 295 秒之后的不算
    focused = false
    await pass(60 * S)
    focused = true
    doc.activeElement = null
    fire(win, 'focus')
    await pass(10 * S)
    fire(win, 'keydown')
    h.unmount()
    await flush()
    expect(reported()).toEqual([40 * S, 130 * S, 125 * S, 10 * S])
    expect(idleMs).toHaveBeenCalledTimes(5)
  })
})
