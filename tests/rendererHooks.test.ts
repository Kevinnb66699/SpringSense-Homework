// 渲染层数据/逻辑 hooks：用一个极简的 hooks 运行时代替 React（项目没有 DOM 测试环境），api / antd / 反馈全部换成假的；window / document 也是假的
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
  files: Record<'read' | 'write' | 'tree' | 'importData', ReturnType<typeof vi.fn>>
  git: Record<'changes' | 'localChanges' | 'submit' | 'push' | 'log' | 'revertCommit', ReturnType<typeof vi.fn>>
  memos: Record<'list' | 'create' | 'update' | 'delete', ReturnType<typeof vi.fn>>
}
let setUnsaved: ReturnType<typeof vi.fn>
/** bridge.importFiles（拖进来 / 粘贴的本地文件）与 pathForFile */
let importFiles: ReturnType<typeof vi.fn>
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
    files: { read: vi.fn(), write: vi.fn(async () => {}), tree: vi.fn(async () => ({ name: 'a1', path: 'a1', type: 'dir', children: [] })), importData: vi.fn() },
    git: { changes: vi.fn(async () => []), localChanges: vi.fn(), submit: vi.fn(), push: vi.fn(), log: vi.fn(async () => []), revertCommit: vi.fn() },
    memos: { list: vi.fn(async () => []), create: vi.fn(), update: vi.fn(), delete: vi.fn(async () => {}) }
  }
  setUnsaved = vi.fn()
  importFiles = vi.fn()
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
    importFiles,
    // 测试里的「File」带着 path 字段时算有本地路径（Finder 里的文件），和 preload 的 webUtils.getPathForFile 一样
    pathForFile: (f: { path?: string }) => f.path ?? '',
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
  for (const m of ['react', 'antd', 'react-router-dom', R + 'lib/api', R + 'lib/feedback', R + 'store/courses', R + 'store/refresh', R + 'store/memos', R + 'store/assignments'])
    vi.doUnmock(m)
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

/** 测试用的 File：path = 有本地路径（Finder 里的文件），没有 path 的按内容保存 */
const fakeFile = (name: string, opts: { path?: string; type?: string; size?: number } = {}): File =>
  ({ name, type: opts.type ?? '', size: opts.size ?? 3, path: opts.path, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }) as unknown as File

describe('文件树：从 Finder 拖进来 / 粘贴文件', () => {
  async function mountTree(onImported = vi.fn()) {
    const { useFileTree } = await load('hooks/useFileTree')
    const h = rt.mount(() => useFileTree('c1', 'a1', { onImported }))
    await flush()
    return h
  }

  it('本地文件走 bridge.importFiles，没有路径的按内容保存；提示复制到哪里，展开目标文件夹，刷新文件树', async () => {
    const onImported = vi.fn()
    const h = await mountTree(onImported)
    importFiles.mockResolvedValue({ items: [{ path: 'a1/data/答案.md', type: 'file' }, { path: 'a1/data/资料', type: 'dir' }], skipped: [] })
    api.files.importData.mockResolvedValue({ items: [{ path: 'a1/data/web.png', type: 'file' }], skipped: [] })
    api.files.tree.mockClear()
    const local = [fakeFile('答案.md', { path: '/Users/me/答案.md' }), fakeFile('资料', { path: '/Users/me/资料' })]
    await h.current.importFiles('a1/data', [local[0], fakeFile('web.png', { type: 'image/png' }), local[1]])
    expect(importFiles).toHaveBeenCalledWith('c1', 'a1/data', local)
    expect(api.files.importData).toHaveBeenCalledWith('c1', 'a1/data', 'web.png', new Uint8Array([1, 2, 3]))
    expect(feedback.success).toHaveBeenCalledWith('已复制 3 项到 a1/data/')
    expect(feedback.warning).not.toHaveBeenCalled()
    expect(onImported).toHaveBeenCalledWith([
      { path: 'a1/data/答案.md', type: 'file' },
      { path: 'a1/data/资料', type: 'dir' },
      { path: 'a1/data/web.png', type: 'file' }
    ])
    expect(api.files.tree).toHaveBeenCalled()
    await flush()
    expect(h.current.expanded).toEqual(['a1/data'])
  })

  it('重名改名、跳过的项目、被 .gitignore 忽略的文件都说清楚', async () => {
    const h = await mountTree()
    importFiles.mockResolvedValue({
      items: [{ path: 'a1/图（2）.png', type: 'file', renamedFrom: '图.png' }],
      skipped: ['资料/替身', '资料/.git'],
      ignored: ['a1/proj/data.csv', 'a1/proj/build/a.o', 'a1/x.log', 'a1/y.log']
    })
    await h.current.importFiles('a1', [fakeFile('图.png', { path: '/Users/me/图.png' })])
    expect(feedback.success).toHaveBeenCalledWith('已复制到 a1/：那里已经有「图.png」了，复制进来的叫「图（2）.png」')
    expect(feedback.warning).toHaveBeenCalledWith(expect.stringMatching(/^有 2 项没有复制：「资料\/替身」、「资料\/\.git」。替身、符号链接/))
    expect(feedback.warning).toHaveBeenCalledWith(
      '有 4 个文件被 .gitignore 忽略了，提交时不会带上：「proj/data.csv」、「proj/build/a.o」、「x.log」 等。要交的话，请改一下 .gitignore 里的规则'
    )
    // 复制到作业文件夹本身：不用展开
    await flush()
    expect(h.current.expanded).toEqual([])
  })

  it('粘贴：截图（浏览器叫它 image.png）按时间起名，复制到交过来的文件夹（不看之前选中的）；剪贴板里没有文件时提醒', async () => {
    const onImported = vi.fn()
    const h = await mountTree(onImported)
    h.current.select({ name: 'x.md', path: 'a1/data/x.md', type: 'file' })
    await flush()
    api.files.importData.mockImplementation(async (_c: string, dir: string, name: string) => ({ items: [{ path: `${dir}/${name}`, type: 'file' }], skipped: [] }))
    h.current.paste('a1/notes', [fakeFile('image.png', { type: 'image/png' })])
    await flush()
    const [, dir, name] = api.files.importData.mock.calls[0]
    expect(dir).toBe('a1/notes')
    expect(name).toMatch(/^截图 \d{4}-\d\d-\d\d \d\d\.\d\d\.png$/)
    expect(onImported).toHaveBeenCalledWith([{ path: `a1/notes/${name}`, type: 'file' }])

    // 拖进来的同名图片不改名
    api.files.importData.mockClear()
    await h.current.importFiles('a1', [fakeFile('image.png', { type: 'image/png' })])
    expect(api.files.importData.mock.calls[0][2]).toBe('image.png')

    h.current.paste('a1', [])
    expect(feedback.warning).toHaveBeenCalledWith(expect.stringContaining('剪贴板里没有文件或图片'))
  })

  it('还在复制时：显示「正在复制」，再拖进来 / 粘贴的不处理（不会复制出两份），完成后恢复', async () => {
    const h = await mountTree()
    let finish!: (r: unknown) => void
    importFiles.mockImplementation(() => new Promise((r) => (finish = r)))
    const first = h.current.importFiles('a1/data', [fakeFile('资料', { path: '/Users/me/资料' }), fakeFile('b.md', { path: '/Users/me/b.md' })])
    await flush()
    expect(h.current.importing).toEqual({ dir: 'a1/data', count: 2 })
    await h.current.importFiles('a1', [fakeFile('资料', { path: '/Users/me/资料' })])
    h.current.paste('a1', [fakeFile('image.png', { type: 'image/png' })])
    expect(importFiles).toHaveBeenCalledTimes(1)
    expect(api.files.importData).not.toHaveBeenCalled()
    expect(feedback.warning).toHaveBeenCalledTimes(2)
    expect(feedback.warning).toHaveBeenLastCalledWith('上一次复制还没完成，等它完成后再拖进来或粘贴')

    finish({ items: [{ path: 'a1/data/资料', type: 'dir' }], skipped: [] })
    await first
    await flush()
    expect(h.current.importing).toBe(null)
    expect(feedback.success).toHaveBeenCalledWith('已复制「资料」到 a1/data/')
    importFiles.mockResolvedValue({ items: [{ path: 'a1/b.md', type: 'file' }], skipped: [] })
    await h.current.importFiles('a1', [fakeFile('b.md', { path: '/Users/me/b.md' })])
    expect(importFiles).toHaveBeenCalledTimes(2)

    // 复制失败也会恢复
    importFiles.mockRejectedValue(new FakeApiError('找不到「c.md」'))
    await h.current.importFiles('a1', [fakeFile('c.md', { path: '/Users/me/c.md' })])
    await flush()
    expect(h.current.importing).toBe(null)
    importFiles.mockResolvedValue({ items: [{ path: 'a1/d.md', type: 'file' }], skipped: [] })
    await h.current.importFiles('a1', [fakeFile('d.md', { path: '/Users/me/d.md' })])
    expect(importFiles).toHaveBeenCalledTimes(4)
  })

  it('复制失败：提示错误，已经复制好的照样提示并刷新；超过 100MB 的没有路径的文件不读进内存', async () => {
    const onImported = vi.fn()
    const h = await mountTree(onImported)
    importFiles.mockResolvedValue({ items: [{ path: 'a1/a.md', type: 'file' }], skipped: [] })
    const big = fakeFile('big.mov', { size: 100 * 1024 * 1024 + 1 })
    big.arrayBuffer = vi.fn()
    await h.current.importFiles('a1', [fakeFile('a.md', { path: '/Users/me/a.md' }), big])
    expect(big.arrayBuffer).not.toHaveBeenCalled()
    expect(feedback.error).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('「big.mov」超过了 GitHub 单个文件 100MB 的上限') }), '复制失败')
    expect(feedback.success).toHaveBeenCalledWith('已复制「a.md」到 a1/')
    expect(onImported).toHaveBeenCalledTimes(1)

    importFiles.mockRejectedValue(new FakeApiError('没有权限读取「资料/b.txt」'))
    await h.current.importFiles('a1', [fakeFile('资料', { path: '/Users/me/资料' })])
    expect(feedback.error).toHaveBeenLastCalledWith(expect.objectContaining({ message: '没有权限读取「资料/b.txt」' }), '复制失败')
    expect(onImported).toHaveBeenCalledTimes(1)
  })

  it('useFileDrop：松手位置 = 最近的 data-drop-dir（文件夹行 / 文件所在的文件夹），空白处 = 作业文件夹；拖出去后清掉', async () => {
    const { useFileDrop } = await load('hooks/useFileDrop')
    const onDrop = vi.fn()
    const h = rt.mount(() => useFileDrop('a1', onDrop))
    const el = (dir?: string) => ({ closest: () => (dir === undefined ? null : { dataset: { dropDir: dir } }) })
    const ev = (target: unknown, types = ['Files'], files: unknown[] = []) => ({
      target,
      dataTransfer: { types, files, dropEffect: 'none' },
      preventDefault: vi.fn()
    })
    const folderRow = el('a1/data')
    const blank = el()

    // 不是文件（拖的是文字）：不管
    const text = ev(folderRow, ['text/plain'])
    h.current.handlers.onDragEnter(text)
    expect(text.preventDefault).not.toHaveBeenCalled()
    expect(h.current.target).toBe(null)

    h.current.handlers.onDragEnter(ev(blank))
    await flush()
    expect(h.current.target).toBe('a1')
    const over = ev(folderRow)
    h.current.handlers.onDragEnter(over)
    h.current.handlers.onDragLeave(ev(blank))
    h.current.handlers.onDragOver(over)
    await flush()
    expect(over.preventDefault).toHaveBeenCalled()
    expect(over.dataTransfer.dropEffect).toBe('copy')
    expect(h.current.target).toBe('a1/data')
    h.current.handlers.onDragLeave(ev(folderRow))
    await flush()
    expect(h.current.target).toBe(null)

    const files = [fakeFile('a.md', { path: '/Users/me/a.md' })]
    h.current.handlers.onDragEnter(ev(folderRow))
    h.current.handlers.onDrop(ev(folderRow, ['Files'], files))
    await flush()
    expect(onDrop).toHaveBeenCalledWith('a1/data', files)
    expect(h.current.target).toBe(null)
  })

  it('usePasteFiles：焦点在文件栏里时接管粘贴（不再传给编辑器），文件夹和拖进来一样按焦点所在的行算；焦点在别处时不管', async () => {
    const { usePasteFiles } = await load('hooks/useFileDrop')
    const onPaste = vi.fn()
    // 焦点在文件行上（它所在的文件夹 a1/data）/ 在空白处（滚动区域本身）
    const fileRow = { closest: () => ({ dataset: { dropDir: 'a1/data' } }) }
    const blank = { closest: () => null }
    const outside = {}
    const doc = { activeElement: fileRow as unknown }
    vi.stubGlobal('document', doc)
    const pane = { contains: (n: unknown) => n === fileRow || n === blank }
    const h = rt.mount(() => usePasteFiles({ current: pane }, 'a1', onPaste))
    // beforeEach 换上的假 window（这个测试文件按 node 类型检查，没有 DOM 的 window 类型）
    const win = (globalThis as unknown as { window: Record<'addEventListener' | 'removeEventListener', ReturnType<typeof vi.fn>> }).window
    const [type, handler, capture] = win.addEventListener.mock.calls.find((c) => c[0] === 'paste')!
    expect([type, capture]).toEqual(['paste', true])
    const files = [fakeFile('image.png', { type: 'image/png' })]
    const ev = () => ({ clipboardData: { files }, preventDefault: vi.fn(), stopPropagation: vi.fn() })

    const e1 = ev()
    handler(e1)
    expect(onPaste).toHaveBeenCalledWith('a1/data', files)
    expect(e1.preventDefault).toHaveBeenCalled()
    expect(e1.stopPropagation).toHaveBeenCalled()

    doc.activeElement = blank
    handler(ev())
    expect(onPaste).toHaveBeenLastCalledWith('a1', files)

    doc.activeElement = outside
    const e2 = ev()
    handler(e2)
    expect(onPaste).toHaveBeenCalledTimes(2)
    expect(e2.preventDefault).not.toHaveBeenCalled()

    h.unmount()
    expect(win.removeEventListener).toHaveBeenCalledWith('paste', handler, true)
  })
})

describe('文件树：手动刷新、右键新建 / 添加到 .gitignore、不自动展开；提交面板里的 .gitignore', () => {
  const treeOf = (...names: string[]) => ({ name: 'a1', path: 'a1', type: 'dir', children: names.map((n) => ({ name: n, path: `a1/${n}`, type: 'file' })) })
  const names = (h: { current: { root: { children: { name: string }[] } } }): string[] => h.current.root.children.map((c) => c.name)
  /** 结果由测试决定什么时候给的 api 调用 */
  function deferred() {
    let resolve!: (v: unknown) => void
    const promise = new Promise((r) => (resolve = r))
    return { promise, resolve }
  }
  async function mountTree(opts: Record<string, unknown> = {}) {
    const { useFileTree } = await load('hooks/useFileTree')
    const h = rt.mount(() => useFileTree('c1', 'a1', opts))
    await flush()
    return h
  }

  it('点「刷新文件列表」：读的时候按钮转圈（至少 0.4 秒），再点不重复读；读完提示「文件列表已刷新」', async () => {
    const h = await mountTree()
    const d = deferred()
    api.files.tree.mockClear()
    api.files.tree.mockReturnValueOnce(d.promise)
    const started = Date.now()
    const done = h.current.refresh()
    await flush()
    expect(h.current.refreshing).toBe(true)
    await h.current.refresh()
    expect(api.files.tree).toHaveBeenCalledTimes(1)
    d.resolve(treeOf('新文件.py'))
    await done
    await flush()
    expect(Date.now() - started).toBeGreaterThanOrEqual(390)
    expect(h.current.refreshing).toBe(false)
    expect(names(h)).toEqual(['新文件.py'])
    expect(feedback.success).toHaveBeenCalledWith('文件列表已刷新')
    expect(feedback.error).not.toHaveBeenCalled()
  })

  it('手动刷新失败：提示原因，原来的文件树照常显示；自动刷新（reload）成功或失败都不提示', async () => {
    api.files.tree.mockResolvedValueOnce(treeOf('a.md'))
    const h = await mountTree()
    const err = new FakeApiError('没有权限读取「data」')
    api.files.tree.mockRejectedValueOnce(err)
    await h.current.refresh()
    await flush()
    expect(feedback.error).toHaveBeenCalledWith(err, '刷新文件列表失败')
    expect(h.current.refreshing).toBe(false)
    expect(names(h)).toEqual(['a.md'])
    api.files.tree.mockResolvedValueOnce(treeOf('b.md'))
    await h.current.reload()
    api.files.tree.mockRejectedValueOnce(new FakeApiError('读不出来'))
    await h.current.reload()
    await flush()
    expect(names(h)).toEqual(['b.md'])
    expect(feedback.success).not.toHaveBeenCalled()
    expect(feedback.error).toHaveBeenCalledTimes(1)
  })

  it('先发出、后返回的旧结果不覆盖新的文件树', async () => {
    const h = await mountTree()
    const first = deferred()
    const second = deferred()
    api.files.tree.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const a = h.current.reload()
    const b = h.current.reload()
    second.resolve(treeOf('新.md'))
    await b
    first.resolve(treeOf('旧.md'))
    await a
    await flush()
    expect(names(h)).toEqual(['新.md'])
  })

  it('第一次打开时，有改动的文件夹也不自动展开（文件夹名后面有橙点提示）', async () => {
    const changed = { name: 'x.csv', path: 'a1/data/x.csv', type: 'file', gitStatus: 'untracked' }
    api.files.tree.mockResolvedValue({ name: 'a1', path: 'a1', type: 'dir', children: [{ name: 'data', path: 'a1/data', type: 'dir', children: [changed] }] })
    const h = await mountTree()
    expect(names(h)).toEqual(['data'])
    expect(h.current.expanded).toEqual([])
  })

  it('右键文件夹「新建文件」：建在这个文件夹里、展开它；工具条的新建照旧按选中的位置', async () => {
    const files = api.files as typeof api.files & Record<'create', ReturnType<typeof vi.fn>>
    files.create = vi.fn(async () => {})
    const onCreated = vi.fn()
    const h = await mountTree({ onCreated })
    h.current.openCreate('file', 'a1/sub')
    await flush()
    expect(h.current.dialog).toEqual({ mode: 'file', parent: 'a1/sub' })
    await h.current.submitDialog('x.md')
    await flush()
    expect(files.create).toHaveBeenCalledWith('c1', 'a1/sub/x.md', 'file')
    expect(onCreated).toHaveBeenCalledWith('a1/sub/x.md', 'file')
    expect(h.current.expanded).toEqual(['a1/sub'])
    expect(h.current.dialog).toBe(null)

    h.current.select({ name: 'data', path: 'a1/data', type: 'dir' })
    await flush()
    h.current.openCreate('dir')
    await flush()
    expect(h.current.dialog).toEqual({ mode: 'dir', parent: 'a1/data' })
    // 作业文件夹那一行、空白处
    h.current.openCreate('dir', 'a1')
    await flush()
    expect(h.current.dialog).toEqual({ mode: 'dir', parent: 'a1' })
  })

  it('右键「添加到 .gitignore」：提示加好了，刷新文件树和提交面板；本来就被忽略的说一声；提交过的显示主进程的说明', async () => {
    const files = api.files as typeof api.files & Record<'addToGitignore', ReturnType<typeof vi.fn>>
    files.addToGitignore = vi.fn(async () => ({ already: false }))
    const onIgnored = vi.fn()
    const h = await mountTree({ onIgnored })
    api.files.tree.mockClear()
    const node = { name: 'data.csv', path: 'a1/data.csv', type: 'file', gitStatus: 'untracked' }
    await h.current.ignore(node)
    expect(files.addToGitignore).toHaveBeenCalledWith('c1', 'a1/data.csv')
    expect(feedback.success).toHaveBeenLastCalledWith('已把「data.csv」添加到 .gitignore，提交作业时会一起提交这条规则')
    expect(onIgnored).toHaveBeenCalledTimes(1)
    expect(api.files.tree).toHaveBeenCalledTimes(1)

    files.addToGitignore.mockResolvedValueOnce({ already: true })
    await h.current.ignore(node)
    expect(feedback.success).toHaveBeenLastCalledWith('「data.csv」已经被忽略了')
    expect(onIgnored).toHaveBeenCalledTimes(1)

    const err = new FakeApiError('「README.md」已经提交过了，加到 .gitignore 也不会把它从作业库里去掉')
    files.addToGitignore.mockRejectedValueOnce(err)
    await h.current.ignore({ name: 'README.md', path: 'a1/README.md', type: 'file' })
    expect(feedback.error).toHaveBeenCalledWith(err)
  })

  it('提交面板：根目录的 .gitignore（忽略规则）不打开「显示作业文件夹外的改动」也显示、默认勾选；取消勾选就不交给主进程', async () => {
    const { useSubmitPanel } = await load('hooks/useSubmitPanel')
    api.git.changes.mockResolvedValue([
      { path: 'hw1/a.md', status: 'untracked', inAssignment: true },
      { path: '.gitignore', status: 'modified', inAssignment: false, ignoreRules: true },
      { path: 'notes.md', status: 'untracked', inAssignment: false }
    ])
    const h = rt.mount(() => useSubmitPanel('c1', 'hw1'))
    await flush()
    expect(h.current.items.map((i: { file: { path: string }; checked: boolean }) => [i.file.path, i.checked])).toEqual([
      ['hw1/a.md', true],
      ['.gitignore', true]
    ])
    expect(h.current.outsideCount).toBe(1)
    api.git.submit.mockResolvedValue({ committed: true, pushed: true, commit: 'abc1234' })
    await h.current.submit()
    expect(api.git.submit).toHaveBeenLastCalledWith('c1', { paths: ['hw1/a.md', '.gitignore'], message: expect.any(String) })
    h.current.toggle('.gitignore', false)
    await flush()
    await h.current.submit()
    expect(api.git.submit).toHaveBeenLastCalledWith('c1', { paths: ['hw1/a.md'], message: expect.any(String) })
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

describe('备忘录：store（useMemos）和备忘录页（useMemoBoard）', () => {
  const memo = (id: string, patch: Record<string, unknown> = {}) => ({
    id,
    title: `标题 ${id}`,
    content: '',
    done: false,
    createdAt: '2026-10-24T01:00:00.000Z',
    updatedAt: '2026-10-24T01:00:00.000Z',
    remindAt: null,
    ...patch
  })
  const ids = (list: { id: string }[]): string[] => list.map((m) => m.id)

  it('store：读列表（后发的读取为准）；就地替换 / 新加一条后按备忘录的顺序排；删掉一条', async () => {
    const { useMemos } = await load('store/memos')
    let first!: (v: unknown) => void
    api.memos.list.mockReturnValueOnce(new Promise((r) => (first = r))).mockResolvedValueOnce([memo('b')])
    const slow = useMemos.getState().load()
    await useMemos.getState().load()
    first([memo('a')])
    await slow
    expect(useMemos.getState()).toMatchObject({ loaded: true, error: null, items: [{ id: 'b' }] })
    useMemos.getState().upsert(memo('a', { remindAt: '2026-10-25T01:00:00.000Z' }))
    expect(ids(useMemos.getState().items)).toEqual(['a', 'b'])
    useMemos.getState().upsert(memo('a', { done: true }))
    expect(ids(useMemos.getState().items)).toEqual(['b', 'a'])
    useMemos.getState().drop('b')
    expect(ids(useMemos.getState().items)).toEqual(['a'])
    api.memos.list.mockRejectedValueOnce(new Error('读不出来'))
    await useMemos.getState().load()
    expect(useMemos.getState()).toMatchObject({ error: '读不出来', items: [{ id: 'a' }] })
  })

  describe('useMemoBoard', () => {
    let state: { items: unknown[]; loaded: boolean; error: string | null; load: ReturnType<typeof vi.fn>; upsert: ReturnType<typeof vi.fn>; drop: ReturnType<typeof vi.fn> }
    let assignments: { key: string; courseId: string; dir: string }[]
    let location: { search: string; key: string }
    let navigate: ReturnType<typeof vi.fn>

    beforeEach(() => {
      state = { items: [], loaded: false, error: null, load: vi.fn(), upsert: vi.fn(), drop: vi.fn() }
      assignments = []
      location = { search: '', key: 'k0' }
      navigate = vi.fn()
      vi.doMock('react-router-dom', () => ({ useNavigate: () => navigate, useLocation: () => location }))
      vi.doMock(R + 'store/memos', () => ({
        useMemos: Object.assign((sel?: (s: unknown) => unknown) => (sel ? sel(state) : state), { getState: () => state })
      }))
      vi.doMock(R + 'store/assignments', () => ({ useAssignments: (sel: (s: unknown) => unknown) => sel({ items: assignments }) }))
    })

    const board = async () => {
      const { useMemoBoard } = await load('hooks/useMemoBoard')
      return rt.mount(() => useMemoBoard())
    }

    it('没完成 / 已完成分两组；点了备忘提醒（?memo=）：读完列表后定位到那条，在已完成里的先展开；再点一次重新定位，不认识的不管', async () => {
      state.items = [memo('a'), memo('b', { done: true })]
      location = { search: '?memo=b', key: 'k1' }
      const h = await board()
      await flush()
      expect(ids(h.current.active)).toEqual(['a'])
      expect(ids(h.current.done)).toEqual(['b'])
      expect(h.current.highlight).toBeNull()
      expect(h.current.showDone).toBe(false)

      state.loaded = true
      h.rerender()
      await flush()
      expect(h.current.highlight).toEqual({ id: 'b', key: 'k1' })
      expect(h.current.showDone).toBe(true)
      h.current.toggleShowDone()
      await flush()
      expect(h.current.showDone).toBe(false)

      location = { search: '?memo=b', key: 'k2' }
      h.rerender()
      await flush()
      expect(h.current.highlight).toEqual({ id: 'b', key: 'k2' })
      expect(h.current.showDone).toBe(true)

      location = { search: '?memo=gone', key: 'k3' }
      h.rerender()
      await flush()
      expect(h.current.highlight).toEqual({ id: 'b', key: 'k2' })
    })

    it('新建 / 编辑：保存成功关掉弹窗、更新列表、提示；失败提示，弹窗留着', async () => {
      const h = await board()
      h.current.startCreate()
      await flush()
      expect(h.current.editing).toBe('new')
      const draft = { title: '问助教', content: '实验数据', remindAt: null }
      api.memos.create.mockRejectedValueOnce(new FakeApiError('请填写标题'))
      await h.current.save(draft)
      expect(feedback.error).toHaveBeenCalledWith(expect.any(FakeApiError), '保存备忘失败')
      expect(h.current.editing).toBe('new')
      api.memos.create.mockResolvedValueOnce(memo('n'))
      await h.current.save(draft)
      await flush()
      expect(api.memos.create).toHaveBeenLastCalledWith(draft)
      expect(state.upsert).toHaveBeenCalledWith(memo('n'))
      expect(feedback.success).toHaveBeenCalledWith('已新建备忘')
      expect(h.current.editing).toBeNull()

      const m = memo('m')
      h.current.startEdit(m)
      await flush()
      api.memos.update.mockResolvedValueOnce({ ...m, title: '改了' })
      await h.current.save({ title: '改了', content: '', remindAt: null })
      await flush()
      expect(api.memos.update).toHaveBeenCalledWith('m', { title: '改了', content: '', remindAt: null })
      expect(feedback.success).toHaveBeenLastCalledWith('备忘已保存')
      expect(h.current.editing).toBeNull()
    })

    it('标记完成 / 取消完成；删除先确认，取消就不删', async () => {
      const h = await board()
      api.memos.update.mockResolvedValueOnce(memo('a', { done: true }))
      await h.current.toggleDone(memo('a'))
      expect(api.memos.update).toHaveBeenCalledWith('a', { done: true })
      expect(feedback.success).toHaveBeenLastCalledWith('已标记完成')
      api.memos.update.mockResolvedValueOnce(memo('a'))
      await h.current.toggleDone(memo('a', { done: true }))
      expect(api.memos.update).toHaveBeenLastCalledWith('a', { done: false })
      expect(feedback.success).toHaveBeenLastCalledWith('已取消完成')

      feedback.confirm.mockResolvedValueOnce(false)
      await h.current.remove(memo('a', { content: '第一行\n第二行' }))
      expect(feedback.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ danger: true, subject: { title: '标题 a', meta: '第一行' } }))
      expect(api.memos.delete).not.toHaveBeenCalled()
      await h.current.remove(memo('a'))
      expect(api.memos.delete).toHaveBeenCalledWith('a')
      expect(state.drop).toHaveBeenCalledWith('a')
      expect(feedback.success).toHaveBeenLastCalledWith('已删除备忘')
    })

    it('搬自作业备忘的：作业还在就能打开它，不在了没有', async () => {
      assignments = [{ key: 'me__2026-PHY1/assignment 04', courseId: 'me__2026-PHY1', dir: 'assignment 04' }]
      const h = await board()
      const a = h.current.assignmentOf(memo('a', { assignmentKey: 'me__2026-PHY1/assignment 04' }))
      expect(a).toBe(assignments[0])
      expect(h.current.assignmentOf(memo('b', { assignmentKey: 'me__2026-PHY1/gone' }))).toBeNull()
      expect(h.current.assignmentOf(memo('c'))).toBeNull()
      h.current.openAssignment(a)
      expect(navigate).toHaveBeenCalledWith('/assignment/me__2026-PHY1/assignment%2004')
    })
  })
})
