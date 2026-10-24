// 渲染层数据/逻辑 hooks：用一个极简的 hooks 运行时代替 React（项目没有 DOM 测试环境），api / antd / 反馈全部换成假的
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutoRefreshState } from '@shared/types'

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
  app: Record<'getRefreshState' | 'getAutoRefreshState' | 'refreshAll', ReturnType<typeof vi.fn>>
  conflicts: Record<'get' | 'versions' | 'abort' | 'complete', ReturnType<typeof vi.fn>>
  courses: Record<'list', ReturnType<typeof vi.fn>>
  files: Record<'read' | 'write', ReturnType<typeof vi.fn>>
  git: Record<'changes' | 'localChanges' | 'submit' | 'push' | 'log' | 'revertCommit', ReturnType<typeof vi.fn>>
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
    app: { getRefreshState: vi.fn(), getAutoRefreshState: vi.fn(), refreshAll: vi.fn() },
    conflicts: { get: vi.fn(), versions: vi.fn(), abort: vi.fn(), complete: vi.fn() },
    courses: { list: vi.fn(async () => []) },
    files: { read: vi.fn(), write: vi.fn(async () => {}) },
    git: { changes: vi.fn(async () => []), localChanges: vi.fn(), submit: vi.fn(), push: vi.fn(), log: vi.fn(async () => []), revertCommit: vi.fn() }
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

  it('完成合并后没能推送：说清楚提交还只在这台电脑上、老师看不到，去「提交」面板重试推送', async () => {
    const onDone = vi.fn()
    const { useConflictResolver } = await load('hooks/useConflictResolver')
    api.conflicts.get.mockResolvedValue({ ...conflictState, files: [{ ...conflictState.files[0], resolved: true }] })
    api.conflicts.versions.mockResolvedValue({ mine: null, incoming: null, working: text('ok\n') })
    const h = rt.mount(() => useConflictResolver('c1', onDone))
    await flush()
    api.conflicts.complete.mockResolvedValueOnce({ courseId: 'c1', ok: true, newCommits: 0, error: '网络超时' })
    await h.current.complete()
    expect(feedback.warning).toHaveBeenLastCalledWith(
      '合并完成，但没能推送到 GitHub：网络超时。你的提交还只在这台电脑上，老师还看不到；可以到作业的「提交」面板点「重试推送」'
    )
    expect(onDone).toHaveBeenCalledTimes(1)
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

describe('课程卡片「查看是哪些」：点开时才读，状态变了重新读，都交上去了自动收起', () => {
  const status = (dirtyFiles: number, myUnpushedCommits: number, kind = 'ok') => ({ course: { id: 'c1' }, state: { kind }, dirtyFiles, myUnpushedCommits })
  const data = { files: [{ path: 'a/x.md', status: 'modified', dir: 'a' }], totalFiles: 1, commits: [], totalCommits: 0, pushDir: null }

  it('只读展开着的课，同样的数字不重读；读失败保留上次的列表，可以重试', async () => {
    const { useLocalChanges } = await load('components/courses/useLocalChanges')
    api.git.localChanges.mockResolvedValue(data)
    let list = [status(1, 0)]
    const h = rt.mount(() => useLocalChanges(list))
    await flush()
    expect(api.git.localChanges).not.toHaveBeenCalled()
    expect(h.current.view('c1')).toEqual({ loading: true, error: null, data: null })

    h.current.toggle('c1')
    await flush()
    expect(h.current.isOpen('c1')).toBe(true)
    expect(api.git.localChanges).toHaveBeenCalledExactlyOnceWith('c1')
    expect(h.current.view('c1')).toEqual({ loading: false, error: null, data })

    // 同步进度之类的状态事件：数字没变不重读
    list = [status(1, 0)]
    h.rerender()
    await flush()
    expect(api.git.localChanges).toHaveBeenCalledTimes(1)
    // 又改了文件、提交了：重读
    list = [status(2, 1)]
    h.rerender()
    await flush()
    expect(api.git.localChanges).toHaveBeenCalledTimes(2)

    api.git.localChanges.mockRejectedValueOnce(new FakeApiError('仓库损坏'))
    list = [status(2, 1, 'error')]
    h.rerender()
    await flush()
    expect(h.current.view('c1')).toEqual({ loading: false, error: '仓库损坏', data })
    h.current.retry('c1')
    await flush()
    expect(h.current.view('c1')).toEqual({ loading: false, error: null, data })
    expect(api.git.localChanges).toHaveBeenCalledTimes(4)
  })

  it('都提交并推送了自动收起；收起后不再读，再点开重新读', async () => {
    const { useLocalChanges } = await load('components/courses/useLocalChanges')
    api.git.localChanges.mockResolvedValue(data)
    let list = [status(1, 0)]
    const h = rt.mount(() => useLocalChanges(list))
    h.current.toggle('c1')
    await flush()
    list = [status(0, 0)]
    h.rerender()
    await flush()
    expect(h.current.isOpen('c1')).toBe(false)
    expect(api.git.localChanges).toHaveBeenCalledTimes(1)

    list = [status(1, 0)]
    h.rerender()
    await flush()
    expect(api.git.localChanges).toHaveBeenCalledTimes(1)
    h.current.toggle('c1')
    await flush()
    expect(api.git.localChanges).toHaveBeenCalledTimes(2)
    h.current.toggle('c1')
    await flush()
    expect(h.current.isOpen('c1')).toBe(false)
    // 收起时清掉旧列表：再点开从「正在读取…」开始，不会先显示过时的列表
    expect(h.current.view('c1')).toEqual({ loading: true, error: null, data: null })
    list = [status(3, 0)]
    h.rerender()
    await flush()
    expect(api.git.localChanges).toHaveBeenCalledTimes(2)
  })

  it('读到一半收起：回来的结果不要了', async () => {
    const { useLocalChanges } = await load('components/courses/useLocalChanges')
    let release!: (v: unknown) => void
    api.git.localChanges.mockReturnValueOnce(new Promise((r) => (release = r)))
    const list = [status(1, 0)]
    const h = rt.mount(() => useLocalChanges(list))
    h.current.toggle('c1')
    await flush()
    h.current.toggle('c1')
    release(data)
    await flush()
    expect(h.current.view('c1')).toEqual({ loading: true, error: null, data: null })
  })

  it('连着读了两次：只用后一次的结果', async () => {
    const { useLocalChanges } = await load('components/courses/useLocalChanges')
    let release!: (v: unknown) => void
    api.git.localChanges.mockReturnValueOnce(new Promise((r) => (release = r))).mockResolvedValueOnce(data)
    const list = [status(1, 0)]
    const h = rt.mount(() => useLocalChanges(list))
    h.current.toggle('c1')
    await flush()
    h.current.retry('c1')
    await flush()
    release({ ...data, totalFiles: 99 })
    await flush()
    expect(h.current.view('c1')).toEqual({ loading: false, error: null, data })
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

  it('刷新 store：读到定时自动刷新的状态，之后跟着事件更新；读取期间先到的事件不被旧的覆盖', async () => {
    const { useRefresh } = await load('store/refresh')
    api.app.getRefreshState.mockResolvedValue({ running: false, lastAt: null })
    api.app.getAutoRefreshState.mockResolvedValueOnce({ minutes: 30, nextAt: 't1' })
    await useRefresh.getState().load()
    expect(useRefresh.getState().auto).toEqual({ minutes: 30, nextAt: 't1' })
    useRefresh.getState().setAuto({ minutes: 15, nextAt: null })
    expect(useRefresh.getState().auto).toEqual({ minutes: 15, nextAt: null })

    vi.resetModules()
    const fresh = (await load('store/refresh')).useRefresh
    let reply!: (v: unknown) => void
    api.app.getAutoRefreshState.mockReturnValueOnce(new Promise((r) => (reply = r)))
    const loading = fresh.getState().load()
    fresh.getState().setAuto({ minutes: 60, nextAt: 't3' })
    await flush()
    reply({ minutes: 30, nextAt: 't2' })
    await loading
    expect(fresh.getState().auto).toEqual({ minutes: 60, nextAt: 't3' })
  })

  it('顶栏把下一次自动刷新的时间（推迟时在等什么）交给刷新按钮', async () => {
    const auto: AutoRefreshState = { minutes: 30, nextAt: '2026-10-17T03:00:00.000Z' }
    const refresh = { state: { running: false, lastAt: null }, results: null, finished: 0, auto }
    vi.doMock(R + 'store/refresh', () => ({ useRefresh: Object.assign((sel: (s: unknown) => unknown) => sel(refresh), { getState: () => refresh }) }))
    vi.doMock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))
    const { default: GlobalRefresh } = await load('components/RefreshButton')
    const h = rt.mount(() => GlobalRefresh())
    expect(h.current.props.nextAt).toBe('2026-10-17T03:00:00.000Z')
    expect(h.current.props.nextWaiting).toBeUndefined()
    refresh.auto = { ...refresh.auto, waiting: 'offline' }
    h.rerender()
    expect(h.current.props.nextWaiting).toBe('没联网，联网后再自动刷新')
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
