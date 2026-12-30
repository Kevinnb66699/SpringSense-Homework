// 渲染层数据/逻辑 hooks：用一个极简的 hooks 运行时代替 React（项目没有 DOM 测试环境），api / antd / 反馈全部换成假的；window / document 也是假的
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sortMemos } from '@shared/memos'
import { manualCards, type ManualAssignment } from '@shared/manualAssignments'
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
        // 之后可以再挂一个（离开页面又回来）
        cells.length = 0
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
  app: Record<'getRefreshState' | 'getAutoRefreshState' | 'refreshAll' | 'openExternal', ReturnType<typeof vi.fn>> & { restartToUpdate?: ReturnType<typeof vi.fn> }
  conflicts: Record<'get' | 'versions' | 'abort' | 'complete', ReturnType<typeof vi.fn>>
  courses: Record<'list', ReturnType<typeof vi.fn>>
  files: Record<'read' | 'write' | 'tree' | 'importData', ReturnType<typeof vi.fn>>
  tabs: Record<'get' | 'set', ReturnType<typeof vi.fn>>
  positions: Record<'get' | 'set' | 'rename' | 'forget', ReturnType<typeof vi.fn>>
  git: Record<'changes' | 'localChanges' | 'submit' | 'push' | 'log' | 'revertCommit', ReturnType<typeof vi.fn>>
  memos: Record<
    'list' | 'create' | 'update' | 'delete' | 'restore' | 'addImage' | 'pickImages' | 'deleteImage' | 'restoreImage' | 'prefs' | 'setAutoSort',
    ReturnType<typeof vi.fn>
  >
  feedback: Record<'list' | 'read' | 'markSeen' | 'markNotified', ReturnType<typeof vi.fn>>
}
let setUnsaved: ReturnType<typeof vi.fn>
/** bridge.importFiles（拖进来 / 粘贴的本地文件）与 pathForFile */
let importFiles: ReturnType<typeof vi.fn>
let feedback: Record<'success' | 'warning' | 'error' | 'confirm' | 'dismiss', ReturnType<typeof vi.fn>>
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

/** 主进程的事件（onAppEvent） */
let eventHandlers: Set<(e: unknown) => void>
const emit = (e: unknown): void => [...eventHandlers].forEach((h) => h(e))

beforeEach(() => {
  vi.resetModules()
  rt = createHookRuntime()
  saveHandlers = new Set()
  eventHandlers = new Set()
  api = {
    app: { getRefreshState: vi.fn(), getAutoRefreshState: vi.fn(), refreshAll: vi.fn(), openExternal: vi.fn(async () => {}) },
    conflicts: { get: vi.fn(), versions: vi.fn(), abort: vi.fn(), complete: vi.fn() },
    courses: { list: vi.fn(async () => []) },
    files: { read: vi.fn(), write: vi.fn(async () => {}), tree: vi.fn(async () => ({ name: 'a1', path: 'a1', type: 'dir', children: [] })), importData: vi.fn() },
    tabs: { get: vi.fn(async () => null), set: vi.fn(async () => {}) },
    positions: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}), rename: vi.fn(async () => {}), forget: vi.fn(async () => {}) },
    git: { changes: vi.fn(async () => []), localChanges: vi.fn(), submit: vi.fn(), push: vi.fn(), log: vi.fn(async () => []), revertCommit: vi.fn() },
    memos: {
      list: vi.fn(async () => []),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(async () => {}),
      restore: vi.fn(),
      addImage: vi.fn(),
      pickImages: vi.fn(async () => null),
      deleteImage: vi.fn(),
      restoreImage: vi.fn(),
      prefs: vi.fn(async () => ({ autoSort: null })),
      setAutoSort: vi.fn(async (on: boolean) => ({ autoSort: on }))
    },
    feedback: { list: vi.fn(async () => []), read: vi.fn(), markSeen: vi.fn(async () => {}), markNotified: vi.fn(async () => {}) }
  }
  setUnsaved = vi.fn()
  importFiles = vi.fn()
  feedback = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), confirm: vi.fn(async () => true), dismiss: vi.fn() }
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
    setUnsavedFiles: vi.fn(),
    importFiles,
    // 测试里的「File」带着 path 字段时算有本地路径（Finder 里的文件），和 preload 的 webUtils.getPathForFile 一样
    pathForFile: (f: { path?: string }) => f.path ?? '',
    onAppEvent: (h: (e: unknown) => void) => {
      eventHandlers.add(h)
      return () => eventHandlers.delete(h)
    },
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
  for (const m of [
    'react',
    'antd',
    'react-router-dom',
    R + 'lib/api',
    R + 'lib/feedback',
    R + 'store/courses',
    R + 'store/refresh',
    R + 'store/memos',
    R + 'store/assignments',
    R + 'store/teacherFeedback'
  ])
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

  it('撤回并推送成功：提示里的「在 GitHub 上查看」打开作业库里的这个作业文件夹', async () => {
    statuses = [{ course: { id: 'c1', originUrl: 'git@github-school:me/2026-PHY1.git', branch: 'main' } }]
    const { useCommitHistory } = await load('hooks/useCommitHistory')
    const h = rt.mount(() => useCommitHistory('c1', 'hw 1'))
    await flush()
    api.git.revertCommit.mockResolvedValueOnce({ committed: true, pushed: true, commit: 'abc1234' })
    await h.current.revert({ sha: 'abc' }, { confirmed: true })
    expect(feedback.success).toHaveBeenCalledWith('已撤回，并推送到你的作业库', { action: { label: '在 GitHub 上查看', onClick: expect.any(Function) } })
    feedback.success.mock.calls[0][1].action.onClick()
    expect(api.app.openExternal).toHaveBeenCalledWith('https://github.com/me/2026-PHY1/tree/main/hw%201')
    // 打不开（如不是 https）：提示错误
    api.app.openExternal.mockRejectedValueOnce(new Error('只能打开 https 链接'))
    feedback.success.mock.calls[0][1].action.onClick()
    await flush()
    expect(feedback.error).toHaveBeenCalledWith(expect.objectContaining({ message: '只能打开 https 链接' }), '打开链接失败')
  })

  it('撤回后认不出作业库链接：提示里没有「在 GitHub 上查看」', async () => {
    statuses = [{ course: { id: 'c1', originUrl: '/local/repo', branch: 'main' } }]
    const { useCommitHistory } = await load('hooks/useCommitHistory')
    const h = rt.mount(() => useCommitHistory('c1', 'hw1'))
    await flush()
    api.git.revertCommit.mockResolvedValueOnce({ committed: true, pushed: true })
    await h.current.revert({ sha: 'abc' }, { confirmed: true })
    expect(feedback.success).toHaveBeenCalledWith('已撤回，并推送到你的作业库', undefined)
  })

  it('作业库不在 GitHub 上（如 gitee）：没有「在 GitHub 上查看」', async () => {
    statuses = [{ course: { id: 'c1', originUrl: 'https://gitee.com/me/2026-PHY1.git', branch: 'main' } }]
    const { useAssignmentWeb } = await load('hooks/useAssignmentWeb')
    const web = rt.mount(() => useAssignmentWeb('c1', 'hw1')).current
    expect(web.folderUrl).toBeNull()
    expect(web.commitUrl('a1b2c3d')).toBeNull()
    const { useCommitHistory } = await load('hooks/useCommitHistory')
    const h = rt.mount(() => useCommitHistory('c1', 'hw1'))
    await flush()
    api.git.revertCommit.mockResolvedValueOnce({ committed: true, pushed: true })
    await h.current.revert({ sha: 'abc' }, { confirmed: true })
    expect(feedback.success).toHaveBeenCalledWith('已撤回，并推送到你的作业库', undefined)
  })

  it('课程同步完成：说清楚合并了课程库的还是作业库的新提交', async () => {
    const { useSyncCourse } = await load('components/courses/useSyncCourse')
    store.sync.mockResolvedValueOnce({ courseId: 'c1', ok: true, newCommits: 2 })
    await useSyncCourse()('c1')
    expect(feedback.success).toHaveBeenLastCalledWith('同步完成，合并了课程库的 2 个新提交')
    store.sync.mockResolvedValueOnce({ courseId: 'c1', ok: true, newCommits: 1, originCommits: 1 })
    await useSyncCourse()('c1')
    expect(feedback.success).toHaveBeenLastCalledWith('同步完成，合并了作业库的 1 个新提交')
    store.sync.mockResolvedValueOnce({ courseId: 'c1', ok: true, newCommits: 3, originCommits: 1 })
    await useSyncCourse()('c1')
    expect(feedback.success).toHaveBeenLastCalledWith('同步完成，合并了课程库的 2 个、作业库的 1 个新提交')
    store.sync.mockResolvedValueOnce({ courseId: 'c1', ok: true, newCommits: 0 })
    await useSyncCourse()('c1')
    expect(feedback.success).toHaveBeenLastCalledWith('同步完成，已是最新')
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

  it('刷新 store：开始了几次（started）——从没在刷新变成在刷新才算，刷新中的进度事件不算（作业广场据此一起重新读）', async () => {
    const { useRefresh } = await load('store/refresh')
    expect(useRefresh.getState().started).toBe(0)
    useRefresh.getState().setState({ running: true, progress: { done: 0, total: 2 }, lastAt: null })
    useRefresh.getState().setState({ running: true, progress: { done: 1, total: 2 }, lastAt: null })
    expect(useRefresh.getState().started).toBe(1)
    useRefresh.getState().setState({ running: false, lastAt: 't1', results: [] })
    useRefresh.getState().setState({ running: true, progress: { done: 0, total: 2 }, lastAt: 't1' })
    useRefresh.getState().setState({ running: false, lastAt: 't2', results: [] })
    expect(useRefresh.getState()).toMatchObject({ started: 2, finished: 2 })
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

describe('笔记：停笔后自动保存（useEditorTabs 的 autosave）', () => {
  /** 自动保存走 notes.save（带上编辑器上次读到、存好的内容） */
  let save: ReturnType<typeof vi.fn>
  async function note(autosave = true) {
    const { useEditorTabs } = await load('hooks/useEditorTabs')
    save = vi.fn(async () => ({ kept: null }))
    Object.assign(api, { notes: { save } })
    api.files.read.mockResolvedValue(text('old'))
    const onFilesChanged = vi.fn()
    const h = rt.mount(() => useEditorTabs('~notes-1', { autosave, onFilesChanged }))
    await h.current.open('a.md')
    await flush()
    vi.useFakeTimers()
    return { h, onFilesChanged }
  }
  afterEach(() => vi.useRealTimers())

  it('最后一次输入过了 1 秒才存，接着打字就重新等；存好后不再是未保存', async () => {
    const { h, onFilesChanged } = await note()
    h.current.change('a.md', 'n')
    await vi.advanceTimersByTimeAsync(900)
    h.current.change('a.md', 'new')
    await vi.advanceTimersByTimeAsync(900)
    expect(save).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(100)
    expect(save.mock.calls).toEqual([['~notes-1', 'a.md', 'new', 'old']])
    expect(onFilesChanged).toHaveBeenCalledWith('a.md')
    expect(h.current.tabs[0]).toMatchObject({ text: 'new', saved: 'new', saving: false })
    expect(lastUnsaved()).toBe(false)
  })

  it('Markdown 编辑器晚一点才报告内容：从输入的时候算起，存的是编辑器里最新的', async () => {
    const { h } = await note()
    h.current.registerGetter('a.md', () => 'typed')
    h.current.markEdited('a.md')
    await vi.advanceTimersByTimeAsync(800)
    h.current.change('a.md', 'typed')
    await vi.advanceTimersByTimeAsync(200)
    expect(save.mock.calls).toEqual([['~notes-1', 'a.md', 'typed', 'old']])
  })

  it('等着自动保存时改了名：存到新的位置', async () => {
    const { h } = await note()
    h.current.change('a.md', 'new')
    h.current.renamePath('a.md', '数学/a.md')
    await vi.advanceTimersByTimeAsync(1000)
    expect(save.mock.calls).toEqual([['~notes-1', '数学/a.md', 'new', 'old']])
  })

  it('关闭标签时没存完的先存好，不问；存不了才问', async () => {
    const { h } = await note()
    h.current.change('a.md', 'new')
    await vi.advanceTimersByTimeAsync(0)
    save.mockRejectedValueOnce(new Error('找不到笔记文件夹'))
    feedback.confirm.mockResolvedValueOnce(false)
    await h.current.close('a.md')
    expect(feedback.error).toHaveBeenCalledTimes(1)
    expect(feedback.confirm).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.current.tabs).toHaveLength(1)
    await h.current.close('a.md')
    await vi.advanceTimersByTimeAsync(0)
    expect(feedback.confirm).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenLastCalledWith('~notes-1', 'a.md', 'new', 'old')
    expect(h.current.tabs).toHaveLength(0)
  })

  it('离开页面时没存完的马上存，只存一次', async () => {
    const { h } = await note()
    h.current.change('a.md', 'new')
    await vi.advanceTimersByTimeAsync(0)
    h.unmount()
    await vi.advanceTimersByTimeAsync(3000)
    expect(save.mock.calls).toEqual([['~notes-1', 'a.md', 'new', 'old']])
  })

  it('从磁盘重新读的时候保存过：读到的旧内容不盖掉编辑器里的', async () => {
    const { h } = await note()
    let finishRead!: (c: unknown) => void
    api.files.read.mockImplementationOnce(() => new Promise((r) => (finishRead = r)))
    const reading = h.current.reloadFromDisk(null, false)
    h.current.change('a.md', 'new')
    await vi.advanceTimersByTimeAsync(1000)
    finishRead(text('old'))
    await reading
    await vi.advanceTimersByTimeAsync(0)
    expect(h.current.tabs[0]).toMatchObject({ text: 'new', saved: 'new', revision: 0 })
  })

  /** 存得慢（正在复制很多文件、磁盘慢）：每次保存等手动放行 */
  function slowSaves(): { wrote: string[]; finish(): Promise<void> } {
    const wrote: string[] = []
    const waiting: (() => void)[] = []
    save.mockImplementation((_id: string, _p: string, content: string) => new Promise((r) => waiting.push(() => (wrote.push(content), r({ kept: null })))))
    return {
      wrote,
      finish: async () => {
        waiting.shift()?.()
        await vi.advanceTimersByTimeAsync(0)
      }
    }
  }

  it('点了关闭、还在存的时候又打了字：存到没有剩下的才关', async () => {
    const { h } = await note()
    const disk = slowSaves()
    h.current.change('a.md', 'v1')
    await vi.advanceTimersByTimeAsync(0)
    const closing = h.current.close('a.md')
    await vi.advanceTimersByTimeAsync(0)
    h.current.change('a.md', 'v1 又打的')
    await vi.advanceTimersByTimeAsync(0)
    await disk.finish()
    expect(h.current.tabs).toHaveLength(1)
    await disk.finish()
    await closing
    await vi.advanceTimersByTimeAsync(0)
    expect(disk.wrote).toEqual(['v1', 'v1 又打的'])
    expect(h.current.tabs).toHaveLength(0)
    expect(feedback.confirm).not.toHaveBeenCalled()
  })

  it('还有排着队的保存时离开页面：最后写进去的是最新的，不会被排队的旧内容盖掉', async () => {
    const { h } = await note()
    const disk = slowSaves()
    h.current.change('a.md', 'v1')
    await vi.advanceTimersByTimeAsync(1000)
    h.current.change('a.md', 'v1 v2')
    await vi.advanceTimersByTimeAsync(1000)
    // 编辑器里最新的还没报告（Vditor 晚约 800ms），离开后编辑器就取不到了
    h.current.registerGetter('a.md', () => 'v1 v2 v3')
    h.current.markEdited('a.md')
    const { registerGetter } = h.current
    h.unmount()
    registerGetter('a.md', null)
    for (let i = 0; i < 4; i++) await disk.finish()
    expect(disk.wrote.at(0)).toBe('v1')
    expect(disk.wrote.at(-1)).toBe('v1 v2 v3')
    expect(disk.wrote).not.toContain('v1 v2')
    // 每次都带上磁盘上现在的内容，不会把自己刚写的当成别处改的
    expect(save.mock.calls.map((c) => c[3])).toEqual(['old', ...disk.wrote.slice(0, -1)])
  })

  it('在别处改过：说一声那一份另存成了什么，文件栏里看得到', async () => {
    const { h, onFilesChanged } = await note()
    save.mockResolvedValueOnce({ kept: 'a（别处改的）.md' })
    h.current.change('a.md', 'new')
    await vi.advanceTimersByTimeAsync(1000)
    expect(feedback.warning).toHaveBeenCalledWith('「a.md」在别处改过，那一份另存成了「a（别处改的）.md」')
    expect(onFilesChanged).toHaveBeenCalledWith('a（别处改的）.md')
    expect(h.current.tabs[0]).toMatchObject({ saved: 'new' })
  })

  it('文件夹暂时找不到（移动硬盘拔了）：从磁盘重新读时标签都留着；文件真的没了才关', async () => {
    const { h } = await note()
    api.files.read.mockRejectedValueOnce(new FakeApiError('找不到笔记文件夹：/Volumes/U'))
    await h.current.reloadFromDisk(null, false)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.current.tabs).toHaveLength(1)
    api.files.read.mockRejectedValueOnce(new FakeApiError('文件不存在或已被删除'))
    await h.current.reloadFromDisk(null, false)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.current.tabs).toHaveLength(0)
  })

  it('还在存的时候 ⌘Z 改回了原样：写完再存一次，磁盘上也是改回来的（关闭标签、离开页面、留在页面都一样）', async () => {
    for (const how of ['close', 'leave', 'stay'] as const) {
      const { h } = await note()
      const disk = slowSaves()
      h.current.change('a.md', '删掉了一段')
      await vi.advanceTimersByTimeAsync(1000)
      h.current.change('a.md', 'old')
      await vi.advanceTimersByTimeAsync(0)
      expect(lastUnsaved()).toBe(true)
      const closing = how === 'close' ? h.current.close('a.md') : undefined
      if (how === 'leave') h.unmount()
      if (how === 'stay') await vi.advanceTimersByTimeAsync(1000)
      await disk.finish()
      await disk.finish()
      await closing
      await vi.advanceTimersByTimeAsync(0)
      expect(disk.wrote).toEqual(['删掉了一段', 'old'])
      expect(save.mock.calls.map((c) => c[3])).toEqual(['old', '删掉了一段'])
      if (how === 'stay') expect(h.current.tabs[0]).toMatchObject({ text: 'old', saved: 'old' })
      expect(lastUnsaved()).toBe(false)
      if (how !== 'leave') h.unmount()
      vi.useRealTimers()
    }
  })

  it('没存上：标签记下来、通知页面看看文件夹还在不在；再打字就不算了', async () => {
    const { useEditorTabs } = await load('hooks/useEditorTabs')
    await note()
    const onSaveFailed = vi.fn()
    const h = rt.mount(() => useEditorTabs('~notes-1', { autosave: true, onSaveFailed }))
    await h.current.open('a.md')
    save.mockRejectedValueOnce(new Error('找不到笔记文件夹'))
    h.current.change('a.md', 'new')
    await vi.advanceTimersByTimeAsync(1000)
    expect(onSaveFailed).toHaveBeenCalledTimes(1)
    expect(h.current.tabs[0]).toMatchObject({ failed: true, saving: false })
    h.current.change('a.md', 'new2')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.current.tabs[0]!.failed).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.current.tabs[0]).toMatchObject({ failed: false, saved: 'new2' })
  })

  /** 有记着的标签的「笔记」页 */
  async function notesPage() {
    const { useEditorTabs } = await load('hooks/useEditorTabs')
    const h = rt.mount(() => useEditorTabs('~notes-1', { autosave: true, memoryKey: '~notes-1' }))
    await vi.advanceTimersByTimeAsync(0)
    return h
  }

  it('离开页面时没存上（文件夹不见了）：先留着，退出前照样会问；回来时放回编辑器接着存', async () => {
    await note()
    api.tabs.get.mockResolvedValue({ paths: ['a.md'], active: 'a.md' })
    const h = await notesPage()
    save.mockRejectedValue(new Error('找不到笔记文件夹'))
    h.current.change('a.md', '拔了硬盘以后打的')
    await vi.advanceTimersByTimeAsync(0)
    h.unmount()
    await vi.advanceTimersByTimeAsync(0)
    expect(feedback.error).toHaveBeenLastCalledWith(expect.anything(), '「a.md」还没存上，先留着，回到「笔记」页会接着存')
    expect(lastUnsaved()).toBe(true)
    const quitting = saveAll()
    await vi.advanceTimersByTimeAsync(0)
    expect(await quitting).toBe(false)
    save.mockResolvedValue({ kept: null })
    const back = await notesPage()
    expect(back.current.tabs[0]).toMatchObject({ path: 'a.md', text: '拔了硬盘以后打的', saved: 'old' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(save).toHaveBeenLastCalledWith('~notes-1', 'a.md', '拔了硬盘以后打的', 'old')
    expect(back.current.tabs[0]).toMatchObject({ saved: '拔了硬盘以后打的' })
    expect(lastUnsaved()).toBe(false)
  })

  it('没回「笔记」页就退出、选了保存：留着的那一份存进去', async () => {
    const { h } = await note()
    h.current.change('a.md', 'new')
    await vi.advanceTimersByTimeAsync(0)
    save.mockRejectedValueOnce(new Error('磁盘已满'))
    h.unmount()
    await vi.advanceTimersByTimeAsync(0)
    expect(lastUnsaved()).toBe(true)
    const quitting = saveAll()
    await vi.advanceTimersByTimeAsync(0)
    expect(await quitting).toBe(true)
    expect(save).toHaveBeenLastCalledWith('~notes-1', 'a.md', 'new', 'old')
    expect(lastUnsaved()).toBe(false)
  })

  it('换文件夹时选了「不保存」：离开时不再存，也不报错', async () => {
    const { h } = await note()
    h.current.change('a.md', 'new')
    await vi.advanceTimersByTimeAsync(0)
    h.current.discard()
    h.unmount()
    await vi.advanceTimersByTimeAsync(3000)
    expect(save).not.toHaveBeenCalled()
    expect(feedback.error).not.toHaveBeenCalled()
    expect(lastUnsaved()).toBe(false)
  })

  it('离开时的保存还没写完就回来点开这篇：等它写完再读', async () => {
    const { h } = await note()
    const disk = slowSaves()
    h.current.change('a.md', 'new')
    await vi.advanceTimersByTimeAsync(0)
    h.unmount()
    api.tabs.get.mockResolvedValue(null)
    const back = await notesPage()
    api.files.read.mockClear()
    api.files.read.mockImplementation(async () => text(disk.wrote.at(-1) ?? 'old'))
    void back.current.open('a.md')
    await vi.advanceTimersByTimeAsync(0)
    expect(api.files.read).not.toHaveBeenCalled()
    await disk.finish()
    expect(back.current.tabs[0]).toMatchObject({ text: 'new', saved: 'new' })
  })

  it('作业不自动保存：照旧等 ⌘S', async () => {
    const { h } = await note(false)
    h.current.change('a.md', 'new')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.files.write).not.toHaveBeenCalled()
  })
})

describe('笔记：文件栏（useFileTree 的 notes）', () => {
  it('noteFileName：没写扩展名的加 .md，写了的不动；名字里的点不当成扩展名', async () => {
    const { noteFileName } = await load('hooks/useFileTree')
    for (const [typed, name] of [
      ['线性代数', '线性代数.md'],
      ['第 1.2 节', '第 1.2 节.md'],
      ['v2.0', 'v2.0.md'],
      ['Week3.Notes', 'Week3.Notes.md'],
      ['论文.tex', '论文.tex'],
      ['a.md', 'a.md'],
      ['A.TXT', 'A.TXT'],
      ['data.csv', 'data.csv']
    ])
      expect(noteFileName(typed), typed).toBe(name)
  })

  it('新建、改名时加上 .md（文件夹、不是 Markdown 的不加）；以 . 开头的不让起；提示里说笔记文件夹的名字', async () => {
    // 建好、改好后的淡入按 --ss-motion 算多久（见 useOpenMotion 的 motionMs）
    vi.stubGlobal('document', { documentElement: {} })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '0ms' }))
    const { useFileTree } = await load('hooks/useFileTree')
    const files = api.files as typeof api.files & Record<'create' | 'rename', ReturnType<typeof vi.fn>>
    files.create = vi.fn(async () => {})
    files.rename = vi.fn(async () => {})
    files.tree.mockResolvedValue({ name: '笔记本', path: '', type: 'dir', children: [] })
    const h = rt.mount(() => useFileTree('~notes-1', '', { notes: '笔记本' }))
    await flush()
    const submit = async (name: string): Promise<void> => {
      await flush()
      await h.current.submitDialog(name)
      await flush()
    }
    h.current.openCreate('file')
    await submit('.隐藏')
    expect(feedback.warning).toHaveBeenCalledWith(expect.stringContaining('不能以 . 开头'))
    await submit(' 线代 ')
    expect(files.create).toHaveBeenLastCalledWith('~notes-1', '线代.md', 'file', '')
    h.current.openCreate('dir', '数学')
    await submit('第一章')
    expect(files.create).toHaveBeenLastCalledWith('~notes-1', '数学/第一章', 'dir', '')
    h.current.openRename({ name: '线代.md', path: '数学/线代.md', type: 'file' })
    await submit('线性代数')
    expect(files.rename).toHaveBeenLastCalledWith('~notes-1', '数学/线代.md', '数学/线性代数.md', '')
    h.current.openRename({ name: 'Makefile', path: 'Makefile', type: 'file' })
    await submit('makefile2')
    expect(files.rename).toHaveBeenLastCalledWith('~notes-1', 'Makefile', 'makefile2', '')

    importFiles.mockResolvedValue({ items: [{ path: '讲义.pdf', type: 'file' }], skipped: [] })
    await h.current.importFiles('', [fakeFile('讲义.pdf', { path: '/Users/me/讲义.pdf' })])
    expect(feedback.success).toHaveBeenLastCalledWith('已复制「讲义.pdf」到 笔记本/')
  })
})

describe('重命名之前先收好编辑器里的内容（beforeRename）', () => {
  it('改好了：先收好、再改名、标签换了路径才放行，等着的保存拿到新的路径；没改成也放行，按原来的路径存', async () => {
    vi.stubGlobal('document', { documentElement: {} })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '0ms' }))
    const { useFileTree } = await load('hooks/useFileTree')
    const calls: unknown[] = []
    const files = api.files as typeof api.files & Record<'rename', ReturnType<typeof vi.fn>>
    files.rename = vi.fn(async () => void calls.push('rename'))
    files.tree.mockResolvedValue({ name: 'a1', path: 'a1', type: 'dir', children: [] })
    const opts = {
      beforeRename: vi.fn(async (path: string) => {
        calls.push(['before', path])
        return (moves: unknown) => void calls.push(['release', moves])
      }),
      onRenamed: () => void calls.push('renamed')
    }
    const h = rt.mount(() => useFileTree('c1', 'a1', opts))
    await flush()
    const rename = async (name: string): Promise<void> => {
      h.current.openRename({ name: 'a.md', path: 'a1/a.md', type: 'file' })
      await flush()
      await h.current.submitDialog(name)
      await flush()
    }
    await rename('b.md')
    expect(calls).toEqual([['before', 'a1/a.md'], 'rename', 'renamed', ['release', [{ from: 'a1/a.md', to: 'a1/b.md' }]]])
    calls.length = 0
    files.rename.mockRejectedValueOnce(new Error('已存在同名文件或文件夹'))
    await rename('c.md')
    expect(calls).toEqual([
      ['before', 'a1/a.md'],
      ['release', []]
    ])
  })
})

describe('编辑区标签：拖动换顺序、记住打开的标签（这次运行期间，记在主进程里）', () => {
  const KEY = 'c1/hw1'
  const paths = (h: { current: { tabs: { path: string }[] } }): string[] => h.current.tabs.map((t) => t.path)
  const lastSet = (): unknown => api.tabs.set.mock.calls.at(-1)

  /** 磁盘上的文件（files.read / write 读写它）和主进程里记着的标签（tabs.get / set） */
  function fakeDisk(files: Record<string, string>) {
    const disk = new Map(Object.entries(files))
    const memory = new Map<string, { paths: string[]; active: string | null }>()
    api.files.read.mockImplementation(async (_c: string, p: string) => {
      if (!disk.has(p)) throw new FakeApiError('文件不存在或已被删除')
      return text(disk.get(p)!)
    })
    api.files.write.mockImplementation(async (_c: string, p: string, v: string) => void disk.set(p, v))
    api.tabs.get.mockImplementation(async (k: string) => memory.get(k) ?? null)
    api.tabs.set.mockImplementation(async (k: string, t: { paths: string[]; active: string | null }) => {
      if (t.paths.length) memory.set(k, t)
      else memory.delete(k)
    })
    return { disk, memory }
  }

  async function mountTabs(key: string | null = KEY) {
    const { useEditorTabs } = await load('hooks/useEditorTabs')
    const h = rt.mount(() => useEditorTabs('c1', { memoryKey: key ?? undefined }))
    await flush()
    return h
  }

  it('moveTab：挪到第几个空隙（按挪动前的位置数），放回原处不变', async () => {
    const { moveTab } = await load('hooks/useEditorTabs')
    const list = ['a', 'b', 'c', 'd'].map((path) => ({ path }))
    const order = (gap: number, path = 'b'): string => moveTab(list, path, gap).map((t: { path: string }) => t.path).join('')
    expect(order(0)).toBe('bacd')
    expect(order(3)).toBe('acbd')
    expect(order(4)).toBe('acdb')
    expect(order(0, 'd')).toBe('dabc')
    expect(order(2, 'a')).toBe('bacd')
    // 越界的按两头算
    expect(order(-3)).toBe('bacd')
    expect(order(99)).toBe('acdb')
    // 前后两个空隙都是原来的位置；没有这个标签：原样返回同一个数组
    expect(moveTab(list, 'b', 1)).toBe(list)
    expect(moveTab(list, 'b', 2)).toBe(list)
    expect(moveTab(list, 'x', 0)).toBe(list)
  })

  it('没有记着的标签：恢复完什么都不打开；之后打开、换顺序、换当前、改名、关闭都记下来', async () => {
    const { memory } = fakeDisk({ 'hw1/a.md': 'a', 'hw1/b.md': 'b', 'hw1/c.py': 'c', 'hw1/sub/d.md': 'd' })
    const h = await mountTabs()
    expect(api.tabs.get).toHaveBeenCalledWith(KEY)
    expect(h.current.restored).toBe(true)
    expect(paths(h)).toEqual([])
    for (const p of ['hw1/a.md', 'hw1/b.md', 'hw1/c.py', 'hw1/sub/d.md']) await h.current.open(p)
    await flush()
    expect(memory.get(KEY)).toEqual({ paths: ['hw1/a.md', 'hw1/b.md', 'hw1/c.py', 'hw1/sub/d.md'], active: 'hw1/sub/d.md' })
    h.current.move('hw1/c.py', 0)
    await flush()
    expect(paths(h)).toEqual(['hw1/c.py', 'hw1/a.md', 'hw1/b.md', 'hw1/sub/d.md'])
    expect(memory.get(KEY)?.paths).toEqual(['hw1/c.py', 'hw1/a.md', 'hw1/b.md', 'hw1/sub/d.md'])
    h.current.setActive('hw1/a.md')
    await flush()
    expect(memory.get(KEY)?.active).toBe('hw1/a.md')
    h.current.renamePath('hw1/sub', 'hw1/notes')
    await flush()
    expect(memory.get(KEY)?.paths).toEqual(['hw1/c.py', 'hw1/a.md', 'hw1/b.md', 'hw1/notes/d.md'])
    await h.current.close('hw1/b.md')
    h.current.closeUnder('hw1/notes')
    await flush()
    expect(memory.get(KEY)).toEqual({ paths: ['hw1/c.py', 'hw1/a.md'], active: 'hw1/a.md' })
    // 编辑内容不往主进程记（只记路径）；只有内容变了时不再记一遍
    const calls = api.tabs.set.mock.calls.length
    h.current.change('hw1/a.md', 'a 改了')
    await flush()
    expect(api.tabs.set).toHaveBeenCalledTimes(calls)
    // 全关了：不再记（下次进来打开 README）
    await h.current.close('hw1/c.py')
    feedback.confirm.mockResolvedValueOnce(true)
    await h.current.close('hw1/a.md')
    await flush()
    expect(memory.has(KEY)).toBe(false)
    h.unmount()
  })

  it('回来时按原来的顺序恢复、内容从磁盘重新读，当前标签不变；不在了的文件不再打开；图片、二进制照常', async () => {
    const { disk, memory } = fakeDisk({ 'hw1/a.md': 'a 旧', 'hw1/b.py': 'print(1)', 'hw1/pic.png': '' })
    memory.set(KEY, { paths: ['hw1/b.py', 'hw1/gone.md', 'hw1/pic.png', 'hw1/a.md', 'hw1/data.bin'], active: 'hw1/a.md' })
    disk.set('hw1/a.md', 'a 新')
    const read = api.files.read.getMockImplementation() as (c: string, p: string) => Promise<unknown>
    api.files.read.mockImplementation(async (c: string, p: string) => (p === 'hw1/data.bin' ? { kind: 'binary', size: 9 } : read(c, p)))
    let resolveGet!: () => void
    const gate = new Promise<void>((r) => (resolveGet = r))
    const get = api.tabs.get.getMockImplementation() as (k: string) => Promise<unknown>
    api.tabs.get.mockImplementation(async (k: string) => {
      await gate
      return get(k)
    })
    const h = await mountTabs()
    // 恢复好之前不往回记（不然空列表会把记着的冲掉）
    expect(h.current.restored).toBe(false)
    expect(api.tabs.set).not.toHaveBeenCalled()
    resolveGet()
    await flush()
    expect(h.current.restored).toBe(true)
    expect(paths(h)).toEqual(['hw1/b.py', 'hw1/pic.png', 'hw1/a.md', 'hw1/data.bin'])
    expect(h.current.active).toBe('hw1/a.md')
    const tab = (p: string) => h.current.tabs.find((t: { path: string }) => t.path === p)
    expect(tab('hw1/a.md')).toMatchObject({ kind: 'markdown', text: 'a 新', saved: 'a 新' })
    expect(tab('hw1/b.py')).toMatchObject({ kind: 'text', text: 'print(1)' })
    expect(tab('hw1/pic.png')).toMatchObject({ kind: 'image' })
    expect(tab('hw1/data.bin')).toMatchObject({ kind: 'binary', size: 9 })
    // 记着的也去掉了不在的文件
    expect(lastSet()).toEqual([KEY, { paths: ['hw1/b.py', 'hw1/pic.png', 'hw1/a.md', 'hw1/data.bin'], active: 'hw1/a.md' }])
    h.unmount()
  })

  it('当前标签的文件不在了：换成它后面的那个，后面没有就最后一个', async () => {
    const { memory } = fakeDisk({ 'hw1/a.md': 'a', 'hw1/c.md': 'c' })
    memory.set(KEY, { paths: ['hw1/a.md', 'hw1/b.md', 'hw1/c.md'], active: 'hw1/b.md' })
    let h = await mountTabs()
    expect(paths(h)).toEqual(['hw1/a.md', 'hw1/c.md'])
    expect(h.current.active).toBe('hw1/c.md')
    h.unmount()
    memory.set(KEY, { paths: ['hw1/a.md', 'hw1/c.md', 'hw1/gone.md'], active: 'hw1/gone.md' })
    h = await mountTabs()
    expect(h.current.active).toBe('hw1/c.md')
    h.unmount()
    // 一个都不在了：什么都不打开，也不再记
    memory.set(KEY, { paths: ['hw1/x.md', 'hw1/y.md'], active: 'hw1/x.md' })
    h = await mountTabs()
    expect(h.current.restored).toBe(true)
    expect(paths(h)).toEqual([])
    expect(memory.has(KEY)).toBe(false)
    h.unmount()
  })

  it('别的原因读不了（不是文件不在了）：照样打开成出错的标签，记着的不丢；文件树里再点一下重新读', async () => {
    const { memory } = fakeDisk({ 'hw1/a.md': 'a', 'hw1/b.md': 'b' })
    const read = api.files.read.getMockImplementation() as (c: string, p: string) => Promise<unknown>
    let broken = (p: string): boolean => p === 'hw1/b.md'
    api.files.read.mockImplementation(async (c: string, p: string) => {
      if (broken(p)) throw new FakeApiError('EIO: i/o error, read')
      return read(c, p)
    })
    memory.set(KEY, { paths: ['hw1/a.md', 'hw1/b.md', 'hw1/pic.png', 'hw1/gone.md'], active: 'hw1/b.md' })
    let h = await mountTabs()
    expect(paths(h)).toEqual(['hw1/a.md', 'hw1/b.md'])
    expect(h.current.active).toBe('hw1/b.md')
    expect(h.current.tabs[1]).toMatchObject({ path: 'hw1/b.md', error: 'EIO: i/o error, read' })
    expect(memory.get(KEY)).toEqual({ paths: ['hw1/a.md', 'hw1/b.md'], active: 'hw1/b.md' })
    broken = () => false
    await h.current.open('hw1/b.md')
    await flush()
    expect(h.current.tabs[1]).toMatchObject({ path: 'hw1/b.md', kind: 'markdown', text: 'b' })
    expect(h.current.tabs[1].error).toBeUndefined()
    h.unmount()

    // 一个都读不了（课程文件夹暂时访问不了）：标签都在，记着的原样不动
    api.files.read.mockImplementation(async () => {
      throw new FakeApiError('这门课的仓库还没有下载到本地，请先在课程管理里同步')
    })
    memory.set(KEY, { paths: ['hw1/a.md', 'hw1/pic.png'], active: 'hw1/pic.png' })
    h = await mountTabs()
    expect(paths(h)).toEqual(['hw1/a.md', 'hw1/pic.png'])
    expect(h.current.active).toBe('hw1/pic.png')
    expect(h.current.tabs.map((t: { error?: string }) => t.error)).toEqual([
      '这门课的仓库还没有下载到本地，请先在课程管理里同步',
      '这门课的仓库还没有下载到本地，请先在课程管理里同步'
    ])
    expect(h.current.tabs[1]).toMatchObject({ kind: 'image' })
    expect(memory.get(KEY)).toEqual({ paths: ['hw1/a.md', 'hw1/pic.png'], active: 'hw1/pic.png' })
    h.unmount()
  })

  it('恢复好之前已经打开了别的文件：记着的排在前面，当前标签还是刚打开的', async () => {
    const { memory } = fakeDisk({ 'hw1/a.md': 'a', 'hw1/b.md': 'b', 'hw1/new.md': 'n' })
    memory.set(KEY, { paths: ['hw1/a.md', 'hw1/b.md'], active: 'hw1/a.md' })
    let resolveGet!: () => void
    const gate = new Promise<void>((r) => (resolveGet = r))
    const get = api.tabs.get.getMockImplementation() as (k: string) => Promise<unknown>
    api.tabs.get.mockImplementation(async (k: string) => {
      await gate
      return get(k)
    })
    const h = await mountTabs()
    await h.current.open('hw1/new.md')
    await h.current.open('hw1/b.md')
    await flush()
    resolveGet()
    await flush()
    expect(paths(h)).toEqual(['hw1/a.md', 'hw1/new.md', 'hw1/b.md'])
    expect(h.current.active).toBe('hw1/b.md')
    expect(memory.get(KEY)).toEqual({ paths: ['hw1/a.md', 'hw1/new.md', 'hw1/b.md'], active: 'hw1/b.md' })
    h.unmount()
  })

  it('离开时没保存的修改照常自动保存；马上回来时等它写完再读，恢复的是保存后的内容', async () => {
    const { disk } = fakeDisk({ 'hw1/a.md': 'old' })
    let h = await mountTabs()
    await h.current.open('hw1/a.md')
    await flush()
    h.current.change('hw1/a.md', 'new')
    await flush()
    let finishWrite!: () => void
    api.files.write.mockImplementationOnce(
      (_c: string, p: string, v: string) =>
        new Promise<void>((r) => (finishWrite = () => {
          disk.set(p, v)
          r()
        }))
    )
    h.unmount()
    expect(api.files.write).toHaveBeenCalledWith('c1', 'hw1/a.md', 'new')
    h = await mountTabs()
    expect(h.current.restored).toBe(false)
    finishWrite()
    await flush()
    expect(h.current.restored).toBe(true)
    expect(h.current.tabs).toEqual([expect.objectContaining({ path: 'hw1/a.md', text: 'new', saved: 'new' })])
    h.unmount()
  })

  it('没有 memoryKey：不读也不记（restored 一直是 true）', async () => {
    fakeDisk({ 'hw1/a.md': 'a' })
    const h = await mountTabs(null)
    expect(h.current.restored).toBe(true)
    await h.current.open('hw1/a.md')
    await flush()
    expect(api.tabs.get).not.toHaveBeenCalled()
    expect(api.tabs.set).not.toHaveBeenCalled()
    h.unmount()
  })
})

describe('编辑区分成左右两栏：一个文件只在一栏里，「在右边打开」是挪过去；焦点那一栏的当前标签是 active；右边空了只剩一栏；按作业记在主进程里', () => {
  const KEY = 'c1/hw1'
  type T = { path: string; group: 0 | 1 }
  const g = (h: { current: { tabs: T[] } }, group: 0 | 1): string[] => h.current.tabs.filter((t) => t.group === group).map((t) => t.path)

  /** 磁盘上的文件和主进程里记着的标签（用真的 api/tabs.ts，只在内存里） */
  async function setup(files: Record<string, string>) {
    const { createTabsApi } = await import('../src/main/api/tabs')
    const main = createTabsApi()
    api.tabs.get.mockImplementation((k: string) => main.get(k))
    api.tabs.set.mockImplementation((k: string, t: unknown) => main.set(k, t as never))
    const disk = new Map(Object.entries(files))
    api.files.read.mockImplementation(async (_c: string, p: string) => {
      if (!disk.has(p)) throw new FakeApiError('文件不存在或已被删除')
      return text(disk.get(p)!)
    })
    api.files.write.mockImplementation(async (_c: string, p: string, v: string) => void disk.set(p, v))
    return { main, disk }
  }
  async function mountTabs() {
    const { useEditorTabs } = await load('hooks/useEditorTabs')
    const h = rt.mount(() => useEditorTabs('c1', { memoryKey: KEY }))
    await flush()
    return h
  }
  /** 按下 ⌘\ （window 上的 keydown 监听都给一遍，和浏览器一样） */
  const pressSplit = (): void => {
    const add = (globalThis as unknown as { window: { addEventListener: ReturnType<typeof vi.fn> } }).window.addEventListener
    const e = { metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, repeat: false, key: '\\', code: 'Backslash', target: null, preventDefault: vi.fn(), stopPropagation: vi.fn() }
    for (const [type, fn] of add.mock.calls) if (type === 'keydown') fn(e)
  }

  it('placeTab / nextActive / viewAfter / openTabsOf：同一栏里换顺序、放到另一栏的第几个空隙；关闭、挪走后当前标签换成同一栏里旁边的', async () => {
    const { placeTab, nextActive, viewAfter, openTabsOf, oneGroupIfLeftEmpty } = await load('hooks/useEditorTabs')
    const list: T[] = [
      { path: 'a', group: 0 },
      { path: 'x', group: 1 },
      { path: 'b', group: 0 },
      { path: 'y', group: 1 },
      { path: 'c', group: 0 }
    ]
    const show = (l: T[]): string => l.map((t) => t.path + t.group).join(' ')
    // 同一栏里换顺序：别的栏的位置不动
    expect(show(placeTab(list, 'c', 0, 0))).toBe('c0 x1 a0 y1 b0')
    expect(placeTab(list, 'b', 0, 1)).toBe(list)
    expect(placeTab(list, 'nope', 1)).toBe(list)
    // 放到另一栏：第 gap 个空隙，不传放到最后面
    expect(show(placeTab(list, 'b', 1, 0))).toBe('a0 b1 x1 y1 c0')
    expect(show(placeTab(list, 'b', 1, 1))).toBe('a0 x1 b1 y1 c0')
    expect(show(placeTab(list, 'b', 1))).toBe('a0 x1 y1 b1 c0')
    expect(show(placeTab(list, 'y', 0))).toBe('a0 x1 b0 c0 y0')
    // 那一栏还没有标签：放到最后面
    expect(show(placeTab([{ path: 'a', group: 0 }, { path: 'b', group: 0 }] as T[], 'a', 1))).toBe('b0 a1')

    // 关了 b（左边的当前标签）：换成左边它后面的 c，右边不动；关了最后一个就是前面那个
    const noB = list.filter((t) => t.path !== 'b')
    expect(nextActive(list, noB, 0, 'b')).toBe('c')
    expect(nextActive(list, noB, 1, 'y')).toBe('y')
    expect(nextActive(list, list.filter((t) => t.path !== 'c'), 0, 'c')).toBe('b')
    expect(nextActive(list, list.filter((t) => t.group === 0), 1, 'x')).toBeNull()

    const v = { actives: ['b', 'y'], focused: 1 }
    // 挪到另一栏的成为那一栏的当前标签，焦点过去
    expect(viewAfter(list, placeTab(list, 'b', 1), v, 'b')).toEqual({ actives: ['c', 'b'], focused: 1 })
    // 右边空了：只剩一栏，焦点回到左边
    const onlyLeft = list.filter((t) => t.group === 0)
    expect(viewAfter(list, onlyLeft, v)).toEqual({ actives: ['b', null], focused: 0 })
    // 左边空了：右边的都挪到左边，右边的当前标签成了左边的
    const onlyRight = list.filter((t) => t.group === 1)
    expect(show(oneGroupIfLeftEmpty(onlyRight))).toBe('x0 y0')
    expect(oneGroupIfLeftEmpty(list)).toBe(list)
    expect(viewAfter(list, onlyRight, v)).toEqual({ actives: ['y', null], focused: 0 })

    // 记到主进程里的：不分栏时和以前一样
    expect(openTabsOf(onlyLeft, { actives: ['b', null], focused: 0 })).toEqual({ paths: ['a', 'b', 'c'], active: 'b' })
    expect(openTabsOf(list, v)).toEqual({
      paths: ['a', 'b', 'c', 'x', 'y'],
      active: 'y',
      groups: [
        { paths: ['a', 'b', 'c'], active: 'b' },
        { paths: ['x', 'y'], active: 'y' }
      ],
      focused: 1
    })
  })

  it('两栏的编辑模式等：各改各的；刚分栏时右边跟左边一样，左边空了时左边跟右边一样；以前存的没有 right，两边都用那一份', async () => {
    const disk = new Map([['ss.workspace.markdown', JSON.stringify({ mode: 'source', preview: false, ratio: 0.3, pasteMath: 'keep' })]])
    vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v) })
    const { getPaneMarkdown, setMarkdownPrefs, getMarkdownPrefs } = await load('hooks/useMarkdownPrefs')
    const { useEditorTabs } = await load('hooks/useEditorTabs')
    const old = { mode: 'source', preview: false, ratio: 0.3 }
    expect([getPaneMarkdown(0), getPaneMarkdown(1)]).toEqual([expect.objectContaining(old), old])
    api.files.read.mockResolvedValue(text('x'))
    const h = rt.mount(() => useEditorTabs('c1', {}))
    for (const p of ['a.md', 'b.md']) await h.current.open(p)
    await flush()
    setMarkdownPrefs({ mode: 'ir' })
    expect(getPaneMarkdown(1).mode).toBe('source')
    // 刚分栏：右边跟左边一样
    h.current.moveToGroup('b.md', 1)
    await flush()
    expect(getPaneMarkdown(1)).toEqual({ ...old, mode: 'ir' })
    // 分着栏时再挪一个过去：右边的不动
    setMarkdownPrefs({ right: { ...old, mode: 'source', preview: true } })
    await h.current.open('c.md', { group: 0 })
    await flush()
    h.current.moveToGroup('c.md', 1)
    await flush()
    expect([getPaneMarkdown(0).mode, getPaneMarkdown(1).mode]).toEqual(['ir', 'source'])
    // 左边关空了：剩下的一栏和原来的右边一样
    await h.current.close('a.md')
    await flush()
    expect(h.current.split).toBe(false)
    expect(getPaneMarkdown(0)).toMatchObject({ mode: 'source', preview: true })
    expect(getMarkdownPrefs().pasteMath).toBe('keep')
    expect(JSON.parse(disk.get('ss.workspace.markdown')!)).toMatchObject({ mode: 'source', pasteMath: 'keep', right: { mode: 'source' } })
  })

  it('拖动标签松开会放到哪（dropTargetOf）、两栏的列宽（columnsOf / clampRatio）：左边唯一的标签不能放到右边；两栏都至少 280 宽', async () => {
    const { dropTargetOf } = await load('hooks/useTabDrag')
    const { columnsOf, clampRatio } = await load('hooks/useGroupDivider')
    const gapIn = (group: 0 | 1) => ({ group, gap: 2 })
    // 不分栏：编辑区右半边是「在右边打开」，左半边、别处按横着的位置在标签栏里换顺序
    expect(dropTargetOf(0, false, true, { body: 1 }, gapIn)).toEqual({ zone: 'half' })
    expect(dropTargetOf(0, false, true, { body: 0 }, gapIn)).toEqual({ group: 0, gap: 2 })
    expect(dropTargetOf(0, false, true, null, gapIn)).toEqual({ group: 0, gap: 2 })
    expect(dropTargetOf(0, false, true, { bar: 0 }, gapIn)).toEqual({ group: 0, gap: 2 })
    // 左边只剩这一个标签：右半边、右边那一栏都放不过去
    expect(dropTargetOf(0, false, false, { body: 1 }, gapIn)).toEqual({ group: 0, gap: 2 })
    expect(dropTargetOf(0, true, false, { body: 1 }, gapIn)).toEqual({ group: 0, gap: 2 })
    expect(dropTargetOf(0, true, false, { bar: 1 }, gapIn)).toBeNull()
    // 分栏：另一栏的编辑区是挪过去（放到最后面），自己这一栏的编辑区在标签栏里换顺序；另一栏的标签栏放到那个空隙
    expect(dropTargetOf(0, true, true, { body: 1 }, gapIn)).toEqual({ zone: 1 })
    expect(dropTargetOf(1, true, true, { body: 0 }, gapIn)).toEqual({ zone: 0 })
    expect(dropTargetOf(1, true, true, { body: 1 }, gapIn)).toEqual({ group: 1, gap: 2 })
    expect(dropTargetOf(0, true, true, { bar: 1 }, gapIn)).toEqual({ group: 1, gap: 2 })
    expect(dropTargetOf(1, true, true, { bar: 0 }, gapIn)).toEqual({ group: 0, gap: 2 })

    // 列宽：不分栏时右边一栏是 0；记着的比例不对时各一半，最多 80%
    expect(columnsOf(false, 0.3)).toBe('minmax(0, 100fr) 0px minmax(0, 0fr)')
    expect(columnsOf(true, 0.5)).toBe('minmax(0, 50fr) 1px minmax(0, 50fr)')
    expect(columnsOf(true, Number.NaN)).toBe('minmax(0, 50fr) 1px minmax(0, 50fr)')
    expect(columnsOf(true, 0.95)).toMatch(/^minmax\(0, 80fr\) 1px /)
    // 拖动条：两栏都至少 280 宽；编辑区太窄时各一半
    expect(clampRatio(0.1, 1000) * 1000).toBeCloseTo(280)
    expect(clampRatio(0.9, 1000) * 1000).toBeCloseTo(720)
    expect(clampRatio(0.4, 1000)).toBe(0.4)
    expect(clampRatio(0.1, 2000)).toBe(0.2)
    expect(clampRatio(0.2, 400)).toBe(0.5)
  })

  it('在右边打开：标签挪过去（不会两边各一个），焦点到右边、⌘S 存右边的；再打开左边的文件焦点回到左边；新打开的开在焦点那一栏', async () => {
    const { disk } = await setup({ 'hw1/a.md': 'a', 'hw1/b.md': 'b', 'hw1/c.md': 'c', 'hw1/d.md': 'd' })
    const h = await mountTabs()
    for (const p of ['hw1/a.md', 'hw1/b.md', 'hw1/c.md']) await h.current.open(p)
    await flush()
    expect(h.current.split).toBe(false)
    expect(h.current.active).toBe('hw1/c.md')
    // 左边只剩一个标签时不能挪到右边（左边不能空着）
    expect(h.current.canOpenRight('hw1/b.md')).toBe(true)
    expect(h.current.canOpenRight('hw1/new.md')).toBe(true)

    h.current.moveToGroup('hw1/b.md', 1)
    await flush()
    expect(h.current.split).toBe(true)
    expect(g(h, 0)).toEqual(['hw1/a.md', 'hw1/c.md'])
    expect(g(h, 1)).toEqual(['hw1/b.md'])
    expect(h.current.tabs).toHaveLength(3)
    expect(h.current.actives).toEqual(['hw1/c.md', 'hw1/b.md'])
    expect(h.current.focused).toBe(1)
    expect(h.current.active).toBe('hw1/b.md')

    // 焦点那一栏的当前标签：⌘S 存它
    h.current.change('hw1/b.md', 'b 改了')
    h.current.change('hw1/c.md', 'c 改了')
    await flush()
    await h.current.save()
    expect(disk.get('hw1/b.md')).toBe('b 改了')
    expect(disk.get('hw1/c.md')).toBe('c')

    // 打开已经开在左边的文件：焦点回到左边、切到它（不在右边再开一个）
    await h.current.open('hw1/a.md')
    await flush()
    expect(h.current.focused).toBe(0)
    expect(h.current.actives).toEqual(['hw1/a.md', 'hw1/b.md'])
    expect(h.current.active).toBe('hw1/a.md')
    // 点了右边：新打开的开在右边
    h.current.focusGroup(1)
    await flush()
    await h.current.open('hw1/d.md')
    await flush()
    expect(g(h, 1)).toEqual(['hw1/b.md', 'hw1/d.md'])
    expect(h.current.active).toBe('hw1/d.md')
    // 文件树里「在右边打开」左边的文件：挪过去
    await h.current.open('hw1/c.md', { group: 1 })
    await flush()
    expect(g(h, 0)).toEqual(['hw1/a.md'])
    expect(g(h, 1)).toEqual(['hw1/b.md', 'hw1/d.md', 'hw1/c.md'])
    expect(h.current.actives).toEqual(['hw1/a.md', 'hw1/c.md'])
    // 现在 a 是左边唯一的标签：不能再挪到右边，文件树里「在右边打开」它只是切过去
    expect(h.current.canOpenRight('hw1/a.md')).toBe(false)
    await h.current.open('hw1/a.md', { group: 1 })
    await flush()
    expect(g(h, 0)).toEqual(['hw1/a.md'])
    expect(h.current.focused).toBe(0)
    h.unmount()
  })

  it('关闭、移到左边：当前标签换成同一栏旁边的；右边空了只剩一栏；左边全关了右边的挪到左边；关闭其他只关这一栏的', async () => {
    await setup({ 'hw1/a.md': 'a', 'hw1/b.md': 'b', 'hw1/c.md': 'c', 'hw1/d.md': 'd' })
    const h = await mountTabs()
    for (const p of ['hw1/a.md', 'hw1/b.md', 'hw1/c.md', 'hw1/d.md']) await h.current.open(p)
    await flush()
    h.current.moveToGroup('hw1/b.md', 1)
    h.current.moveToGroup('hw1/c.md', 1)
    await flush()
    expect(g(h, 1)).toEqual(['hw1/b.md', 'hw1/c.md'])
    expect(h.current.actives).toEqual(['hw1/d.md', 'hw1/c.md'])
    // 右边的标签拖到左边标签栏的最前面
    h.current.moveToGroup('hw1/c.md', 0, 0)
    await flush()
    expect(g(h, 0)).toEqual(['hw1/c.md', 'hw1/a.md', 'hw1/d.md'])
    expect(h.current.actives).toEqual(['hw1/c.md', 'hw1/b.md'])
    expect(h.current.focused).toBe(0)
    // 在一栏里换顺序：当前标签、焦点不变
    h.current.move('hw1/c.md', 3)
    await flush()
    expect(g(h, 0)).toEqual(['hw1/a.md', 'hw1/d.md', 'hw1/c.md'])
    expect(h.current.active).toBe('hw1/c.md')

    // 关闭其他：只关左边的（右边的 b 还在）
    await h.current.closeOthers('hw1/d.md')
    await flush()
    expect(g(h, 0)).toEqual(['hw1/d.md'])
    expect(g(h, 1)).toEqual(['hw1/b.md'])
    expect(h.current.actives).toEqual(['hw1/d.md', 'hw1/b.md'])

    // 右边最后一个关掉：只剩一栏，焦点回到左边
    h.current.focusGroup(1)
    await flush()
    expect(h.current.active).toBe('hw1/b.md')
    await h.current.close('hw1/b.md')
    await flush()
    expect(h.current.split).toBe(false)
    expect(h.current.focused).toBe(0)
    expect(h.current.active).toBe('hw1/d.md')
    // 不分栏时点不到右边
    h.current.focusGroup(1)
    await flush()
    expect(h.current.focused).toBe(0)

    // 左边的全关了：右边的都挪到左边
    await h.current.open('hw1/a.md')
    await flush()
    h.current.moveToGroup('hw1/a.md', 1)
    await flush()
    expect(h.current.actives).toEqual(['hw1/d.md', 'hw1/a.md'])
    await h.current.close('hw1/d.md')
    await flush()
    expect(h.current.split).toBe(false)
    expect(h.current.tabs).toEqual([expect.objectContaining({ path: 'hw1/a.md', group: 0 })])
    expect(h.current.active).toBe('hw1/a.md')

    // 右边的移到左边（放到最后面）：右边空了，只剩一栏
    await h.current.open('hw1/b.md')
    await flush()
    h.current.moveToGroup('hw1/a.md', 1)
    await flush()
    h.current.moveToGroup('hw1/a.md', 0)
    await flush()
    expect(h.current.split).toBe(false)
    expect(g(h, 0)).toEqual(['hw1/b.md', 'hw1/a.md'])
    expect(h.current.active).toBe('hw1/a.md')
    h.unmount()
  })

  it('⌘\\：焦点在左边时把当前标签放到右边，在右边时放回左边；左边只有一个标签时不动；改名时两栏的当前标签跟着改', async () => {
    await setup({ 'hw1/a.md': 'a', 'hw1/sub/b.md': 'b' })
    const h = await mountTabs()
    await h.current.open('hw1/a.md')
    await flush()
    pressSplit()
    await flush()
    expect(h.current.split).toBe(false)
    await h.current.open('hw1/sub/b.md')
    await flush()
    pressSplit()
    await flush()
    expect(g(h, 1)).toEqual(['hw1/sub/b.md'])
    expect(h.current.active).toBe('hw1/sub/b.md')
    h.current.renamePath('hw1/sub', 'hw1/notes')
    await flush()
    expect(h.current.actives).toEqual(['hw1/a.md', 'hw1/notes/b.md'])
    pressSplit()
    await flush()
    expect(h.current.split).toBe(false)
    expect(g(h, 0)).toEqual(['hw1/a.md', 'hw1/notes/b.md'])
    expect(h.current.active).toBe('hw1/notes/b.md')
    h.unmount()
  })

  it('记住分栏：两栏的标签、当前标签、焦点在哪一栏，回来时照样分成两栏；左边的文件都不在了只剩一栏；旧的样子（只有 paths / active）照样恢复成一栏', async () => {
    const { main, disk } = await setup({ 'hw1/a.md': 'a', 'hw1/b.md': 'b', 'hw1/c.md': 'c' })
    let h = await mountTabs()
    for (const p of ['hw1/a.md', 'hw1/b.md', 'hw1/c.md']) await h.current.open(p)
    await flush()
    h.current.moveToGroup('hw1/c.md', 1)
    h.current.setActive('hw1/a.md')
    await flush()
    expect(await main.get(KEY)).toEqual({
      paths: ['hw1/a.md', 'hw1/b.md', 'hw1/c.md'],
      active: 'hw1/a.md',
      groups: [
        { paths: ['hw1/a.md', 'hw1/b.md'], active: 'hw1/a.md' },
        { paths: ['hw1/c.md'], active: 'hw1/c.md' }
      ],
      focused: 0
    })
    h.current.focusGroup(1)
    await flush()
    expect((await main.get(KEY))?.focused).toBe(1)
    h.unmount()

    // 回来：照样两栏，焦点在右边
    h = await mountTabs()
    expect(h.current.split).toBe(true)
    expect(g(h, 0)).toEqual(['hw1/a.md', 'hw1/b.md'])
    expect(g(h, 1)).toEqual(['hw1/c.md'])
    expect(h.current.actives).toEqual(['hw1/a.md', 'hw1/c.md'])
    expect(h.current.focused).toBe(1)
    expect(h.current.active).toBe('hw1/c.md')
    expect(h.current.tabs.find((t: T) => t.path === 'hw1/c.md')).toMatchObject({ kind: 'markdown', text: 'c' })
    h.unmount()

    // 左边的文件都在别处删掉了：右边的挪到左边，只剩一栏
    disk.delete('hw1/a.md')
    disk.delete('hw1/b.md')
    h = await mountTabs()
    expect(h.current.split).toBe(false)
    expect(h.current.tabs).toEqual([expect.objectContaining({ path: 'hw1/c.md', group: 0 })])
    expect(h.current.active).toBe('hw1/c.md')
    expect(await main.get(KEY)).toEqual({ paths: ['hw1/c.md'], active: 'hw1/c.md' })
    h.unmount()

    // 旧的样子：都在左边
    disk.set('hw1/a.md', 'a')
    await main.set(KEY, { paths: ['hw1/a.md', 'hw1/c.md'], active: 'hw1/a.md' })
    h = await mountTabs()
    expect(h.current.split).toBe(false)
    expect(g(h, 0)).toEqual(['hw1/a.md', 'hw1/c.md'])
    expect(h.current.active).toBe('hw1/a.md')
    h.unmount()
  })
})

describe('每个文件读到哪（这次运行期间，记在主进程里）：先取好再恢复标签，攒一会儿一起交，改名跟着走，删掉了不再记', () => {
  const KEY = 'c1/hw1'
  /** 主进程那边用真的 api/positions.ts（只在内存里）；磁盘、记着的标签是假的 */
  async function setup(files: Record<string, string>, tabs?: { paths: string[]; active: string | null }) {
    const { createPositionsApi } = await import('../src/main/api/positions')
    const main = createPositionsApi()
    for (const k of ['get', 'set', 'rename', 'forget'] as const)
      api.positions[k].mockImplementation((...a: unknown[]) => (main[k] as (...x: unknown[]) => Promise<unknown>)(...a))
    const disk = new Map(Object.entries(files))
    api.files.read.mockImplementation(async (_c: string, p: string) => {
      if (!disk.has(p)) throw new FakeApiError('文件不存在或已被删除')
      return text(disk.get(p)!)
    })
    api.tabs.get.mockImplementation(async () => tabs ?? null)
    return { main, disk }
  }
  async function mountTabs() {
    const { useEditorTabs } = await load('hooks/useEditorTabs')
    const h = rt.mount(() => useEditorTabs('c1', { memoryKey: KEY }))
    await flush()
    return h
  }
  const pagehide = (): (() => void) => {
    const add = (globalThis as unknown as { window: { addEventListener: ReturnType<typeof vi.fn> } }).window.addEventListener
    return add.mock.calls.filter(([t]) => t === 'pagehide').at(-1)![1]
  }

  it('进来时等记着的位置取好了才恢复标签（编辑器一打开就能滚回去）；取的时候已经记下的新位置不被盖掉', async () => {
    const { main } = await setup({ 'hw1/a.md': 'a', 'hw1/b.py': 'b' }, { paths: ['hw1/a.md', 'hw1/b.py'], active: 'hw1/a.md' })
    await main.set('c1', { 'hw1/a.md': { view: 'edit', top: 900, height: 9000, count: 40, block: 12, offset: 3 }, 'hw1/b.py': { view: 'code', top: 5 } })
    let open!: () => void
    const gate = new Promise<void>((r) => (open = r))
    api.positions.get.mockImplementation(async (c: string) => {
      await gate
      return main.get(c)
    })
    const h = await mountTabs()
    expect(h.current.restored).toBe(false)
    expect(h.current.tabs).toEqual([])
    // 还没取到时就滚了 b.py：留着这次的
    h.current.savePosition('hw1/b.py', { view: 'code', top: 77 })
    open()
    await flush()
    expect(h.current.restored).toBe(true)
    expect(h.current.tabs.map((t: { path: string }) => t.path)).toEqual(['hw1/a.md', 'hw1/b.py'])
    expect(h.current.positionOf('hw1/a.md')).toEqual({ view: 'edit', top: 900, height: 9000, count: 40, block: 12, offset: 3 })
    expect(h.current.positionOf('hw1/b.py')).toEqual({ view: 'code', top: 77 })
    expect(h.current.positionOf('hw1/none.md')).toBeNull()
    expect(api.positions.get).toHaveBeenCalledTimes(1)
    expect(api.positions.get).toHaveBeenCalledWith('c1')
    h.unmount()
  })

  it('报告的位置和记着的合在一起（只报了滚动的，光标照旧）；攒 400 毫秒一起交一次；离开工作区、重新加载页面（pagehide）时马上交', async () => {
    const { main } = await setup({ 'hw1/a.md': 'a' })
    const h = await mountTabs()
    h.current.savePosition('hw1/a.md', { view: 'edit', top: 100, height: 5000, count: 30, block: 2, offset: 0 })
    h.current.savePosition('hw1/a.md', { caret: { anchor: 7, head: 9 } })
    h.current.savePosition('hw1/a.md', { view: 'edit', top: 300, height: 5000, count: 30, block: 6, offset: 4 })
    h.current.savePosition('hw1/pic.png', { view: 'image', zoom: 2 })
    expect(h.current.positionOf('hw1/a.md')).toEqual({ view: 'edit', top: 300, height: 5000, count: 30, block: 6, offset: 4, caret: { anchor: 7, head: 9 } })
    expect(api.positions.set).not.toHaveBeenCalled()
    await new Promise((r) => setTimeout(r, 450))
    expect(api.positions.set).toHaveBeenCalledTimes(1)
    expect(await main.get('c1')).toEqual({
      'hw1/a.md': { view: 'edit', top: 300, height: 5000, count: 30, block: 6, offset: 4, caret: { anchor: 7, head: 9 } },
      'hw1/pic.png': { view: 'image', zoom: 2 }
    })
    // 没有新的就不再交
    await new Promise((r) => setTimeout(r, 450))
    expect(api.positions.set).toHaveBeenCalledTimes(1)

    h.current.savePosition('hw1/a.md', { top: 10 })
    pagehide()()
    expect(api.positions.set).toHaveBeenCalledTimes(2)
    expect((await main.get('c1'))['hw1/a.md']).toMatchObject({ top: 10, caret: { anchor: 7, head: 9 } })
    h.current.savePosition('hw1/a.md', { top: 20 })
    h.unmount()
    expect(api.positions.set).toHaveBeenCalledTimes(3)
    expect((await main.get('c1'))['hw1/a.md']).toMatchObject({ top: 20 })
    // 回来：从主进程取到的就是离开时的
    const again = await mountTabs()
    expect(again.current.positionOf('hw1/a.md')).toMatchObject({ top: 20, caret: { anchor: 7, head: 9 } })
    again.unmount()
  })

  it('改名（文件、文件夹）：位置跟过去，攒着还没交的先交了再挪', async () => {
    const { main } = await setup({ 'hw1/a.md': 'a', 'hw1/sub/x.md': 'x', 'hw1/sub2/y.md': 'y' })
    const h = await mountTabs()
    h.current.savePosition('hw1/a.md', { top: 1 })
    h.current.savePosition('hw1/sub/x.md', { top: 2 })
    h.current.savePosition('hw1/sub2/y.md', { top: 3 })
    h.current.renamePath('hw1/a.md', 'hw1/答案.md')
    h.current.renamePath('hw1/sub', 'hw1/notes')
    expect(h.current.positionOf('hw1/a.md')).toBeNull()
    expect(h.current.positionOf('hw1/答案.md')).toEqual({ top: 1 })
    expect(h.current.positionOf('hw1/notes/x.md')).toEqual({ top: 2 })
    expect(h.current.positionOf('hw1/sub2/y.md')).toEqual({ top: 3 })
    await flush()
    expect(await main.get('c1')).toEqual({ 'hw1/答案.md': { top: 1 }, 'hw1/notes/x.md': { top: 2 }, 'hw1/sub2/y.md': { top: 3 } })
    h.unmount()
  })

  it('删掉了（文件树里删、回来时不在了、窗口回到前台重新读时不在了）：它和它下面的都不再记，攒着的也不交；别的原因读不了的照旧记着', async () => {
    const { main, disk } = await setup(
      { 'hw1/a.md': 'a', 'hw1/sub/x.md': 'x', 'hw1/b.md': 'b', 'hw1/c.md': 'c' },
      { paths: ['hw1/a.md', 'hw1/gone.md'], active: 'hw1/a.md' }
    )
    await main.set('c1', { 'hw1/gone.md': { top: 9 }, 'hw1/b.md': { top: 8 }, 'hw1/c.md': { top: 7 } })
    const h = await mountTabs()
    expect(h.current.positionOf('hw1/gone.md')).toBeNull()
    expect(api.positions.forget).toHaveBeenCalledWith('c1', 'hw1/gone.md')

    h.current.savePosition('hw1/sub/x.md', { top: 2 })
    h.current.closeUnder('hw1/sub')
    expect(h.current.positionOf('hw1/sub/x.md')).toBeNull()

    await h.current.open('hw1/b.md')
    await h.current.open('hw1/c.md')
    await flush()
    disk.delete('hw1/b.md')
    const read = api.files.read.getMockImplementation() as (c: string, p: string) => Promise<unknown>
    api.files.read.mockImplementation(async (c: string, p: string) => {
      if (p === 'hw1/c.md') throw new FakeApiError('EIO: i/o error, read')
      return read(c, p)
    })
    await h.current.reloadFromDisk(null, false)
    await flush()
    expect(h.current.positionOf('hw1/b.md')).toBeNull()
    expect(h.current.positionOf('hw1/c.md')).toEqual({ top: 7 })
    h.unmount()
    expect(await main.get('c1')).toEqual({ 'hw1/c.md': { top: 7 } })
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
    // 最后一个参数：作业文件夹（复制进来的记到它的撤销历史里）
    expect(importFiles).toHaveBeenCalledWith('c1', 'a1/data', local, 'a1')
    expect(api.files.importData).toHaveBeenCalledWith('c1', 'a1/data', 'web.png', new Uint8Array([1, 2, 3]), 'a1')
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

  it('粘贴：复制好了才 resolve（这时按的 ⌘Z 等它，见 useFileUndo 的 wait）', async () => {
    const h = await mountTree()
    let finish!: (r: unknown) => void
    api.files.importData.mockImplementationOnce(() => new Promise((r) => (finish = r)))
    let done = false
    const pasting = h.current.paste('a1', [fakeFile('image.png', { type: 'image/png' })]).then(() => (done = true))
    await flush()
    expect(api.files.importData).toHaveBeenCalledTimes(1)
    expect(done).toBe(false)
    finish({ items: [{ path: 'a1/x.png', type: 'file' }], skipped: [] })
    await pasting
    expect(done).toBe(true)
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

describe('文件树里拖动移动（useTreeMove）：重名一个一个问、移好后跟着走、提示里带「撤销」（撤销历史里的这一步）', () => {
  type Fn = ReturnType<typeof vi.fn>
  const files = (): Record<string, Fn> => api.files as unknown as Record<string, Fn>
  const conflict = (from: string) => ({ from, type: 'file', existing: `a1/docs/${from.slice(3)}`, existingType: 'file', canReplace: true })
  const moved = { conflicts: [], moved: [{ from: 'a1/a.md', to: 'a1/docs/a 2.md', type: 'file' }, { from: 'a1/b.md', to: 'a1/docs/b.md', type: 'file' }], replaced: ['a1/docs/b.md'], skipped: [], failed: null, notMoved: [], undoId: 'u1' }

  async function mountMove() {
    Object.assign(api.files, { move: vi.fn() })
    // beforeMove 返回的：移好了（或没移成）之后马上调用，放开等着的保存
    const release = vi.fn()
    const opts = { beforeMove: vi.fn(async () => release), onMoved: vi.fn(), arrive: vi.fn(async () => {}), offerUndo: vi.fn() }
    const { useTreeMove } = await load('hooks/useTreeMove')
    const h = rt.mount(() => useTreeMove('c1', 'a1', opts))
    return { h, opts, release }
  }

  it('重名：问第一个，勾了「对所有冲突都这样」就不再问；带上答案再移动，移好后标签等跟着走、提示能撤销', async () => {
    const { h, opts, release } = await mountMove()
    files().move.mockResolvedValueOnce({ ...moved, moved: [], replaced: [], undoId: null, conflicts: [conflict('a1/a.md'), conflict('a1/b.md')] }).mockResolvedValueOnce(moved)
    const items = [
      { path: 'a1/a.md', type: 'file' },
      { path: 'a1/b.md', type: 'file' }
    ]
    const done = h.current.move(items, 'a1/docs')
    await flush()
    expect(opts.beforeMove).toHaveBeenCalledWith(['a1/a.md', 'a1/b.md'], [])
    expect(files().move).toHaveBeenCalledWith('c1', { dir: 'a1', paths: ['a1/a.md', 'a1/b.md'], dest: 'a1/docs' })
    // 只问出了重名、什么都没移动：问的时候不再等着保存
    expect(release).toHaveBeenCalledWith([])
    expect(opts.onMoved).not.toHaveBeenCalled()
    expect(h.current.ask).toEqual({ conflict: conflict('a1/a.md'), dest: 'a1/docs', others: 1, items: 2 })
    // 还在问的时候又拖了一次：不同时移动两次
    await h.current.move([{ path: 'a1/c.md', type: 'file' }], 'a1')
    expect(feedback.warning).toHaveBeenCalledWith('上一次移动还没完成，等它完成后再拖')
    h.current.answer('keepBoth', true)
    await done
    await flush()
    expect(h.current.ask).toBeNull()
    expect(files().move).toHaveBeenLastCalledWith('c1', { dir: 'a1', paths: ['a1/a.md', 'a1/b.md'], dest: 'a1/docs', resolutions: { 'a1/a.md': 'keepBoth', 'a1/b.md': 'keepBoth' } })
    expect(files().move).toHaveBeenCalledTimes(2)
    expect(opts.beforeMove).toHaveBeenLastCalledWith(['a1/a.md', 'a1/b.md'], [])
    expect(opts.onMoved).toHaveBeenCalledWith(moved.moved, moved.replaced)
    // 标签先跟过去，再放开等着的保存（按新的路径存）
    expect(release).toHaveBeenLastCalledWith(moved.moved)
    expect(opts.onMoved.mock.invocationCallOrder[0]).toBeLessThan(release.mock.invocationCallOrder.at(-1)!)
    // 文件树读好、在新的位置选中之后才提示
    expect(opts.arrive).toHaveBeenCalledWith(moved.moved)
    expect(opts.offerUndo).toHaveBeenCalledWith('已把 2 项移到「docs」，重名的改叫「a 2.md」，替换了 1 项（原来的会移到废纸篓）', 'u1')
    expect(opts.arrive.mock.invocationCallOrder[0]).toBeLessThan(opts.offerUndo.mock.invocationCallOrder[0])
    // 不再有提示收起后把替换掉的移到废纸篓这回事（撤销历史里放着，退出应用时才移）
    expect(files().finishMove).toBeUndefined()
  })

  it('移到一半出错：说哪一项、为什么、后面的也没移动；移动了的照样能撤销', async () => {
    const { h, opts } = await mountMove()
    files().move.mockResolvedValueOnce({
      ...moved,
      moved: [moved.moved[0]],
      replaced: [],
      failed: { from: 'a1/b.md', error: '没有权限移动「b.md」' },
      notMoved: ['a1/c.md']
    })
    await h.current.move([{ path: 'a1/a.md', type: 'file' }], 'a1/docs')
    expect(opts.offerUndo).toHaveBeenCalledWith('已移到「docs」，重名的改叫「a 2.md」', 'u1')
    expect(feedback.error).toHaveBeenCalledWith(expect.objectContaining({ message: '「b.md」没能移动：没有权限移动「b.md」，后面的「c.md」也没有移动' }), '移动失败')
  })

  it('选了「替换」：目标文件夹里已有的那个也先存好、等着；移好后替换掉的交给 onMoved（关掉它的标签）；移动出错也放开等着的保存', async () => {
    const { h, opts, release } = await mountMove()
    files().move.mockResolvedValueOnce({ ...moved, moved: [], replaced: [], undoId: null, conflicts: [conflict('a1/b.md')] }).mockResolvedValueOnce({ ...moved, moved: [moved.moved[1]] })
    const done = h.current.move([{ path: 'a1/b.md', type: 'file' }, { path: 'a1/c.md', type: 'file' }], 'a1/docs')
    await flush()
    // 一共移动两项：弹窗里说「取消」只留下这一项
    expect(h.current.ask).toMatchObject({ others: 0, items: 2 })
    h.current.answer('replace', false)
    await done
    expect(opts.beforeMove).toHaveBeenLastCalledWith(['a1/b.md', 'a1/c.md'], ['a1/docs/b.md'])
    expect(opts.onMoved).toHaveBeenCalledWith([moved.moved[1]], ['a1/docs/b.md'])
    expect(release).toHaveBeenLastCalledWith([moved.moved[1]])

    // 主进程那边出错了：等着的保存照样放开（按原来的路径存）
    release.mockClear()
    files().move.mockRejectedValueOnce(new Error('坏了'))
    await h.current.move([{ path: 'a1/c.md', type: 'file' }], 'a1/docs')
    expect(release).toHaveBeenCalledWith([])
    expect(feedback.error).toHaveBeenCalledWith(expect.objectContaining({ message: '坏了' }), '移动失败')
  })

  it('要被替换掉的没能先存好：不移动', async () => {
    const { h, opts } = await mountMove()
    files().move.mockResolvedValueOnce({ ...moved, moved: [], replaced: [], undoId: null, conflicts: [conflict('a1/b.md')] })
    opts.beforeMove.mockImplementationOnce(async () => vi.fn()).mockRejectedValueOnce(new Error('要被替换掉的文件有没保存的修改，没能先存好，所以没有移动'))
    const done = h.current.move([{ path: 'a1/b.md', type: 'file' }], 'a1/docs')
    await flush()
    h.current.answer('replace', false)
    await done
    expect(files().move).toHaveBeenCalledTimes(1)
    expect(opts.onMoved).not.toHaveBeenCalled()
    expect(opts.offerUndo).not.toHaveBeenCalled()
    expect(feedback.error).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('没能先存好') }), '移动失败')
  })
})

describe('文件栏的撤销 / 重做（useFileUndo）：⌘Z / ⇧⌘Z、提示里的「撤销」都是撤销历史里最近的一步；按几下做几步；做好后跟着走、提示', () => {
  type Fn = ReturnType<typeof vi.fn>
  const files = (): Record<string, Fn> => api.files as unknown as Record<string, Fn>
  const step = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'delete', names: ['笔记.md'], moving: [], holding: [], ...over })
  const result = (over: Record<string, unknown> = {}) => ({ kind: 'delete', names: ['笔记.md'], moves: [], restored: [], removed: [], failed: [], ...over })

  async function mountUndo() {
    Object.assign(api.files, { history: vi.fn(), undo: vi.fn(), redo: vi.fn() })
    const release = vi.fn()
    const opts = { fadeOut: vi.fn(async () => {}), beforeChange: vi.fn(async () => release), onChanged: vi.fn(), arrive: vi.fn(async () => {}) }
    const { useFileUndo } = await load('hooks/useFileUndo')
    const h = rt.mount(() => useFileUndo('c1', 'a1', opts))
    return { h, opts, release }
  }

  it('撤销删除：先等保存、再交给主进程，放回来的选中、淡入，提示「已撤销：删除「笔记.md」」', async () => {
    const { h, opts, release } = await mountUndo()
    files().history.mockResolvedValue({ undo: step('s1'), redo: null })
    files().undo.mockResolvedValue(result({ restored: ['a1/笔记.md'] }))
    await h.current.undo()
    expect(files().history).toHaveBeenCalledWith('c1', 'a1')
    expect(opts.fadeOut).not.toHaveBeenCalled()
    expect(opts.beforeChange).toHaveBeenCalledWith([], [])
    expect(files().undo).toHaveBeenCalledWith('c1', 'a1', 's1')
    expect(opts.onChanged).toHaveBeenCalledWith(result({ restored: ['a1/笔记.md'] }))
    expect(release).toHaveBeenCalledWith([])
    expect(opts.onChanged.mock.invocationCallOrder[0]).toBeLessThan(release.mock.invocationCallOrder[0])
    expect(opts.arrive).toHaveBeenCalledWith([], ['a1/笔记.md'], [])
    expect(feedback.success).toHaveBeenCalledWith('已撤销：删除「笔记.md」', { key: 'ss-file-history' })
  })

  it('重做删除：要拿走的先淡出、没保存的先存好，拿走的不再选着；移动的撤销：要换位置的也先淡出，换了位置的交给标签，移过去的那几项在新的位置选中', async () => {
    const { h, opts, release } = await mountUndo()
    files().history.mockResolvedValue({ undo: null, redo: step('s1', { names: ['a.md', 'b'], holding: ['a1/a.md', 'a1/b'] }) })
    files().redo.mockResolvedValue(result({ names: ['a.md', 'b'], removed: ['a1/a.md', 'a1/b'] }))
    await h.current.redo()
    expect(opts.fadeOut).toHaveBeenCalledWith(['a1/a.md', 'a1/b'])
    expect(opts.beforeChange).toHaveBeenCalledWith([], ['a1/a.md', 'a1/b'])
    expect(files().redo).toHaveBeenCalledWith('c1', 'a1', 's1')
    expect(opts.arrive).toHaveBeenCalledWith([], [], ['a1/a.md', 'a1/b'])
    expect(feedback.success).toHaveBeenLastCalledWith('已重做：删除 2 项', { key: 'ss-file-history' })

    const moves = [{ from: 'a1/docs/x.md', to: 'a1/x.md' }]
    files().history.mockResolvedValue({ undo: step('s2', { kind: 'move', names: ['x.md'], moving: ['a1/docs/x.md'] }), redo: null })
    files().undo.mockResolvedValue(result({ kind: 'move', names: ['x.md'], moves, restored: ['a1/docs/x.md'] }))
    await h.current.undo()
    expect(opts.fadeOut).toHaveBeenLastCalledWith(['a1/docs/x.md'])
    expect(opts.beforeChange).toHaveBeenLastCalledWith(['a1/docs/x.md'], [])
    expect(release).toHaveBeenLastCalledWith(moves)
    expect(opts.arrive).toHaveBeenLastCalledWith(moves, ['a1/x.md', 'a1/docs/x.md'], [])
    expect(feedback.success).toHaveBeenLastCalledWith('已撤销：移动「x.md」', { key: 'ss-file-history' })
  })

  it('按了几下就做几步：一步做完再做下一步', async () => {
    const { h } = await mountUndo()
    let n = 0
    files().history.mockImplementation(async () => ({ undo: step(`s${++n}`), redo: null }))
    let finish!: () => void
    files().undo.mockImplementationOnce(() => new Promise((r) => (finish = () => r(result())))).mockResolvedValue(result())
    const first = h.current.undo()
    const second = h.current.undo()
    await flush()
    expect(files().undo).toHaveBeenCalledTimes(1)
    finish()
    await Promise.all([first, second])
    expect(files().undo.mock.calls.map((c) => c[2])).toEqual(['s1', 's2'])
  })

  it('删除、移动还没做完时按的 ⌘Z：等它做完再看要撤销哪一步（它出错了也接着撤销）', async () => {
    const { h } = await mountUndo()
    let fail!: (e: Error) => void
    h.current.wait(new Promise<void>((_, reject) => (fail = reject)))
    files().history.mockResolvedValue({ undo: step('s1'), redo: null })
    files().undo.mockResolvedValue(result())
    const undoing = h.current.undo()
    await flush()
    expect(files().history).not.toHaveBeenCalled()
    fail(new Error('删除失败'))
    await undoing
    expect(files().undo).toHaveBeenCalledWith('c1', 'a1', 's1')
  })

  it('没有可以撤销 / 重做的：提示一下；提示里的「撤销」要撤销的已经不是最近的一步了：不做', async () => {
    const { h, opts } = await mountUndo()
    files().history.mockResolvedValue({ undo: null, redo: null })
    await h.current.undo()
    expect(feedback.warning).toHaveBeenLastCalledWith('没有可以撤销的文件操作', { key: 'ss-file-history' })
    await h.current.redo()
    expect(feedback.warning).toHaveBeenLastCalledWith('没有可以重做的文件操作', { key: 'ss-file-history' })
    files().history.mockResolvedValue({ undo: step('newer'), redo: null })
    await h.current.undo('older')
    expect(feedback.warning).toHaveBeenLastCalledWith('这一步之后又改过文件了，请在文件栏里按 ⌘Z 一步一步撤销', { key: 'ss-file-history' })
    expect(files().undo).not.toHaveBeenCalled()
    expect(opts.beforeChange).not.toHaveBeenCalled()
  })

  it('提示里的「撤销」点了两下：第二下时那一步已经撤销了，什么都不做、不提示（不换掉「已撤销」）', async () => {
    const { h, opts } = await mountUndo()
    files().history.mockResolvedValueOnce({ undo: step('s1'), redo: null }).mockResolvedValueOnce({ undo: null, redo: step('s1') })
    files().undo.mockResolvedValue(result({ restored: ['a1/笔记.md'] }))
    await Promise.all([h.current.undo('s1'), h.current.undo('s1')])
    expect(files().undo).toHaveBeenCalledTimes(1)
    expect(opts.beforeChange).toHaveBeenCalledTimes(1)
    expect(feedback.success).toHaveBeenCalledTimes(1)
    expect(feedback.success).toHaveBeenLastCalledWith('已撤销：删除「笔记.md」', { key: 'ss-file-history' })
    expect(feedback.warning).not.toHaveBeenCalled()
    // 按键的 ⌘Z（不带 id）照常：没有可以撤销的
    files().history.mockResolvedValueOnce({ undo: null, redo: step('s1') })
    await h.current.undo()
    expect(feedback.warning).toHaveBeenLastCalledWith('没有可以撤销的文件操作', { key: 'ss-file-history' })
  })

  it('有做不成的：做成了的照样跟着走，提示说哪些没做成；主进程出错时等着的保存照样放开、文件树重新读', async () => {
    const { h, opts, release } = await mountUndo()
    files().history.mockResolvedValue({ undo: step('s1', { names: ['a.md', 'b.md'] }), redo: null })
    files().undo.mockResolvedValueOnce(result({ names: ['a.md', 'b.md'], restored: ['a1/b.md'], failed: [{ path: 'a1/a.md', error: '「a1」里已经有「a.md」了，没有覆盖它；删掉的那个「a.md」已经移到废纸篓，可以从废纸篓里拖回来' }] }))
    await h.current.undo()
    expect(opts.onChanged).toHaveBeenCalledTimes(1)
    expect(feedback.warning).toHaveBeenLastCalledWith('已撤销：删除 2 项，但有 1 项没能撤销：「a1」里已经有「a.md」了，没有覆盖它；删掉的那个「a.md」已经移到废纸篓，可以从废纸篓里拖回来', { key: 'ss-file-history' })

    files().undo.mockResolvedValueOnce(result({ failed: [{ path: 'a1/笔记.md', error: '「笔记.md」已经不在了（可能在别的程序里移动或删除了）' }] }))
    await h.current.undo()
    expect(opts.onChanged).toHaveBeenCalledTimes(1)
    expect(feedback.warning).toHaveBeenLastCalledWith('没能撤销：删除「笔记.md」。「笔记.md」已经不在了（可能在别的程序里移动或删除了）', { key: 'ss-file-history' })

    const err = new FakeApiError('这一步已经撤销过了，或者之后又有了别的操作')
    files().undo.mockRejectedValueOnce(err)
    release.mockClear()
    opts.arrive.mockClear()
    await h.current.undo()
    expect(release).toHaveBeenCalledWith([])
    expect(feedback.error).toHaveBeenCalledWith(err, '撤销失败')
    expect(opts.arrive).toHaveBeenCalledWith([], [])
  })

  it('移动、删除好了的提示带「撤销」（点了撤销那一步）；又做了没有提示的操作时收起它', async () => {
    const { h } = await mountUndo()
    h.current.offer('已移到废纸篓', 's1')
    const [text, opts] = feedback.success.mock.calls[0]
    expect(text).toBe('已移到废纸篓')
    expect(opts).toMatchObject({ key: 'ss-file-history', duration: 8, action: { label: '撤销' } })
    files().history.mockResolvedValue({ undo: step('s1'), redo: null })
    files().undo.mockResolvedValue(result({ restored: ['a1/笔记.md'] }))
    opts.action.onClick()
    await flush()
    expect(files().undo).toHaveBeenCalledWith('c1', 'a1', 's1')
    h.current.offer('已移到「docs」', null)
    expect(feedback.success).toHaveBeenLastCalledWith('已移到「docs」', { key: 'ss-file-history' })
    h.current.dismiss()
    expect(feedback.dismiss).toHaveBeenCalledWith('ss-file-history')
  })
})

describe('文件树里删除（useFileTree 的 trash / trashMany）：不问，先淡出，没保存的先存好，一次删几项算一步，提示「已移到废纸篓」带「撤销」', () => {
  type Fn = ReturnType<typeof vi.fn>
  const files = (): Record<string, Fn> => api.files as unknown as Record<string, Fn>

  async function mountTree() {
    vi.stubGlobal('document', { documentElement: {} })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '0ms' }))
    Object.assign(api.files, { remove: vi.fn() })
    const release = vi.fn()
    const opts = { beforeTrash: vi.fn(async () => release), onTrashed: vi.fn(), offerUndo: vi.fn() }
    const { useFileTree } = await load('hooks/useFileTree')
    const h = rt.mount(() => useFileTree('c1', 'a1', opts))
    await flush()
    return { h, opts, release }
  }

  it('删一个：不弹确认，交给主进程（带上作业文件夹）；标签关掉后再放开等着的保存；提示里能撤销', async () => {
    const { h, opts, release } = await mountTree()
    // 交给主进程的时候这一行已经在淡出了
    let leavingThen: unknown
    files().remove.mockImplementation(async () => {
      leavingThen = h.current.leaving
      return { removed: ['a1/笔记.md'], failed: [], undoId: 'd1' }
    })
    h.current.select({ name: '笔记.md', path: 'a1/笔记.md', type: 'file' })
    await flush()
    await h.current.trash({ name: '笔记.md', path: 'a1/笔记.md', type: 'file' })
    await flush()
    expect(leavingThen).toEqual(['a1/笔记.md'])
    expect(feedback.confirm).not.toHaveBeenCalled()
    expect(opts.beforeTrash).toHaveBeenCalledWith(['a1/笔记.md'])
    expect(files().remove).toHaveBeenCalledWith('c1', { dir: 'a1', paths: ['a1/笔记.md'] })
    expect(opts.onTrashed).toHaveBeenCalledWith('a1/笔记.md')
    expect(opts.onTrashed.mock.invocationCallOrder[0]).toBeLessThan(release.mock.invocationCallOrder[0])
    expect(opts.offerUndo).toHaveBeenCalledWith('已移到废纸篓', 'd1')
    expect(h.current.selected).toBeNull()
    expect(h.current.leaving).toEqual([])
    expect(h.current.landing).toEqual({ paths: [], seq: 1 })
  })

  it('删几项：选了文件夹又选了里面的只删文件夹；删不掉的一起说，删掉了的照样能撤销；没能先存好就不删', async () => {
    const { h, opts } = await mountTree()
    files().remove.mockResolvedValue({ removed: ['a1/data'], failed: [{ path: 'a1/x.md', error: '没有权限删除「x.md」' }], undoId: 'd2' })
    await h.current.trashMany(['a1/data', 'a1/data/in.csv', 'a1/x.md'])
    expect(files().remove).toHaveBeenCalledWith('c1', { dir: 'a1', paths: ['a1/data', 'a1/x.md'] })
    expect(opts.onTrashed).toHaveBeenCalledTimes(1)
    expect(opts.offerUndo).toHaveBeenCalledWith('已移到废纸篓', 'd2')
    expect(feedback.error).toHaveBeenCalledWith(expect.objectContaining({ message: '没有权限删除「x.md」' }), '有 1 项没能删除')

    files().remove.mockResolvedValue({ removed: ['a1/a.md', 'a1/b.md'], failed: [], undoId: 'd3' })
    await h.current.trashMany(['a1/a.md', 'a1/b.md'])
    expect(opts.offerUndo).toHaveBeenLastCalledWith('已把 2 项移到废纸篓', 'd3')

    files().remove.mockClear()
    opts.beforeTrash.mockRejectedValueOnce(new Error('没能先存好'))
    await h.current.trashMany(['a1/c.md'])
    expect(files().remove).not.toHaveBeenCalled()
    expect(feedback.error).toHaveBeenLastCalledWith(expect.objectContaining({ message: '没能先存好' }), '删除失败')
  })

  it('撤销 / 重做拿走了点过的那一项（或它所在的文件夹）：不再选着、不再多选，新建不会建到拿走了的文件夹里（又把它建出来）', async () => {
    const { h } = await mountTree()
    h.current.select({ name: '幽灵', path: 'a1/幽灵', type: 'dir' })
    h.current.selectRows('a1/幽灵', 'toggle', ['a1/幽灵', 'a1/x.md'], [])
    await flush()
    await h.current.arrive([], [], ['a1/幽灵'])
    await flush()
    expect(h.current.selected).toBeNull()
    expect(h.current.selection).toEqual({ paths: null, anchor: null })
    h.current.openCreate('file')
    await flush()
    expect(h.current.dialog).toEqual({ mode: 'file', parent: 'a1' })
    // 拿走的在别处：点过的照旧；重做替换（拿走那里原来的、移过去）：先看拿走的，再跟着换路径
    h.current.select({ name: 'a.md', path: 'a1/a.md', type: 'file' })
    await flush()
    await h.current.arrive([{ from: 'a1/a.md', to: 'a1/docs/a.md' }], ['a1/docs/a.md'], ['a1/docs/a.md'])
    await flush()
    expect(h.current.selected).toMatchObject({ path: 'a1/docs/a.md', name: 'a.md' })
    expect(h.current.selection).toEqual({ paths: ['a1/docs/a.md'], anchor: 'a1/docs/a.md' })
  })
})

describe('文件树里拖动移动时的标签（useEditorTabs 的 settle / renamePath）：移动期间的保存存到新的位置，替换掉的先存好，同一个路径只有一个标签', () => {
  const paths = (h: { current: { tabs: { path: string }[] } }): string[] => h.current.tabs.map((t) => t.path)

  async function mountTabs(files: Record<string, string>) {
    const disk = new Map(Object.entries(files))
    api.files.read.mockImplementation(async (_c: string, p: string) => {
      if (!disk.has(p)) throw new FakeApiError('文件不存在或已被删除')
      return text(disk.get(p)!)
    })
    api.files.write.mockImplementation(async (_c: string, p: string, v: string) => void disk.set(p, v))
    const { useEditorTabs } = await load('hooks/useEditorTabs')
    const h = rt.mount(() => useEditorTabs('c1'))
    for (const p of Object.keys(files)) await h.current.open(p)
    await flush()
    return { h, disk }
  }

  it('移动期间 ⌘S、全部保存：等移好了存到移过去的位置，不写回原来的位置；没移成就存在原来的位置', async () => {
    const { h, disk } = await mountTabs({ 'hw1/a.md': 'a' })
    h.current.change('hw1/a.md', 'a 改了')
    await flush()
    const release = await h.current.settle(['hw1/a.md'])
    let saved: boolean | undefined
    void h.current.save('hw1/a.md').then((ok: boolean) => (saved = ok))
    let all: { ok: boolean } | undefined
    void h.current.saveAll().then((r: { ok: boolean }) => (all = r))
    await flush()
    expect(api.files.write).not.toHaveBeenCalled()
    expect(saved).toBeUndefined()
    // 移好了：标签跟过去，再放开
    h.current.renamePath('hw1/a.md', 'hw1/docs/a.md')
    release([{ from: 'hw1/a.md', to: 'hw1/docs/a.md' }])
    await flush()
    expect(saved).toBe(true)
    expect(all?.ok).toBe(true)
    expect(api.files.write).toHaveBeenCalledWith('c1', 'hw1/docs/a.md', 'a 改了')
    expect(api.files.write.mock.calls.every(([, p]: string[]) => p === 'hw1/docs/a.md')).toBe(true)
    expect(disk.get('hw1/a.md')).toBe('a')
    expect(h.current.tabs[0]).toMatchObject({ path: 'hw1/docs/a.md', text: 'a 改了', saved: 'a 改了' })

    // 没移成（主进程出错）：照样存，存在原来的位置
    h.current.change('hw1/docs/a.md', '又改了')
    await flush()
    const again = await h.current.settle(['hw1/docs'])
    const saving = h.current.save('hw1/docs/a.md')
    again([])
    expect(await saving).toBe(true)
    expect(disk.get('hw1/docs/a.md')).toBe('又改了')
    h.unmount()
  })

  it('移动期间离开工作区：自动保存等移好了存到移过去的位置', async () => {
    const { h } = await mountTabs({ 'hw1/a.md': 'a' })
    h.current.change('hw1/a.md', 'a 改了')
    await flush()
    const release = await h.current.settle(['hw1/a.md'])
    h.unmount()
    await flush()
    expect(api.files.write).not.toHaveBeenCalled()
    expect(lastUnsaved()).toBe(true)
    release([{ from: 'hw1/a.md', to: 'hw1/docs/a.md' }])
    await flush()
    expect(api.files.write).toHaveBeenCalledWith('c1', 'hw1/docs/a.md', 'a 改了')
    expect(lastUnsaved()).toBe(false)
  })

  it('要被替换掉的文件没保存的先存好（和它一起放着，撤销时回来）；存不好就不移动', async () => {
    const { h, disk } = await mountTabs({ 'hw1/a.md': 'a', 'hw1/docs/a.md': '旧的' })
    h.current.change('hw1/docs/a.md', '旧的，编辑中')
    await flush()
    const release = await h.current.settle(['hw1/a.md'], ['hw1/docs/a.md'])
    expect(disk.get('hw1/docs/a.md')).toBe('旧的，编辑中')
    release([])
    h.current.change('hw1/docs/a.md', '旧的，又改了')
    await flush()
    api.files.write.mockRejectedValueOnce(new Error('磁盘已满'))
    await expect(h.current.settle(['hw1/a.md'], ['hw1/docs'])).rejects.toThrow('没能先存好')
    h.unmount()
  })

  it('renamePath：新的位置上本来就开着标签（打开失败的、替换掉的没关）就关掉那个，同一个路径只有一个标签', async () => {
    const { h } = await mountTabs({ 'hw1/a.md': 'new a', 'hw1/b.md': 'b' })
    // 链接打开的还不存在的文件（标签里说打开失败）
    await h.current.open('hw1/docs/a.md')
    await flush()
    expect(paths(h)).toEqual(['hw1/a.md', 'hw1/b.md', 'hw1/docs/a.md'])
    h.current.renamePath('hw1/a.md', 'hw1/docs/a.md')
    await flush()
    expect(paths(h)).toEqual(['hw1/docs/a.md', 'hw1/b.md'])
    expect(h.current.tabs[0]).toMatchObject({ text: 'new a' })
    expect(h.current.tabs[0].error).toBeUndefined()
    // 文件夹改名时里面的也一样
    await h.current.open('hw1/sub/x.md')
    await h.current.open('hw1/notes/x.md')
    await flush()
    h.current.renamePath('hw1/sub', 'hw1/notes')
    await flush()
    expect(paths(h).filter((p) => p === 'hw1/notes/x.md')).toHaveLength(1)
    h.unmount()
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
    // 建好、改好后的淡入按 --ss-motion 算多久（见 useOpenMotion 的 motionMs）
    vi.stubGlobal('document', { documentElement: {} })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '0ms' }))
    const files = api.files as typeof api.files & Record<'create', ReturnType<typeof vi.fn>>
    files.create = vi.fn(async () => {})
    const onCreated = vi.fn()
    const h = await mountTree({ onCreated })
    h.current.openCreate('file', 'a1/sub')
    await flush()
    expect(h.current.dialog).toEqual({ mode: 'file', parent: 'a1/sub' })
    await h.current.submitDialog('x.md')
    await flush()
    expect(files.create).toHaveBeenCalledWith('c1', 'a1/sub/x.md', 'file', 'a1')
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

  it('重命名、新建好了：在文件栏里选中、淡入（弹窗关了焦点放到它上面，接着能 ⌘Z）；改了名的点过的那一项、展开着的跟着换路径', async () => {
    // 建好、改好后的淡入按 --ss-motion 算多久，淡入完了才清掉（见 useOpenMotion 的 motionMs）
    vi.stubGlobal('document', { documentElement: {} })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '200ms' }))
    const files = api.files as typeof api.files & Record<'create' | 'rename', ReturnType<typeof vi.fn>>
    files.create = vi.fn(async () => {})
    files.rename = vi.fn(async () => {})
    const onRenamed = vi.fn()
    const h = await mountTree({ onRenamed })
    h.current.openCreate('dir', 'a1/sub')
    await flush()
    await h.current.submitDialog('图')
    await flush()
    expect(h.current.landing).toEqual({ paths: ['a1/sub/图'], seq: 1 })
    expect(h.current.selection).toEqual({ paths: ['a1/sub/图'], anchor: 'a1/sub/图' })
    expect(h.current.expanded).toEqual(['a1/sub'])

    const data = { name: 'data', path: 'a1/data', type: 'dir' as const }
    h.current.select(data)
    h.current.setExpanded(['a1/sub', 'a1/data'])
    h.current.openRename(data)
    await flush()
    await h.current.submitDialog('资料')
    await flush()
    expect(files.rename).toHaveBeenCalledWith('c1', 'a1/data', 'a1/资料', 'a1')
    expect(onRenamed).toHaveBeenCalledWith('a1/data', 'a1/资料')
    expect(h.current.selected).toMatchObject({ path: 'a1/资料', name: '资料' })
    expect(h.current.expanded).toEqual(['a1/sub', 'a1/资料'])
    expect(h.current.landing).toEqual({ paths: ['a1/资料'], seq: 2 })
    expect(h.current.dialog).toBe(null)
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

  it('提交面板：自动生成的提交说明不数 .gitignore（它单独提交）；只勾了它时说明是更新忽略规则', async () => {
    const { useSubmitPanel } = await load('hooks/useSubmitPanel')
    api.git.changes.mockResolvedValue([
      { path: 'hw1/a.md', status: 'modified', inAssignment: true },
      { path: '.gitignore', status: 'modified', inAssignment: false, ignoreRules: true }
    ])
    const h = rt.mount(() => useSubmitPanel('c1', 'hw1'))
    await flush()
    expect(h.current.message).toBe('提交 hw1：修改 1 个文件')
    h.current.toggle('hw1/a.md', false)
    await flush()
    expect(h.current.message).toBe('更新忽略规则（.gitignore）')
    api.git.submit.mockResolvedValue({ committed: true, pushed: true, commit: 'abc1234' })
    await h.current.submit()
    expect(api.git.submit).toHaveBeenLastCalledWith('c1', { paths: ['.gitignore'], message: '更新忽略规则（.gitignore）' })
  })
})

describe('实际用时（useActiveTime）：打开着作业、窗口在前台的时间；每分钟、到后台、熄屏、离开作业时报给主进程', () => {
  const KEY = 'c1/assignment-01'
  const S = 1000
  let focused: boolean
  let doc: EventTarget & { visibilityState: string; hasFocus(): boolean }
  let win: EventTarget
  let addTime: ReturnType<typeof vi.fn>
  let setSpent: ReturnType<typeof vi.fn>
  const fire = (target: EventTarget, type: string): void => void target.dispatchEvent(new Event(type))
  /** 假时钟往前走（setInterval 跟着走），再等报给主进程的 Promise */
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
    doc = Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => focused })
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', doc)
    let total = 0
    addTime = vi.fn(async (_key: string, ms: number) => (total += ms))
    setSpent = vi.fn()
    Object.assign(api, { assignments: { addTime } })
    vi.doMock(R + 'store/assignments', () => ({ useAssignments: { getState: () => ({ setSpent }) } }))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.doUnmock(R + 'store/assignments')
  })

  it('没有任何操作也一直算（在纸上推导），每分钟报一次；窗口到后台马上报，后台的不算；离开作业时报最后一段', async () => {
    const { useActiveTime } = await load('hooks/useActiveTime')
    const h = rt.mount(() => useActiveTime(KEY, true))
    await pass(10 * 60 * S)
    expect(reported()).toEqual(Array(10).fill(60 * S))
    expect(setSpent).toHaveBeenLastCalledWith(KEY, 600 * S)

    await pass(25 * S)
    focused = false
    fire(win, 'blur')
    await flush()
    expect(reported().slice(10)).toEqual([25 * S])
    await pass(5 * 60 * S)
    expect(reported()).toHaveLength(11)

    focused = true
    fire(win, 'focus')
    await pass(15 * S)
    h.unmount()
    await flush()
    expect(reported().slice(11)).toEqual([15 * S])
    expect(setSpent).toHaveBeenLastCalledWith(KEY, 640 * S)
    await pass(2 * 60 * S)
    expect(reported()).toHaveLength(12)
  })

  it('熄屏、锁屏（主进程通知）：马上停，窗口还说自己在前台也不算；亮了接着算', async () => {
    const { useActiveTime } = await load('hooks/useActiveTime')
    const h = rt.mount(() => useActiveTime(KEY, true))
    await pass(35 * S)
    emit({ type: 'screen', on: false })
    await flush()
    expect(reported()).toEqual([35 * S])
    await pass(30 * 60 * S)
    fire(win, 'focus')
    await pass(60 * S)
    expect(reported()).toHaveLength(1)
    emit({ type: 'screen', on: true })
    await pass(20 * S)
    h.unmount()
    await flush()
    expect(reported()).toEqual([35 * S, 20 * S])
    emit({ type: 'screen', on: false })
    await flush()
    expect(reported()).toHaveLength(2)
  })

  it('报给主进程失败：放回去，下次一起报；enabled = false 时不记', async () => {
    const { useActiveTime } = await load('hooks/useActiveTime')
    addTime.mockRejectedValueOnce(new Error('磁盘已满'))
    const h = rt.mount(() => useActiveTime(KEY, true))
    await pass(60 * S)
    await pass(60 * S)
    expect(reported()).toEqual([60 * S, 120 * S])
    h.unmount()
    await flush()
    expect(reported()).toHaveLength(2)

    const off = rt.mount(() => useActiveTime(KEY, false))
    await pass(2 * 60 * S)
    off.unmount()
    expect(reported()).toHaveLength(2)
  })

  it('点进 PDF 预览（iframe）：窗口收到 blur 但还在前台，照样算；焦点在里面时切到别的程序（收不到 blur）：最多少算一次检查的间隔', async () => {
    const { useActiveTime } = await load('hooks/useActiveTime')
    const h = rt.mount(() => useActiveTime(KEY, true))
    await pass(5 * S)
    fire(win, 'blur')
    await pass(55 * S)
    expect(reported()).toEqual([60 * S])
    await pass(25 * S)
    focused = false
    await pass(5 * 60 * S)
    // 第 80 秒看的时候还在，第 90 秒看的时候已经不在了
    expect(reported()).toEqual([60 * S, 20 * S])
    h.unmount()
    await flush()
    expect(reported()).toHaveLength(2)
  })
})

describe('备忘录：store（useMemos）和备忘录页（useMemoChecklist）', () => {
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

  it('store：读列表（后发的读取为准）；就地替换 / 新加一条后按备忘录的顺序排（新建的在最后，设了提醒也不挪）；删掉一条', async () => {
    const { useMemos } = await load('store/memos')
    let first!: (v: unknown) => void
    api.memos.list.mockReturnValueOnce(new Promise((r) => (first = r))).mockResolvedValueOnce([memo('b')])
    const slow = useMemos.getState().load()
    await useMemos.getState().load()
    first([memo('a')])
    await slow
    expect(useMemos.getState()).toMatchObject({ loaded: true, error: null, items: [{ id: 'b' }] })
    useMemos.getState().upsert(memo('a', { createdAt: '2026-10-23T01:00:00.000Z' }))
    useMemos.getState().upsert(memo('c', { remindAt: '2026-10-25T01:00:00.000Z' }))
    expect(ids(useMemos.getState().items)).toEqual(['a', 'b', 'c'])
    useMemos.getState().upsert(memo('a', { done: true }))
    expect(ids(useMemos.getState().items)).toEqual(['b', 'c', 'a'])
    useMemos.getState().drop('b')
    expect(ids(useMemos.getState().items)).toEqual(['c', 'a'])
    api.memos.list.mockRejectedValueOnce(new Error('读不出来'))
    await useMemos.getState().load()
    expect(useMemos.getState()).toMatchObject({ error: '读不出来', items: [{ id: 'c' }, { id: 'a' }] })
  })

  it('store：「完成的自动排到最下面」跟着列表一起读；改了先在界面上改，读的时候改了以改的为准，存不进去改回来', async () => {
    const { useMemos } = await load('store/memos')
    expect(useMemos.getState().autoSort).toBeNull()
    api.memos.prefs.mockResolvedValueOnce({ autoSort: true })
    await useMemos.getState().load()
    expect(useMemos.getState().autoSort).toBe(true)
    // 改之前发出的读取，改了之后才回来：不盖掉改了的
    let listed!: (v: unknown) => void
    api.memos.list.mockReturnValueOnce(new Promise((r) => (listed = r)))
    api.memos.prefs.mockResolvedValueOnce({ autoSort: true })
    const reading = useMemos.getState().load()
    const saving = useMemos.getState().setAutoSort(false)
    expect(useMemos.getState().autoSort).toBe(false)
    await saving
    expect(api.memos.setAutoSort).toHaveBeenCalledWith(false)
    listed([])
    await reading
    expect(useMemos.getState().autoSort).toBe(false)
    // 存不进去：改回来，告诉调用的
    api.memos.setAutoSort.mockRejectedValueOnce(new FakeApiError('没能保存'))
    await expect(useMemos.getState().setAutoSort(true)).rejects.toThrow('没能保存')
    expect(useMemos.getState().autoSort).toBe(false)
  })

  describe('useMemoChecklist', () => {
    type M = ReturnType<typeof memo> & { remindedFor?: string; doneAt?: string; images?: string[] }
    let state: {
      items: M[]
      loaded: boolean
      error: string | null
      autoSort: boolean | null
      load: ReturnType<typeof vi.fn>
      upsert: ReturnType<typeof vi.fn>
      drop: ReturnType<typeof vi.fn>
      setAutoSort: ReturnType<typeof vi.fn>
    }
    let assignments: { key: string; courseId: string; dir: string }[]
    let location: { search: string; key: string }
    let navigate: ReturnType<typeof vi.fn>
    let NEW_LINE: string
    /** 焦点在哪（失去焦点时还在原来那一行 = 切到了别的程序） */
    let doc: { activeElement: unknown }

    beforeEach(() => {
      // 和 store 一样：就地替换或者加上，按备忘录的顺序排
      state = {
        items: [],
        loaded: true,
        error: null,
        autoSort: null,
        load: vi.fn(),
        // 和 store 一样：先在界面上改，再存
        setAutoSort: vi.fn(async (on: boolean) => {
          state.autoSort = on
          await (api.memos.setAutoSort as unknown as (on: boolean) => Promise<unknown>)(on)
        }),
        upsert: vi.fn((m: M) => {
          state.items = sortMemos(state.items.some((x) => x.id === m.id) ? state.items.map((x) => (x.id === m.id ? m : x)) : [...state.items, m]) as M[]
        }),
        drop: vi.fn((id: string) => {
          state.items = state.items.filter((x) => x.id !== id)
        })
      }
      assignments = []
      location = { search: '', key: 'k0' }
      navigate = vi.fn()
      // 一行高 22：scrollHeight 不到 1.5 行就是只有一行
      vi.stubGlobal('getComputedStyle', () => ({ lineHeight: '22px' }))
      doc = { activeElement: null }
      vi.stubGlobal('document', doc)
      vi.doMock('react-router-dom', () => ({ useNavigate: () => navigate, useLocation: () => location }))
      vi.doMock(R + 'store/memos', () => ({
        useMemos: Object.assign((sel?: (s: unknown) => unknown) => (sel ? sel(state) : state), { getState: () => state })
      }))
      vi.doMock(R + 'store/assignments', () => ({ useAssignments: (sel: (s: unknown) => unknown) => sel({ items: assignments }) }))
    })

    const checklist = async (opts?: { beforeReorder?: () => void }) => {
      const mod = await load('hooks/useMemoChecklist')
      NEW_LINE = mod.NEW_LINE
      return rt.mount(() => mod.useMemoChecklist(opts))
    }
    /** 假的输入框：光标在最后 */
    const input = (value = '', scrollHeight = 22) => ({
      value,
      selectionStart: value.length,
      selectionEnd: value.length,
      scrollHeight,
      focus: vi.fn(),
      blur: vi.fn(),
      setSelectionRange: vi.fn()
    })
    const press = (key: string, target: unknown, extra: Record<string, unknown> = {}) => ({
      key,
      keyCode: 0,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      nativeEvent: { isComposing: false },
      currentTarget: target,
      preventDefault: vi.fn(),
      ...extra
    })
    const byId = (id: string): M => state.items.find((m) => m.id === id)!

    it('没完成 / 已完成分两组；点了备忘提醒（?memo=）：读完列表后定位到那条，在已完成里的先展开；再点一次重新定位，不认识的不管', async () => {
      state.items = [memo('a'), memo('b', { done: true })]
      state.loaded = false
      location = { search: '?memo=b', key: 'k1' }
      const h = await checklist()
      await flush()
      expect(ids(h.current.rows)).toEqual(['a'])
      expect(ids(h.current.done)).toEqual(['b'])
      expect(h.current.openCount).toBe(1)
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

    it('新建：最下面一行打字、回车记下一条，输入框马上清空；很快地连着回车也按打字的先后存；空的不记；输入法选字时的回车不算；没存成功把字放回去', async () => {
      state.loaded = false
      const h = await checklist()
      const line = input()
      h.current.bindInput(NEW_LINE)(line)
      // 读完列表：光标就在新建的那一行，打开页面就能直接打字
      state.loaded = true
      h.rerender()
      expect(line.focus).toHaveBeenCalledWith({ preventScroll: true })
      h.current.editNew('  问助教\n实验数据 ')
      await flush()
      expect(h.current.newDraft).toBe('  问助教 实验数据 ')

      // 输入法正在选字：回车是确认候选词，不记
      for (const extra of [{ nativeEvent: { isComposing: true } }, { keyCode: 229 }]) {
        const e = press('Enter', line, extra)
        h.current.keyDown(NEW_LINE, e)
        expect(e.preventDefault).not.toHaveBeenCalled()
      }
      expect(api.memos.create).not.toHaveBeenCalled()

      let release!: () => void
      let n = 0
      api.memos.create.mockImplementation(async (draft: { title: string }) => {
        const i = ++n
        if (i === 1) await new Promise<void>((r) => (release = r))
        return memo(`n${i}`, { title: draft.title, createdAt: `2026-10-24T02:00:0${i}.000Z` })
      })
      const enter = press('Enter', line)
      h.current.keyDown(NEW_LINE, enter)
      expect(enter.preventDefault).toHaveBeenCalled()
      await flush()
      expect(h.current.newDraft).toBe('')
      h.current.editNew('交物理作业')
      h.current.keyDown(NEW_LINE, press('Enter', line))
      h.current.editNew('买草稿纸')
      h.current.keyDown(NEW_LINE, press('Enter', line))
      // 空的不记
      h.current.editNew('   ')
      h.current.keyDown(NEW_LINE, press('Enter', line))
      await flush()
      // 第一条还没存好：后面的排着队
      expect(api.memos.create).toHaveBeenCalledTimes(1)
      release()
      await flush()
      expect(api.memos.create.mock.calls.map((c) => c[0])).toEqual([
        { title: '问助教 实验数据', content: '', remindAt: null },
        { title: '交物理作业', content: '', remindAt: null },
        { title: '买草稿纸', content: '', remindAt: null }
      ])
      h.rerender()
      expect(h.current.rows.map((m: M) => m.title)).toEqual(['问助教 实验数据', '交物理作业', '买草稿纸'])

      api.memos.create.mockReset()
      api.memos.create.mockRejectedValueOnce(new FakeApiError('备忘没能保存到这台电脑上'))
      h.current.editNew('存不进去的')
      await h.current.commitNew()
      await flush()
      expect(h.current.newDraft).toBe('存不进去的')
      expect(feedback.error).toHaveBeenCalledWith(expect.any(FakeApiError), '没能记下这条备忘')

      // 连着回车的几条，第一条没存成功：后面排着的不再存，按打字的先后放回去，接在之间又写的字前面
      h.current.editNew('')
      let fail!: () => void
      api.memos.create.mockReset()
      api.memos.create.mockImplementationOnce(() => new Promise((_, reject) => (fail = () => reject(new FakeApiError('备忘没能保存到这台电脑上')))))
      h.current.editNew('问助教')
      h.current.keyDown(NEW_LINE, press('Enter', line))
      h.current.editNew('交作业')
      h.current.keyDown(NEW_LINE, press('Enter', line))
      await flush()
      h.current.editNew('买纸')
      fail()
      await flush()
      expect(h.current.newDraft).toBe('问助教 交作业 买纸')
      expect(api.memos.create).toHaveBeenCalledTimes(1)
      expect(feedback.error).toHaveBeenCalledTimes(2)
    })

    it('就地改标题：停笔 600 毫秒存一次（最后写的字），离开这一行马上存；存好之前列表重新读了也不会盖掉正在写的', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const tick = (ms = 0): Promise<void> => vi.advanceTimersByTimeAsync(ms).then(() => {})
        state.items = [memo('a')]
        api.memos.update.mockImplementation(async (id: string, patch: object) => ({ ...byId(id), ...patch }))
        const h = await checklist()
        h.current.editTitle('a', '问')
        h.current.editTitle('a', '问助教\n')
        await tick()
        expect(h.current.titleOf(byId('a'))).toBe('问助教 ')
        // memos-changed 重新读了列表：显示的还是正在写的
        state.items = [memo('a')]
        h.rerender()
        expect(h.current.titleOf(byId('a'))).toBe('问助教 ')
        await tick(599)
        expect(api.memos.update).not.toHaveBeenCalled()
        await tick(1)
        expect(api.memos.update).toHaveBeenCalledTimes(1)
        expect(api.memos.update).toHaveBeenCalledWith('a', { title: '问助教 ' })

        // 接着写，离开这一行：马上存，不等计时器
        h.current.editTitle('a', '问助教实验数据')
        await h.current.commitTitle('a')
        expect(api.memos.update).toHaveBeenCalledTimes(2)
        expect(api.memos.update).toHaveBeenLastCalledWith('a', { title: '问助教实验数据' })
        await tick(1000)
        expect(api.memos.update).toHaveBeenCalledTimes(2)
        // 存好了：草稿去掉，显示存好的
        expect(byId('a').title).toBe('问助教实验数据')
        expect(h.current.titleOf(byId('a'))).toBe('问助教实验数据')
        // 没改的不存
        h.current.editTitle('a', '问助教实验数据')
        await h.current.commitTitle('a')
        expect(api.memos.update).toHaveBeenCalledTimes(2)
      } finally {
        vi.useRealTimers()
      }
    })

    it('标题改成空的离开这一行：没有备注、提醒、图片的删掉（可以撤销），有的恢复原来的标题；空的一行按删除：删掉、光标到上一行；撤销是把原来那条放回原处', async () => {
      state.items = [
        memo('a', { createdAt: '2026-10-24T00:00:00.000Z' }),
        memo('b', { content: '备注', remindAt: '2026-10-26T01:00:00.000Z' }),
        memo('c', { createdAt: '2026-10-24T02:00:00.000Z' }),
        memo('d', { createdAt: '2026-10-24T03:00:00.000Z', remindAt: '2026-10-23T01:00:00.000Z', remindedFor: '2026-10-23T01:00:00.000Z' }),
        memo('e', { createdAt: '2026-10-24T04:00:00.000Z', images: ['0123456789abcdef.png'] })
      ]
      // 主进程把删掉的那条原样放回去（同一个 id），带上删的时候正在写的标题和备注
      const originals = new Map(state.items.map((m) => [m.id, m]))
      api.memos.restore.mockImplementation(async (id: string, patch: { title: string; content: string }) => ({ ...originals.get(id)!, ...patch }))
      const h = await checklist()
      expect(ids(h.current.rows)).toEqual(['a', 'b', 'c', 'd', 'e'])
      // 有备注和提醒、有图片：恢复原来的标题，不存、不删
      for (const id of ['b', 'e']) {
        h.current.editTitle(id, '  ')
        await h.current.commitTitle(id)
        await flush()
        expect(h.current.titleOf(byId(id))).toBe(`标题 ${id}`)
      }
      expect(api.memos.update).not.toHaveBeenCalled()
      expect(api.memos.delete).not.toHaveBeenCalled()

      // 什么都没有：删掉，不用确认，提示里可以撤销
      h.current.editTitle('c', '')
      await h.current.commitTitle('c')
      await flush()
      expect(feedback.confirm).not.toHaveBeenCalled()
      expect(api.memos.delete).toHaveBeenCalledWith('c')
      expect(ids(h.current.rows)).toEqual(['a', 'b', 'd', 'e'])
      const toast = feedback.success.mock.lastCall!
      expect(toast[0]).toBe('已删除备忘')
      expect(toast[1].action.label).toBe('撤销')
      toast[1].action.onClick()
      await flush()
      expect(api.memos.restore).toHaveBeenLastCalledWith('c', { title: '标题 c', content: '' })
      expect(api.memos.create).not.toHaveBeenCalled()
      h.rerender()
      // 回到原来的位置
      expect(ids(h.current.rows)).toEqual(['a', 'b', 'c', 'd', 'e'])

      // 空的一行按删除：删掉（可以撤销），光标到上一行的最后；不是空的照常删字
      const lines = { a: input('标题 a'), b: input(''), c: input(''), d: input('标题 d') }
      for (const [id, el] of Object.entries(lines)) h.current.bindInput(id)(el)
      const keep = press('Backspace', lines.d)
      h.current.keyDown('d', keep)
      expect(keep.preventDefault).not.toHaveBeenCalled()
      h.current.editTitle('c', '')
      await flush()
      state.drop.mockClear()
      // 输入法正在选字（删的是拼音）、按住删除键不放（删到空了还在自动重复）：不删这一行，光标也不动
      for (const extra of [{ nativeEvent: { isComposing: true } }, { keyCode: 229 }, { repeat: true }]) {
        const held = press('Backspace', lines.c, extra)
        h.current.keyDown('c', held)
        expect(held.preventDefault).not.toHaveBeenCalled()
      }
      expect(state.drop).not.toHaveBeenCalled()
      expect(lines.b.focus).not.toHaveBeenCalled()
      const erase = press('Backspace', lines.c)
      h.current.keyDown('c', erase)
      expect(erase.preventDefault).toHaveBeenCalled()
      expect(state.drop).toHaveBeenCalledWith('c')
      expect(lines.b.focus).toHaveBeenCalledTimes(1)
      expect(lines.b.setSelectionRange).toHaveBeenCalledWith(0, 0)
      // 光标移走时这一行失去焦点：不再按「改成空的」处理一遍
      await h.current.commitTitle('c')
      await flush()
      expect(api.memos.delete).toHaveBeenCalledTimes(2)

      // 有备注和提醒的：空着按删除也不删，只到上一行，离开时恢复原来的标题（要删在 ⓘ 里删）
      h.current.editTitle('b', '')
      await flush()
      const kept = press('Backspace', lines.b)
      h.current.keyDown('b', kept)
      expect(kept.preventDefault).toHaveBeenCalled()
      expect(lines.a.focus).toHaveBeenCalledTimes(1)
      await h.current.commitTitle('b')
      await flush()
      expect(api.memos.delete).toHaveBeenCalledTimes(2)
      expect(h.current.titleOf(byId('b'))).toBe('标题 b')
      // ⓘ 里删除：光标同样到上一行；撤销后备注、提醒时间都在
      await h.current.remove(byId('b'))
      expect(lines.a.focus).toHaveBeenCalledTimes(2)
      feedback.success.mock.lastCall![1].action.onClick()
      await flush()
      expect(api.memos.restore).toHaveBeenLastCalledWith('b', { title: '标题 b', content: '备注' })
      expect(byId('b')).toMatchObject({ content: '备注', remindAt: '2026-10-26T01:00:00.000Z' })

      // 正在改的标题、备注：撤销时带上（标题空着的用原来的）
      h.current.editTitle('d', '标题 d 改了一半')
      h.current.editNotes('d', '还没存的备注')
      await h.current.remove(byId('d'))
      feedback.success.mock.lastCall![1].action.onClick()
      await flush()
      expect(api.memos.restore).toHaveBeenLastCalledWith('d', { title: '标题 d 改了一半', content: '还没存的备注' })
      // 提醒过了的还是提醒过了（主进程不会再提醒一次）
      expect(byId('d').remindedFor).toBe('2026-10-23T01:00:00.000Z')

      // 删掉太久了：说找不回来
      await h.current.remove(byId('e'))
      api.memos.restore.mockRejectedValueOnce(new FakeApiError('删掉太久了，这条备忘找不回来了'))
      feedback.success.mock.lastCall![1].action.onClick()
      await flush()
      expect(feedback.error).toHaveBeenCalledWith(expect.any(FakeApiError), '没能撤销删除')
      expect(ids(state.items)).not.toContain('e')

      // 没删成：放回来
      api.memos.delete.mockRejectedValueOnce(new FakeApiError('备忘没能保存到这台电脑上'))
      await h.current.remove(byId('a'))
      expect(ids(state.items)).toContain('a')
      expect(feedback.error).toHaveBeenCalledWith(expect.any(FakeApiError), '删除备忘失败')
    })

    it('回车到下一行（最后一条到新建的那一行），上下键在行之间移动；标题折成几行时光标在最前 / 最后才换行', async () => {
      state.items = [memo('a', { createdAt: '2026-10-24T00:00:00.000Z' }), memo('b')]
      const h = await checklist()
      const a = input('标题 a')
      const b = input('标题 b')
      const line = input('')
      h.current.bindInput('a')(a)
      h.current.bindInput('b')(b)
      h.current.bindInput(NEW_LINE)(line)

      h.current.keyDown('a', press('Enter', a))
      expect(b.focus).toHaveBeenCalledTimes(1)
      h.current.keyDown('b', press('Enter', b))
      expect(line.focus).toHaveBeenCalledTimes(1)
      h.current.keyDown(NEW_LINE, press('ArrowUp', line))
      expect(b.focus).toHaveBeenCalledTimes(2)
      // 新建的那一行空着按删除：到上一行，什么都不删
      h.current.keyDown(NEW_LINE, press('Backspace', line))
      expect(b.focus).toHaveBeenCalledTimes(3)
      expect(api.memos.delete).not.toHaveBeenCalled()
      h.current.keyDown('b', press('ArrowUp', b))
      expect(a.focus).toHaveBeenCalledTimes(1)
      h.current.keyDown('a', press('ArrowDown', a))
      expect(b.focus).toHaveBeenCalledTimes(4)
      // 第一行再往上：没有了，照常
      const top = press('ArrowUp', a)
      h.current.keyDown('a', top)
      expect(top.preventDefault).not.toHaveBeenCalled()
      // 按着 Shift（选字）不换行
      const shift = press('ArrowUp', b, { shiftKey: true })
      h.current.keyDown('b', shift)
      expect(shift.preventDefault).not.toHaveBeenCalled()

      // 折成两行：光标在中间时上下键在这一条里移动，在最前面才到上一行
      const tall = { ...input('很长的标题', 44), selectionStart: 2, selectionEnd: 2 }
      const mid = press('ArrowUp', tall)
      h.current.keyDown('b', mid)
      expect(mid.preventDefault).not.toHaveBeenCalled()
      h.current.keyDown('b', press('ArrowUp', { ...tall, selectionStart: 0, selectionEnd: 0 }))
      expect(a.focus).toHaveBeenCalledTimes(2)
    })

    it('打勾：先在界面上改、不弹提示，没保存成功改回来；勾掉的留在原地，离开页面再回来才收进「已完成」', async () => {
      state.items = [memo('a', { createdAt: '2026-10-24T00:00:00.000Z' }), memo('b')]
      const h = await checklist()
      let saved!: (m: M) => void
      api.memos.update.mockReturnValueOnce(new Promise((r) => (saved = r)))
      const p = h.current.toggleDone(byId('a'))
      expect(byId('a').done).toBe(true)
      await flush()
      expect(api.memos.update).toHaveBeenCalledWith('a', { done: true })
      expect(ids(h.current.rows)).toEqual(['a', 'b'])
      expect(h.current.rows[0].done).toBe(true)
      expect(h.current.done).toEqual([])
      expect(h.current.openCount).toBe(1)
      saved(memo('a', { createdAt: '2026-10-24T00:00:00.000Z', done: true, updatedAt: '2026-10-24T05:00:00.000Z' }))
      await p
      expect(feedback.success).not.toHaveBeenCalled()

      api.memos.update.mockRejectedValueOnce(new FakeApiError('备忘没能保存到这台电脑上'))
      await h.current.toggleDone(byId('b'))
      expect(byId('b').done).toBe(false)
      expect(feedback.error).toHaveBeenCalledWith(expect.any(FakeApiError), '操作失败')

      // 离开页面再回来
      h.unmount()
      rt = createHookRuntime()
      vi.resetModules()
      const again = await checklist()
      expect(ids(again.current.rows)).toEqual(['b'])
      expect(ids(again.current.done)).toEqual(['a'])
      // 在「已完成」里取消：回到列表里原来的位置
      api.memos.update.mockImplementation(async (id: string, patch: object) => ({ ...byId(id), ...patch }))
      await again.current.toggleDone(byId('a'))
      again.rerender()
      expect(ids(again.current.rows)).toEqual(['a', 'b'])
    })

    it('新建时间一样的（一起搬过来的作业备忘）：勾掉的那条也留在原地，取消了还在原地', async () => {
      state.items = [memo('a'), memo('b'), memo('c'), memo('later', { createdAt: '2026-10-24T02:00:00.000Z' })]
      api.memos.update.mockImplementation(async (id: string, patch: object) => ({ ...byId(id), ...patch }))
      const h = await checklist()
      expect(ids(h.current.rows)).toEqual(['a', 'b', 'c', 'later'])
      await h.current.toggleDone(byId('a'))
      h.rerender()
      // store 里完成了的排在后面
      expect(ids(state.items)).toEqual(['b', 'c', 'later', 'a'])
      expect(ids(h.current.rows)).toEqual(['a', 'b', 'c', 'later'])
      await h.current.toggleDone(byId('a'))
      h.rerender()
      expect(ids(h.current.rows)).toEqual(['a', 'b', 'c', 'later'])
    })

    it('ⓘ 弹层：备注停笔一会儿或关上弹层时存，提醒时间选好就存', async () => {
      state.items = [memo('a'), memo('b')]
      api.memos.update.mockImplementation(async (id: string, patch: object) => ({ ...byId(id), ...patch }))
      const h = await checklist()
      h.current.openDetails('a')
      await flush()
      expect(h.current.detailsId).toBe('a')
      h.current.editNotes('a', '第 3 题的数据\n周五之前')
      await flush()
      expect(h.current.notesOf(byId('a'))).toBe('第 3 题的数据\n周五之前')
      expect(api.memos.update).not.toHaveBeenCalled()
      // 直接点了另一条的 ⓘ：先收到关上这一条、再收到打开那一条，备注只存一次
      h.current.openDetails(null)
      h.current.openDetails('b')
      await flush()
      expect(h.current.detailsId).toBe('b')
      expect(api.memos.update).toHaveBeenCalledTimes(1)
      expect(api.memos.update).toHaveBeenCalledWith('a', { content: '第 3 题的数据\n周五之前' })
      expect(byId('a').content).toBe('第 3 题的数据\n周五之前')
      h.current.openDetails(null)
      await flush()
      expect(h.current.detailsId).toBeNull()

      await h.current.setRemindAt(byId('a'), '2026-10-25T13:00:00.000Z')
      expect(api.memos.update).toHaveBeenLastCalledWith('a', { remindAt: '2026-10-25T13:00:00.000Z' })
      expect(byId('a').remindAt).toBe('2026-10-25T13:00:00.000Z')
      api.memos.update.mockRejectedValueOnce(new FakeApiError('提醒时间的格式不对'))
      await h.current.setRemindAt(byId('a'), null)
      expect(feedback.error).toHaveBeenCalledWith(expect.any(FakeApiError), '没能设置提醒时间')

      // 按 Esc 关上：光标回到这一条的标题（弹层里的输入框跟着弹层没了）
      const lines = { a: input('标题 a'), b: input('标题 b') }
      h.current.bindInput('a')(lines.a)
      h.current.bindInput('b')(lines.b)
      h.current.openDetails('b')
      h.current.closeDetails('b')
      await flush()
      expect(h.current.detailsId).toBeNull()
      expect(lines.b.focus).toHaveBeenCalledTimes(1)
      expect(lines.b.setSelectionRange).toHaveBeenCalledWith(4, 4)

      // 弹层里删除：弹层跟着关上，光标到上一行
      h.current.openDetails('b')
      await h.current.remove(byId('b'))
      await flush()
      expect(h.current.detailsId).toBeNull()
      expect(api.memos.delete).toHaveBeenCalledWith('b')
      expect(lines.a.focus).toHaveBeenCalledTimes(1)
    })

    it('切到别的程序（窗口失去焦点，焦点还留在这一行）：不算离开这一行，写了一半的不记下、改成空的不删', async () => {
      state.items = [memo('a')]
      const h = await checklist()
      const line = input('周五前问')
      const a = input('')
      h.current.bindInput(NEW_LINE)(line)
      h.current.bindInput('a')(a)
      h.current.editNew('周五前问')
      h.current.editTitle('a', '')
      await flush()
      doc.activeElement = line
      await h.current.commitNew()
      doc.activeElement = a
      await h.current.commitTitle('a')
      await flush()
      expect(api.memos.create).not.toHaveBeenCalled()
      expect(api.memos.delete).not.toHaveBeenCalled()
      expect(h.current.newDraft).toBe('周五前问')
      expect(h.current.titleOf(byId('a'))).toBe('')

      // 焦点到了页面里别的地方：照常记下、删掉
      doc.activeElement = {}
      api.memos.create.mockResolvedValueOnce(memo('n'))
      await h.current.commitNew()
      await h.current.commitTitle('a')
      await flush()
      expect(api.memos.create).toHaveBeenCalledWith({ title: '周五前问', content: '', remindAt: null })
      expect(api.memos.delete).toHaveBeenCalledWith('a')
    })

    it('还没存的：告诉主进程（关闭窗口前询问、能全部保存，存不进去说失败）；离开页面时存好，写完之前仍算没保存', async () => {
      state.items = [memo('a'), memo('b')]
      const h = await checklist()
      h.current.editTitle('a', '改了')
      await flush()
      expect(lastUnsaved()).toBe(true)
      api.memos.update.mockRejectedValueOnce(new FakeApiError('备忘没能保存到这台电脑上'))
      expect(await saveAll()).toBe(false)
      expect(feedback.error).toHaveBeenCalledWith(expect.any(FakeApiError), '备忘没能保存')
      api.memos.update.mockResolvedValueOnce(memo('a', { title: '改了' }))
      expect(await saveAll()).toBe(true)
      h.rerender()
      expect(lastUnsaved()).toBe(false)
      // 标题空着的存不了，也不算没保存（离开这一行时删掉或恢复）
      h.current.editTitle('b', ' ')
      await flush()
      expect(lastUnsaved()).toBe(false)

      h.current.editNotes('a', '还没存的备注')
      h.current.editNew('还没回车的')
      await flush()
      expect(lastUnsaved()).toBe(true)
      let written!: (m: M) => void
      api.memos.update.mockReturnValueOnce(new Promise((r) => (written = r)))
      api.memos.create.mockResolvedValueOnce(memo('n'))
      h.unmount()
      expect(lastUnsaved()).toBe(true)
      expect(api.memos.update).toHaveBeenLastCalledWith('a', { content: '还没存的备注' })
      await flush()
      expect(api.memos.create).toHaveBeenCalledWith({ title: '还没回车的', content: '', remindAt: null })
      expect(lastUnsaved()).toBe(true)
      written(memo('a', { content: '还没存的备注' }))
      await flush()
      expect(lastUnsaved()).toBe(false)
    })

    it('搬自作业备忘的：作业还在就能打开它，不在了没有', async () => {
      assignments = [{ key: 'me__2026-PHY1/assignment 04', courseId: 'me__2026-PHY1', dir: 'assignment 04' }]
      const h = await checklist()
      const a = h.current.assignmentOf(memo('a', { assignmentKey: 'me__2026-PHY1/assignment 04' }))
      expect(a).toBe(assignments[0])
      expect(h.current.assignmentOf(memo('b', { assignmentKey: 'me__2026-PHY1/gone' }))).toBeNull()
      expect(h.current.assignmentOf(memo('c'))).toBeNull()
      h.current.openAssignment(a)
      expect(navigate).toHaveBeenCalledWith('/assignment/me__2026-PHY1/assignment%2004')

      // 标题改成空的再按删除、离开这一行：都不删（删了再撤销就连不上这个作业了），恢复原来的标题
      state.items = [memo('e', { assignmentKey: 'me__2026-PHY1/assignment 04' })]
      h.rerender()
      const line = input('')
      h.current.bindInput('e')(line)
      h.current.editTitle('e', '')
      await flush()
      h.current.keyDown('e', press('Backspace', line))
      await h.current.commitTitle('e')
      await flush()
      expect(api.memos.delete).not.toHaveBeenCalled()
      expect(h.current.titleOf(byId('e'))).toBe('标题 e')
    })

    /** 假的勾（按钮） */
    const button = () => ({ focus: vi.fn() })
    const at = (h: number): string => `2026-10-24T0${h}:00:00.000Z`

    it('第一次打勾：问要不要自动排序（这一下先照不排序，留在原处）；选「自动排序」马上挪到最下面、光标跟到它的勾上；之后打勾不再问，马上挪', async () => {
      state.items = [memo('a', { createdAt: at(0) }), memo('b', { createdAt: at(1) }), memo('c', { createdAt: at(2) })]
      api.memos.update.mockImplementation(async (id: string, patch: object) => ({ ...byId(id), ...patch }))
      const beforeReorder = vi.fn()
      const h = await checklist({ beforeReorder })
      const checks = { a: button(), b: button(), c: button() }
      for (const [id, el] of Object.entries(checks)) h.current.bindCheck(id)(el)

      await h.current.toggleDone(byId('b'))
      h.rerender()
      expect(api.memos.update).toHaveBeenCalledWith('b', { done: true })
      expect(h.current.sortAskOpen).toBe(true)
      expect(ids(h.current.rows)).toEqual(['a', 'b', 'c'])
      expect(h.current.tail).toEqual([])
      expect(beforeReorder).not.toHaveBeenCalled()
      expect(checks.b.focus).not.toHaveBeenCalled()

      h.current.chooseSort(true)
      await flush()
      h.rerender()
      expect(api.memos.setAutoSort).toHaveBeenCalledWith(true)
      expect(beforeReorder).toHaveBeenCalledTimes(1)
      // 挪的是引出弹窗的那条（动画里它盖在别的行上面）
      expect(beforeReorder).toHaveBeenLastCalledWith('b')
      expect(h.current.sortAskOpen).toBe(false)
      expect(h.current.autoSort).toBe(true)
      expect(ids(h.current.rows)).toEqual(['a', 'c'])
      expect(ids(h.current.tail)).toEqual(['b'])
      expect(h.current.done).toEqual([])
      // 弹窗关的动画放完：光标回到 b 的勾上（它已经挪到下面去了）
      h.current.sortAskGone()
      await flush()
      expect(checks.b.focus).toHaveBeenCalledWith({ preventScroll: true })

      // 再勾一条：不问，马上挪下去，最近完成的在前；渲染完光标在它的勾上
      await h.current.toggleDone(byId('a'))
      h.rerender()
      await flush()
      expect(h.current.sortAskOpen).toBe(false)
      expect(ids(h.current.rows)).toEqual(['c'])
      expect(ids(h.current.tail)).toEqual(['a', 'b'])
      expect(beforeReorder).toHaveBeenCalledTimes(2)
      expect(beforeReorder).toHaveBeenLastCalledWith('a')
      expect(checks.a.focus).toHaveBeenCalledWith({ preventScroll: true })
      // 焦点在别处（别的输入框）：不抢
      doc.activeElement = {}
      await h.current.toggleDone(byId('c'))
      h.rerender()
      await flush()
      expect(checks.c.focus).not.toHaveBeenCalled()
      doc.activeElement = null
      expect(ids(h.current.tail)).toEqual(['c', 'a', 'b'])

      // 键盘：新建那一行下面是已完成的
      await h.current.toggleDone(byId('c'))
      h.rerender()
      const lines = { c: input('标题 c'), a: input('标题 a'), b: input('标题 b') }
      const line = input('')
      for (const [id, el] of Object.entries(lines)) h.current.bindInput(id)(el)
      h.current.bindInput(NEW_LINE)(line)
      h.current.keyDown('c', press('Enter', lines.c))
      expect(line.focus).toHaveBeenCalledTimes(1)
      h.current.keyDown(NEW_LINE, press('ArrowDown', line))
      expect(lines.a.focus).toHaveBeenCalledTimes(1)
      h.current.keyDown('a', press('ArrowDown', lines.a))
      expect(lines.b.focus).toHaveBeenCalledTimes(1)

      // 取消勾：回到原来的位置
      await h.current.toggleDone(byId('a'))
      h.rerender()
      expect(ids(h.current.rows)).toEqual(['a', 'c'])
      expect(ids(h.current.tail)).toEqual(['b'])
      expect(byId('a').doneAt).toBeUndefined()
    })

    it('弹窗没选就关了：这次照不排序，下次打勾再问；选「不排序」：不再问，勾了的留在原处；顶上的开关之后改：已完成的跟着挪', async () => {
      state.items = [memo('a', { createdAt: at(0) }), memo('b', { createdAt: at(1) }), memo('c', { createdAt: at(2) }), memo('z', { done: true })]
      api.memos.update.mockImplementation(async (id: string, patch: object) => ({ ...byId(id), ...patch }))
      const beforeReorder = vi.fn()
      const h = await checklist({ beforeReorder })
      expect(ids(h.current.done)).toEqual(['z'])
      await h.current.toggleDone(byId('a'))
      h.rerender()
      expect(h.current.sortAskOpen).toBe(true)
      h.current.chooseSort(null)
      await flush()
      h.rerender()
      expect(api.memos.setAutoSort).not.toHaveBeenCalled()
      expect(h.current.sortAskOpen).toBe(false)
      expect(h.current.autoSort).toBe(false)
      expect(ids(h.current.rows)).toEqual(['a', 'b', 'c'])
      h.current.sortAskGone()
      // 取消勾不问；再打勾再问
      await h.current.toggleDone(byId('a'))
      h.rerender()
      expect(h.current.sortAskOpen).toBe(false)
      await h.current.toggleDone(byId('b'))
      h.rerender()
      expect(h.current.sortAskOpen).toBe(true)
      h.current.chooseSort(false)
      await flush()
      h.rerender()
      h.current.sortAskGone()
      expect(api.memos.setAutoSort).toHaveBeenCalledWith(false)
      expect(state.autoSort).toBe(false)
      await h.current.toggleDone(byId('c'))
      h.rerender()
      expect(h.current.sortAskOpen).toBe(false)
      expect(ids(h.current.rows)).toEqual(['a', 'b', 'c'])
      expect(ids(h.current.done)).toEqual(['z'])
      // 不排序时打勾不挪（选「不排序」时记了一次位置，没有要挪的）
      expect(beforeReorder).toHaveBeenCalledTimes(1)

      // 开关改成自动排序：已完成的都挪到最下面（最近完成的在前，以前完成的 z 在最后）
      await h.current.setAutoSort(true)
      h.rerender()
      expect(beforeReorder).toHaveBeenCalledTimes(2)
      // 顶上的开关：好几条一起挪
      expect(beforeReorder).toHaveBeenLastCalledWith(undefined)
      expect(ids(h.current.rows)).toEqual(['a'])
      expect(ids(h.current.tail)).toEqual(['c', 'b', 'z'])
      expect(h.current.done).toEqual([])
      // 改回来：这次勾掉的回原处，以前完成的收进「已完成」
      await h.current.setAutoSort(false)
      h.rerender()
      expect(ids(h.current.rows)).toEqual(['a', 'b', 'c'])
      expect(ids(h.current.done)).toEqual(['z'])
      // 存不进去：说一声
      api.memos.setAutoSort.mockRejectedValueOnce(new FakeApiError('设置没能保存'))
      await h.current.setAutoSort(true)
      expect(feedback.error).toHaveBeenCalledWith(expect.any(FakeApiError), '没能保存这个设置')
    })

    it('自动排序时用键盘打勾、取消勾：挪的动画放完把挪过去的勾滚动到看得见（弹窗里选了也是）；鼠标点的不滚', async () => {
      state.items = [memo('a', { createdAt: at(0) }), memo('b', { createdAt: at(1) }), memo('c', { createdAt: at(2) })]
      api.memos.update.mockImplementation(async (id: string, patch: object) => ({ ...byId(id), ...patch }))
      const h = await checklist()
      /** 勾：所在的那一行正在放挪的动画（放完才滚动） */
      const box = () => {
        let finish!: () => void
        const anim = { finished: new Promise<void>((r) => (finish = r)) }
        const getAnimations = vi.fn(() => [anim])
        return { focus: vi.fn(), scrollIntoView: vi.fn(), closest: vi.fn(() => ({ getAnimations })), finish: () => finish() }
      }
      const checks = { a: box(), b: box(), c: box() }
      for (const [id, el] of Object.entries(checks)) h.current.bindCheck(id)(el)
      /** 焦点在勾上的时候打勾（键盘打的有 :focus-visible）；勾掉以后这一行挪了地方（原来的勾没了），焦点落到 body（这里是 null） */
      const tick = async (id: string, keyboard: boolean): Promise<void> => {
        doc.activeElement = { matches: (q: string) => q === ':focus-visible' && keyboard }
        const ticking = h.current.toggleDone(byId(id))
        doc.activeElement = null
        await ticking
        h.rerender()
      }

      // 第一次：弹窗里选「自动排序」，关的动画放完光标到挪过去的勾上，那一行挪完了滚动过去
      await tick('a', true)
      h.current.chooseSort(true)
      await flush()
      h.rerender()
      h.current.sortAskGone()
      await flush()
      expect(checks.a.focus).toHaveBeenCalledWith({ preventScroll: true })
      expect(checks.a.closest).toHaveBeenCalledWith('[data-motion-key]')
      expect(checks.a.scrollIntoView).not.toHaveBeenCalled()
      doc.activeElement = checks.a
      checks.a.finish()
      await flush()
      expect(checks.a.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })

      // 键盘打勾：挪下去，动画放完滚动过去；之间焦点到了别处就不滚了
      await tick('b', true)
      await flush()
      expect(ids(h.current.tail)).toEqual(['b', 'a'])
      expect(checks.b.focus).toHaveBeenCalledWith({ preventScroll: true })
      doc.activeElement = {}
      checks.b.finish()
      await flush()
      expect(checks.b.scrollIntoView).not.toHaveBeenCalled()

      // 鼠标点的（没有 :focus-visible）：光标照样跟过去，不滚动
      await tick('c', false)
      await flush()
      expect(checks.c.focus).toHaveBeenCalledWith({ preventScroll: true })
      expect(checks.c.closest).not.toHaveBeenCalled()
      checks.c.finish()
      await flush()
      expect(checks.c.scrollIntoView).not.toHaveBeenCalled()
      doc.activeElement = null
    })

    const clip = (files: File[], text = '') => ({
      clipboardData: { files, getData: (type: string) => (type === 'text/plain' ? text : '') },
      preventDefault: vi.fn()
    })

    it('粘贴图片：截图、网页上拷贝的图、Finder 里复制的图片加到这一条；复制文字时顺带的图、纯文字照常粘贴；在新建的那一行粘贴图片说先记下这条', async () => {
      const mod = await load('hooks/useMemoChecklist')
      expect(mod.pastedImages(null)).toBeNull()
      expect(mod.pastedImages(clip([], '周五前').clipboardData)).toBeNull()
      const shot = fakeFile('image.png', { type: 'image/png' })
      expect(mod.pastedImages(clip([shot]).clipboardData)).toEqual([shot])
      const finder = fakeFile('图.jpg', { path: '/Users/me/图.jpg' })
      expect(mod.pastedImages(clip([finder], '图.jpg').clipboardData)).toEqual([finder])
      // Excel、Word 里复制文字：剪贴板里还有一张图，没有本地路径
      expect(mod.pastedImages(clip([shot], '第 3 题\t12').clipboardData)).toBeNull()
      // Finder 里复制的不是图片的文件（PDF、文件夹）：照常粘贴成文件名
      const pdf = fakeFile('实验报告.pdf', { path: '/Users/me/实验报告.pdf', type: 'application/pdf' })
      expect(mod.pastedImages(clip([pdf], '实验报告.pdf').clipboardData)).toBeNull()
      expect(mod.pastedImages(clip([fakeFile('第三周', { path: '/Users/me/第三周' })], '第三周').clipboardData)).toBeNull()
      expect(mod.pastedImages(clip([fakeFile('a.bin', { type: 'application/octet-stream' })]).clipboardData)).toBeNull()
      // 和图片一起复制的、iPhone 的 HEIC：交给主进程（加的时候说为什么没加上）
      expect(mod.pastedImages(clip([pdf, finder], '实验报告.pdf\n图.jpg').clipboardData)).toEqual([pdf, finder])
      const heic = fakeFile('IMG_0001.HEIC', { path: '/Users/me/IMG_0001.HEIC' })
      expect(mod.pastedImages(clip([heic], 'IMG_0001.HEIC').clipboardData)).toEqual([heic])

      state.items = [memo('a')]
      api.memos.addImage.mockImplementation(async (id: string, name: string) => ({ ...byId(id), images: [...((byId(id).images as string[]) ?? []), name] }))
      const h = await checklist()
      const text = clip([], '周五前')
      h.current.pasteTitle('a', text)
      expect(text.preventDefault).not.toHaveBeenCalled()
      const office = clip([shot], '第 3 题')
      h.current.pasteTitle('a', office)
      expect(office.preventDefault).not.toHaveBeenCalled()
      const image = clip([shot])
      h.current.pasteTitle('a', image)
      expect(image.preventDefault).toHaveBeenCalled()
      await flush()
      expect(api.memos.addImage).toHaveBeenCalledTimes(1)
      const [id, name, data] = api.memos.addImage.mock.calls[0]
      expect([id, name]).toEqual(['a', 'image.png'])
      expect(data).toBeInstanceOf(Uint8Array)
      expect([...data]).toEqual([1, 2, 3])
      h.current.pasteTitle('a', clip([finder], '图.jpg'))
      await flush()
      expect(byId('a').images).toEqual(['image.png', '图.jpg'])
      const report = clip([pdf], '实验报告.pdf')
      h.current.pasteTitle('a', report)
      await flush()
      expect(report.preventDefault).not.toHaveBeenCalled()
      expect(api.memos.addImage).toHaveBeenCalledTimes(2)
      expect(feedback.warning).not.toHaveBeenCalled()

      // 新建的那一行：还没有这条备忘
      const early = clip([shot])
      h.current.pasteNew(early)
      expect(early.preventDefault).toHaveBeenCalled()
      expect(feedback.warning).toHaveBeenCalledWith('先写下这条备忘、按回车，再把图片粘贴到那一行')
      const words = clip([], '周五前')
      h.current.pasteNew(words)
      expect(words.preventDefault).not.toHaveBeenCalled()
    })

    it('加图片：一张一张交给主进程；太大的（超过 20MB）、满了的（每条 20 张）不读进内存；没加上的合在一条提示里说原因', async () => {
      const full = Array.from({ length: 19 }, (_, i) => `${String(i).padStart(16, '0')}.png`)
      state.items = [memo('a'), memo('b', { images: full })]
      api.memos.addImage.mockImplementation(async (id: string, name: string) => {
        if (name === 'bad.pdf') throw new FakeApiError('「bad.pdf」不是 PNG、JPG、GIF 或 WebP 图片，没有加上')
        return { ...byId(id), images: [...((byId(id).images as string[]) ?? []), name] }
      })
      const h = await checklist()
      const big = { ...fakeFile('大.png', { size: 30 * 1024 * 1024 }), arrayBuffer: vi.fn() } as unknown as File
      h.current.pasteTitle('a', clip([big, fakeFile('bad.pdf'), fakeFile('ok.png')]))
      await flush()
      expect((big as unknown as { arrayBuffer: ReturnType<typeof vi.fn> }).arrayBuffer).not.toHaveBeenCalled()
      expect(api.memos.addImage.mock.calls.map((c) => c[1])).toEqual(['bad.pdf', 'ok.png'])
      expect(byId('a').images).toEqual(['ok.png'])
      expect(feedback.warning).toHaveBeenLastCalledWith(
        '「大.png」有 30.0 MB，一张图片最多 20 MB，没有加上；「bad.pdf」不是 PNG、JPG、GIF 或 WebP 图片，没有加上'
      )

      // 还能加 1 张：只读第一张
      api.memos.addImage.mockClear()
      const rest = [fakeFile('p.png'), { ...fakeFile('q.png'), arrayBuffer: vi.fn() } as unknown as File, fakeFile('r.png')]
      h.current.pasteTitle('b', clip(rest))
      await flush()
      expect(api.memos.addImage.mock.calls.map((c) => c[1])).toEqual(['p.png'])
      expect((rest[1] as unknown as { arrayBuffer: ReturnType<typeof vi.fn> }).arrayBuffer).not.toHaveBeenCalled()
      expect(feedback.warning).toHaveBeenLastCalledWith('一条备忘最多 20 张图片，有 2 张没有加上')
      expect((byId('b').images as string[]).length).toBe(20)
    })

    it('把图片拖到一行上：拖着文件经过的那一行有标记（进出里面的元素不算离开），拖的是字不管；松手加到这一行', async () => {
      state.items = [memo('a'), memo('b')]
      api.memos.addImage.mockImplementation(async (id: string, name: string) => ({ ...byId(id), images: [name] }))
      const h = await checklist()
      const drag = (types: string[], files: File[] = []) => ({ dataTransfer: { types, files, dropEffect: 'none' }, preventDefault: vi.fn() })
      const files = drag(['Files'])
      h.current.dropHandlers('a').onDragEnter(files)
      expect(files.preventDefault).toHaveBeenCalled()
      await flush()
      expect(h.current.dropId).toBe('a')
      // 进了这一行里面的元素：先收到它的 dragenter，再收到外面的 dragleave
      h.current.dropHandlers('a').onDragEnter(drag(['Files']))
      h.current.dropHandlers('a').onDragLeave(drag(['Files']))
      await flush()
      expect(h.current.dropId).toBe('a')
      const over = drag(['Files'])
      h.current.dropHandlers('a').onDragOver(over)
      expect(over.preventDefault).toHaveBeenCalled()
      expect(over.dataTransfer.dropEffect).toBe('copy')
      // 拖到下一行
      h.current.dropHandlers('b').onDragEnter(drag(['Files']))
      h.current.dropHandlers('a').onDragLeave(drag(['Files']))
      await flush()
      expect(h.current.dropId).toBe('b')
      // 拖的是字（在输入框之间拖文字）：不管
      const words = drag(['text/plain'])
      h.current.dropHandlers('b').onDragOver(words)
      h.current.dropHandlers('b').onDrop(words)
      expect(words.preventDefault).not.toHaveBeenCalled()
      expect(api.memos.addImage).not.toHaveBeenCalled()
      // 松手
      const dropped = drag(['Files'], [fakeFile('图.png', { path: '/Users/me/图.png' })])
      h.current.dropHandlers('b').onDrop(dropped)
      expect(dropped.preventDefault).toHaveBeenCalled()
      await flush()
      expect(h.current.dropId).toBeNull()
      expect(api.memos.addImage).toHaveBeenCalledWith('b', '图.png', expect.any(Uint8Array))
      expect(byId('b').images).toEqual(['图.png'])
      // 拖进来又拖出去
      h.current.dropHandlers('a').onDragEnter(drag(['Files']))
      h.current.dropHandlers('a').onDragLeave(drag(['Files']))
      await flush()
      expect(h.current.dropId).toBeNull()

      // 拖到新建的那一行上：还没有这条备忘，松手时说先记下这条；拖的是字不管
      const toNew = drag(['Files'], [fakeFile('图.png')])
      h.current.dropNewHandlers.onDragEnter(toNew)
      h.current.dropNewHandlers.onDragOver(toNew)
      h.current.dropNewHandlers.onDrop(toNew)
      expect(toNew.preventDefault).toHaveBeenCalledTimes(3)
      expect(feedback.warning).toHaveBeenCalledWith('先写下这条备忘、按回车，再把图片拖到那一行')
      const wordsToNew = drag(['text/plain'])
      h.current.dropNewHandlers.onDragOver(wordsToNew)
      h.current.dropNewHandlers.onDrop(wordsToNew)
      expect(wordsToNew.preventDefault).not.toHaveBeenCalled()
      expect(feedback.warning).toHaveBeenCalledTimes(1)
      expect(api.memos.addImage).toHaveBeenCalledTimes(1)
      expect(h.current.dropId).toBeNull()
    })

    it('「添加图片」选文件、缩略图的地址、点了看大图；大图里删除（光标回到标题，可以撤销）；看着的那张没了大图关上', async () => {
      state.items = [memo('a', { images: ['p1.png', 'p2.png'] })]
      const h = await checklist()
      expect(h.current.imagesOf(byId('a'))).toEqual([
        { name: 'p1.png', url: 'hwfile://memo/a/p1.png' },
        { name: 'p2.png', url: 'hwfile://memo/a/p2.png' }
      ])
      expect(h.current.imagesOf(memo('x'))).toEqual([])
      // 取消了：什么都不做
      await h.current.pickImages('a')
      expect(api.memos.pickImages).toHaveBeenCalledWith('a')
      expect(state.upsert).not.toHaveBeenCalled()
      api.memos.pickImages.mockResolvedValueOnce({
        memo: { ...byId('a'), images: ['p1.png', 'p2.png', 'p3.png'] },
        rejected: ['「x.heic」是 HEIC 格式（iPhone 的照片），这里显示不了。请先在「照片」或「预览」里导出成 JPEG 再加', '一条备忘最多 20 张图片，有 1 张没有加上']
      })
      await h.current.pickImages('a')
      expect(byId('a').images).toEqual(['p1.png', 'p2.png', 'p3.png'])
      expect(feedback.warning).toHaveBeenCalledWith(
        '「x.heic」是 HEIC 格式（iPhone 的照片），这里显示不了。请先在「照片」或「预览」里导出成 JPEG 再加；一条备忘最多 20 张图片，有 1 张没有加上'
      )
      api.memos.pickImages.mockRejectedValueOnce(new FakeApiError('找不到这条备忘，可能已经删掉了'))
      await h.current.pickImages('a')
      expect(feedback.error).toHaveBeenCalledWith(expect.any(FakeApiError), '没能添加图片')

      h.rerender()
      expect(h.current.preview).toBeNull()
      h.current.openImage('a', 'p2.png')
      await flush()
      expect(h.current.preview).toMatchObject({ name: 'p2.png', url: 'hwfile://memo/a/p2.png', index: 1, count: 3, memo: { id: 'a' } })

      const title = input('标题 a')
      h.current.bindInput('a')(title)
      api.memos.deleteImage.mockImplementation(async (id: string, name: string) => ({ ...byId(id), images: (byId(id).images as string[]).filter((n) => n !== name) }))
      await h.current.deleteImage('a', 'p2.png')
      await flush()
      expect(api.memos.deleteImage).toHaveBeenCalledWith('a', 'p2.png')
      expect(h.current.preview).toBeNull()
      expect(byId('a').images).toEqual(['p1.png', 'p3.png'])
      expect(title.focus).toHaveBeenCalled()
      const toast = feedback.success.mock.lastCall!
      expect(toast[0]).toBe('已删除图片')
      expect(toast[1].action.label).toBe('撤销')
      api.memos.restoreImage.mockImplementation(async (id: string, name: string) => ({ ...byId(id), images: ['p1.png', name, 'p3.png'] }))
      toast[1].action.onClick()
      await flush()
      expect(api.memos.restoreImage).toHaveBeenCalledWith('a', 'p2.png')
      expect(byId('a').images).toEqual(['p1.png', 'p2.png', 'p3.png'])
      api.memos.restoreImage.mockRejectedValueOnce(new FakeApiError('删掉太久了，这张图片找不回来了'))
      toast[1].action.onClick()
      await flush()
      expect(feedback.error).toHaveBeenCalledWith(expect.any(FakeApiError), '没能撤销删除')

      // 删不掉：说原因，没有撤销
      const toasts = feedback.success.mock.calls.length
      api.memos.deleteImage.mockRejectedValueOnce(new FakeApiError('找不到这条备忘，可能已经删掉了'))
      await h.current.deleteImage('a', 'p1.png')
      expect(feedback.error).toHaveBeenCalledWith(expect.any(FakeApiError), '没能删除图片')
      expect(feedback.success.mock.calls.length).toBe(toasts)

      // 看着的那张被别处删掉了：大图关上
      h.current.openImage('a', 'p3.png')
      await flush()
      expect(h.current.preview?.name).toBe('p3.png')
      state.items = [{ ...byId('a'), images: ['p1.png'] }]
      h.rerender()
      expect(h.current.preview).toBeNull()
    })
  })
})

describe('导航栏头像（ui/AppLayout 自己的加载状态）', () => {
  type El = { type: unknown; props: Record<string, any> }
  /** 组件函数返回的元素树里找 <img>（子组件不展开） */
  const findImg = (node: unknown): El | null => {
    if (Array.isArray(node)) {
      for (const n of node) {
        const found = findImg(n)
        if (found) return found
      }
      return null
    }
    if (!node || typeof node !== 'object' || !('props' in node)) return null
    const el = node as El
    return el.type === 'img' ? el : findImg(el.props.children)
  }

  it('加载出来之前、加载失败时显示首字母；网络恢复、回到窗口时重试；换了账号重新加载', async () => {
    const win = new EventTarget()
    vi.stubGlobal('window', win)
    const { default: AppLayout } = await load('ui/AppLayout')
    const urlOf = (login: string): string => `https://github.com/${login}.png?size=64`
    let login = 'alice'
    const h = rt.mount(() => AppLayout({ navKey: '/', title: 'x', github: { login, avatarUrl: urlOf(login) }, onNavigate: () => {}, children: null }))
    const img = (): El | null => findImg(h.current)

    // 加载中：图片在，但还没标成加载出来（首字母露在下面）
    expect(img()?.props.src).toBe(urlOf('alice'))
    expect(img()?.props.className).not.toMatch(/avatarLoaded/)
    // 加载失败：只剩首字母
    img()!.props.onError()
    await flush()
    expect(img()).toBeNull()
    // 网络恢复 / 回到窗口：再试一次
    win.dispatchEvent(new Event('online'))
    await flush()
    expect(img()?.props.src).toBe(urlOf('alice'))
    img()!.props.onError()
    await flush()
    expect(img()).toBeNull()
    win.dispatchEvent(new Event('focus'))
    await flush()
    expect(img()?.props.src).toBe(urlOf('alice'))
    img()!.props.onError()
    await flush()

    // 换了账号：不受上一个账号加载失败的影响
    login = 'bob'
    h.rerender()
    expect(img()?.props.src).toBe(urlOf('bob'))
    img()!.props.onLoad()
    await flush()
    expect(img()?.props.className).toMatch(/avatarLoaded/)
    h.unmount()
  })
})

describe('看板上手动作业的文件夹提交状态（useManualFolders.folderOf）：只在最新的进行中的那期显示，每周的上一期交的不算这一期', () => {
  type Folder = { status: string; changedFiles: number; lastSubmittedAt: string | null }
  let folders: Record<string, Folder>
  // 本机时间（每周的截止时间按本机时间算）：2026-10-15、10-22、10-29 是周四
  const at = (day: number, h: number, mi = 0): Date => new Date(2026, 9, day, h, mi)
  const NOW = at(23, 10)
  const weekly: ManualAssignment = {
    id: 'm-1',
    title: '每周物理练习',
    note: '',
    courseId: 'c1',
    schedule: { kind: 'weekly', weekdays: [4], time: '21:00' },
    since: at(10, 0).toISOString(),
    done: {},
    folder: { courseId: 'c1', dir: '每周物理练习', created: true },
    createdAt: at(10, 0).toISOString(),
    updatedAt: at(10, 0).toISOString()
  }
  const submitted = (d: Date): Folder => ({ status: 'submitted', changedFiles: 0, lastSubmittedAt: d.toISOString() })
  const NOT_SUBMITTED = { status: 'not_submitted', changedFiles: 0, lastSubmittedAt: null }

  beforeEach(() => {
    vi.doMock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))
    vi.doMock(R + 'store/manualAssignments', () => ({ useManual: (sel: (s: unknown) => unknown) => sel({ folders }) }))
  })
  afterEach(() => vi.doUnmock(R + 'store/manualAssignments'))

  /** 每张卡片（manualCards 的顺序）：期的状态 → 卡片上显示的文件夹状态 */
  const onCards = async (m: ManualAssignment, f: Folder): Promise<[string, unknown][]> => {
    folders = { [m.id]: f }
    const { useManualFolders } = await load('hooks/useManualFolders')
    const h = rt.mount(() => useManualFolders())
    return manualCards(m, NOW).map((c) => [c.state, h.current.folderOf(c, NOW)])
  }

  it('这一期和上一期（已截止）并存：只在这一期显示，历史里的不显示', async () => {
    const f = submitted(at(23, 9))
    expect(await onCards(weekly, f)).toEqual([
      ['current', f],
      ['overdue', null],
      ['missed', null]
    ])
    const editing = { status: 'editing', changedFiles: 2, lastSubmittedAt: at(20, 9).toISOString() }
    expect(await onCards(weekly, editing)).toEqual([
      ['current', editing],
      ['overdue', null],
      ['missed', null]
    ])
  })

  it('每周的：上一期截止时间之前（含）提交的，这一期算未开始；之后提交的才是已提交', async () => {
    expect((await onCards(weekly, submitted(at(22, 20))))[0]).toEqual(['current', NOT_SUBMITTED])
    expect((await onCards(weekly, submitted(at(22, 21))))[0]).toEqual(['current', NOT_SUBMITTED])
    const after = submitted(at(22, 21, 1))
    expect((await onCards(weekly, after))[0]).toEqual(['current', after])
    // 上一期交过、之后又改了：这一期算编辑中
    const changedSince = { status: 'modified_after_submit', changedFiles: 1, lastSubmittedAt: at(22, 20).toISOString() }
    expect((await onCards(weekly, changedSince))[0]).toEqual(['current', { status: 'editing', changedFiles: 1, lastSubmittedAt: null }])
    const changedAfter = { ...changedSince, lastSubmittedAt: at(23, 9).toISOString() }
    expect((await onCards(weekly, changedAfter))[0]).toEqual(['current', changedAfter])
  })

  it('这一期提前完成了：显示在上一期（已截止）那张上，按它自己的上一期算', async () => {
    const f = submitted(at(22, 20))
    expect(await onCards({ ...weekly, done: { '2026-10-29T21:00': at(23, 9).toISOString() } }, f)).toEqual([
      ['overdue', f],
      ['done', null],
      ['missed', null]
    ])
  })

  it('一次性的过了截止时间还没完成：已截止的那张照样显示，多早提交的都算', async () => {
    const f = submitted(at(1, 9))
    expect(await onCards({ ...weekly, schedule: { kind: 'once', deadline: at(20, 21).toISOString() } }, f)).toEqual([['overdue', f]])
  })
})

describe('新版本下载好了的弹窗（useUpdatePrompt）：每个版本只弹一次，设置页里不弹', () => {
  type State = { status: string; version?: string; notes?: string | null; installerUrl?: string | null }
  let update: State | null
  let pathname: string
  let navigate: ReturnType<typeof vi.fn>
  let storage: Map<string, string> | null

  beforeEach(() => {
    update = null
    pathname = '/'
    navigate = vi.fn()
    storage = new Map()
    Object.assign(api.app, { restartToUpdate: vi.fn(async () => {}) })
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => {
        if (!storage) throw new Error('blocked')
        return storage.get(k) ?? null
      },
      setItem: (k: string, v: string) => {
        if (!storage) throw new Error('blocked')
        storage.set(k, v)
      }
    })
    vi.doMock('react-router-dom', () => ({ useNavigate: () => navigate, useLocation: () => ({ pathname }) }))
    const useUpdate = Object.assign((sel: (s: { state: State | null }) => unknown) => sel({ state: update }), { getState: () => ({ state: update }) })
    vi.doMock(R + 'store/update', () => ({ useUpdate }))
  })
  afterEach(() => {
    vi.doUnmock(R + 'store/update')
    vi.unstubAllGlobals()
  })

  const mountPrompt = async () => {
    const { useUpdatePrompt } = await load('hooks/useUpdatePrompt')
    return rt.mount(() => useUpdatePrompt())
  }
  const ready = (version: string): State => ({ status: 'ready', version, notes: `改进：${version} 的说明` })

  it('下载好了弹一次；点「稍后」后同一个版本不再弹（重新检查、重新打开应用也不弹），更新的版本再弹', async () => {
    const h = await mountPrompt()
    expect(h.current.prompt).toBeNull()
    update = { status: 'downloading', version: '0.2.17' }
    h.rerender()
    expect(h.current.prompt).toBeNull()
    update = ready('0.2.17')
    h.rerender()
    await flush()
    expect(h.current.prompt).toEqual({ kind: 'ready', version: '0.2.17', notes: '改进：0.2.17 的说明' })
    h.current.later()
    await flush()
    expect(h.current.prompt).toBeNull()
    // 又检查了一次（还是这个版本）
    update = { status: 'checking' }
    h.rerender()
    update = ready('0.2.17')
    h.rerender()
    await flush()
    expect(h.current.prompt).toBeNull()
    h.unmount()
    // 退出再打开：记在 localStorage 里
    expect(storage?.get('ss.update.prompted')).toBe('["0.2.17"]')
    const again = await mountPrompt()
    await flush()
    expect(again.current.prompt).toBeNull()
    // 更新的版本
    update = ready('0.2.18')
    again.rerender()
    await flush()
    expect(again.current.prompt).toMatchObject({ kind: 'ready', version: '0.2.18' })
    // 两个版本都记着：哪个都不再弹
    expect(JSON.parse(storage?.get('ss.update.prompted') ?? '[]')).toEqual(['0.2.17', '0.2.18'])
  })

  it('「重启以更新」：关掉弹窗并重启；需要新安装包时打开下载地址，没有地址就去设置页', async () => {
    const h = await mountPrompt()
    update = ready('0.2.17')
    h.rerender()
    await flush()
    h.current.primary()
    await flush()
    expect(api.app.restartToUpdate).toHaveBeenCalledTimes(1)
    expect(h.current.prompt).toBeNull()

    update = { status: 'installer-required', version: '0.3.0', notes: null, installerUrl: 'https://example.com/a.dmg' }
    h.rerender()
    await flush()
    expect(h.current.prompt).toEqual({ kind: 'installer', version: '0.3.0', notes: null })
    h.current.primary()
    expect(api.app.openExternal).toHaveBeenCalledWith('https://example.com/a.dmg')

    update = { status: 'installer-required', version: '0.3.1', installerUrl: null }
    h.rerender()
    await flush()
    h.current.primary()
    expect(navigate).toHaveBeenCalledWith('/settings')
  })

  it('正在看设置页时不弹（那里本来就显示着），离开设置页后也不补弹', async () => {
    pathname = '/settings'
    const h = await mountPrompt()
    update = ready('0.2.17')
    h.rerender()
    await flush()
    expect(h.current.prompt).toBeNull()
    pathname = '/'
    h.rerender()
    await flush()
    expect(h.current.prompt).toBeNull()
  })

  it('弹着的时候又下载好了更新的版本：换成新的版本', async () => {
    const h = await mountPrompt()
    update = ready('0.2.17')
    h.rerender()
    await flush()
    update = ready('0.2.18')
    h.rerender()
    await flush()
    expect(h.current.prompt).toMatchObject({ version: '0.2.18' })
  })

  it('localStorage 用不了：这次运行里照样只弹一次（关了不会马上又弹）', async () => {
    storage = null
    const h = await mountPrompt()
    update = ready('0.2.17')
    h.rerender()
    await flush()
    expect(h.current.prompt).toMatchObject({ version: '0.2.17' })
    h.current.later()
    await flush()
    h.rerender()
    await flush()
    expect(h.current.prompt).toBeNull()
  })
})

describe('老师的评语', () => {
  const fb = (path: string, patch: Record<string, unknown> = {}) => ({
    courseId: 'c1',
    courseName: '物理',
    path,
    dir: path.includes('/') ? path.slice(0, path.indexOf('/')) : '',
    blob: 'a'.repeat(40),
    author: 'M RY',
    date: '2026-10-30T01:00:00.000Z',
    subject: 'feedback',
    seen: false,
    notified: false,
    ...patch
  })

  it('store：打开一个文件夹的评语时先看没看过的那份（都看过了是最新的一份）；看过了先在界面上改掉；卡片上的份数', async () => {
    const { useTeacherFeedback, cardFeedback } = await load('store/teacherFeedback')
    const items = [fb('a1/review.md', { seen: true, notified: true }), fb('a1/feedback.md'), fb('feedback.md', { seen: true, notified: true })]
    api.feedback.list.mockResolvedValueOnce(items)
    await useTeacherFeedback.getState().load()
    useTeacherFeedback.getState().open('c1', 'a1')
    expect(useTeacherFeedback.getState().viewing).toEqual({ courseId: 'c1', dir: 'a1', path: 'a1/feedback.md' })
    await useTeacherFeedback.getState().markSeen('c1', 'a1/feedback.md', 'a'.repeat(40))
    expect(api.feedback.markSeen).toHaveBeenCalledWith('c1', 'a1/feedback.md', 'a'.repeat(40))
    expect(useTeacherFeedback.getState().items[1]).toMatchObject({ seen: true, notified: true })
    useTeacherFeedback.getState().open('c1', 'a1')
    expect(useTeacherFeedback.getState().viewing.path).toBe('a1/review.md')
    // 放在仓库根目录的（dir ''）：从「老师的评语」列表里打开
    useTeacherFeedback.getState().open('c1', '')
    expect(useTeacherFeedback.getState().viewing).toEqual({ courseId: 'c1', dir: '', path: 'feedback.md' })

    expect(cardFeedback(items, 'c1', 'a1')).toEqual({ fresh: true, count: 2, unseen: 1 })
    expect(cardFeedback(items, 'c1', 'a2')).toBeNull()
    // 仓库根目录的评语不在任何卡片上
    expect(cardFeedback(items, 'c1', '')).toBeNull()
    expect(cardFeedback(items, null, 'a1')).toBeNull()
  })

  describe('useFeedbackPrompt', () => {
    let refresh: { state: { running: boolean } }
    let doc: { activeElement: unknown; addEventListener: ReturnType<typeof vi.fn>; removeEventListener: ReturnType<typeof vi.fn> }

    beforeEach(() => {
      refresh = { state: { running: false } }
      doc = { activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() }
      vi.stubGlobal('document', doc)
      vi.doMock(R + 'store/refresh', () => ({ useRefresh: Object.assign((sel: (s: unknown) => unknown) => sel(refresh), { getState: () => refresh }) }))
      // 真的 store，只是 hook 换成直接读它现在的状态（测试里的 React 没有 useSyncExternalStore）
      vi.doMock(R + 'store/teacherFeedback', async (importOriginal) => {
        const real = (await importOriginal()) as { useTeacherFeedback: { getState(): unknown } }
        const store = real.useTeacherFeedback
        return { ...real, useTeacherFeedback: Object.assign((sel: (s: unknown) => unknown) => sel(store.getState()), store) }
      })
    })

    const mount = async () => {
      const { useFeedbackPrompt } = await load('hooks/useFeedbackPrompt')
      const { useTeacherFeedback } = await load('store/teacherFeedback')
      return { h: rt.mount(() => useFeedbackPrompt()), store: useTeacherFeedback }
    }

    it('刷新中先等它结束；结束后弹一次，列出来就记为提示过；之后再读到同样的评语不再弹', async () => {
      refresh.state.running = true
      const { h, store } = await mount()
      const a = fb('a1/feedback.md')
      api.feedback.list.mockResolvedValue([a, fb('a2/review.md', { seen: true, notified: true })])
      await store.getState().load()
      h.rerender()
      expect(h.current.open).toBe(false)
      expect(api.feedback.markNotified).not.toHaveBeenCalled()

      refresh.state.running = false
      h.rerender()
      await flush()
      h.rerender()
      expect(h.current.open).toBe(true)
      expect(h.current.items.map((f: { path: string }) => f.path)).toEqual(['a1/feedback.md'])
      expect(api.feedback.markNotified).toHaveBeenCalledTimes(1)
      expect(api.feedback.markNotified).toHaveBeenCalledWith([{ courseId: 'c1', path: 'a1/feedback.md', blob: a.blob }])

      // 看了（seen 变了）：还在弹窗里，标着已查看
      await store.getState().markSeen('c1', a.path, a.blob)
      h.rerender()
      expect(h.current.items).toEqual([expect.objectContaining({ path: a.path, seen: true })])
      h.current.close()
      h.rerender()
      expect(h.current.open).toBe(false)

      // 主进程又发来同样的列表（已经记为提示过）：不再弹
      api.feedback.list.mockResolvedValue([{ ...a, seen: true, notified: true }])
      await store.getState().load()
      h.rerender()
      await flush()
      h.rerender()
      expect(h.current.open).toBe(false)
      expect(api.feedback.markNotified).toHaveBeenCalledTimes(1)
    })

    it('正在编辑器里打字、开着别的弹窗：先不弹（也不记提示过），离开了再弹；弹窗开着时新来的加进去', async () => {
      doc.activeElement = { tagName: 'DIV', isContentEditable: true, closest: () => null }
      const { h, store } = await mount()
      api.feedback.list.mockResolvedValue([fb('a1/feedback.md')])
      await store.getState().load()
      h.rerender()
      await flush()
      expect(h.current.open).toBe(false)
      expect(api.feedback.markNotified).not.toHaveBeenCalled()

      // 焦点到了别的弹窗里（比如新版本的提示）：还是等着
      const focusin = doc.addEventListener.mock.calls.find((c) => c[0] === 'focusin')![1] as () => void
      doc.activeElement = { tagName: 'BUTTON', isContentEditable: false, closest: (sel: string) => (sel === '[role="dialog"]' ? {} : null) }
      focusin()
      await flush()
      h.rerender()
      expect(h.current.open).toBe(false)

      // 看板上的「进行中 / 历史作业」（单选）不算在打字
      doc.activeElement = { tagName: 'INPUT', type: 'radio', isContentEditable: false, closest: () => null }
      focusin()
      await flush()
      h.rerender()
      await flush()
      h.rerender()
      expect(h.current.items.map((f: { path: string }) => f.path)).toEqual(['a1/feedback.md'])
      expect(api.feedback.markNotified).toHaveBeenCalledTimes(1)

      // 焦点进了这个弹窗：又来了一份，加进同一个弹窗
      doc.activeElement = { tagName: 'BUTTON', isContentEditable: false, closest: () => ({}) }
      focusin()
      await flush()
      api.feedback.list.mockResolvedValue([fb('a2/review.md', { date: '2026-10-31T01:00:00.000Z' }), { ...fb('a1/feedback.md'), notified: true }])
      await store.getState().load()
      h.rerender()
      await flush()
      h.rerender()
      expect(h.current.items.map((f: { path: string }) => f.path)).toEqual(['a1/feedback.md', 'a2/review.md'])
      expect(api.feedback.markNotified).toHaveBeenCalledTimes(2)
    })

    it('「老师的评语」列表：有评语时打开，列出全部', async () => {
      const { h, store } = await mount()
      api.feedback.list.mockResolvedValue([fb('feedback.md', { seen: true, notified: true }), fb('a1/review.md', { seen: true, notified: true })])
      await store.getState().load()
      store.getState().openList()
      h.rerender()
      expect(h.current.open).toBe(false)
      expect(h.current.list.open).toBe(true)
      expect(h.current.list.items.map((f: { path: string }) => f.path)).toEqual(['feedback.md', 'a1/review.md'])
      h.current.list.close()
      h.rerender()
      expect(h.current.list.open).toBe(false)
    })
  })
})

describe('Markdown 编辑器的查找、替换（useFindReplace）：编辑器那一边换成假的（vditorFind.ts 的 FindEngine）', () => {
  interface Pos {
    block: number
    offset: number
  }
  interface FakeKey {
    key: string
    code?: string
    metaKey?: boolean
    ctrlKey?: boolean
    shiftKey?: boolean
    altKey?: boolean
    isComposing?: boolean
    keyCode?: number
  }

  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  /** 等打字后的停顿（80ms）、字变了之后的停顿（150ms）过去 */
  const settle = async (): Promise<void> => {
    await sleep(200)
    await flush()
  }

  afterEach(() => vi.doUnmock(R + 'components/workspace/vditorFind'))
  // 查找栏、替换那一行的动画（useOpenMotion）按「减少动态效果」走：直接变，不读 tokens.css 的时长（假的 window 上没有样式）
  beforeEach(() => Object.assign((globalThis as unknown as { window: object }).window, { matchMedia: () => ({ matches: true }) }))

  /** 假的编辑器：每段的字（texts）；替换直接改这些字 */
  async function fakeEngine(texts: string[]) {
    const { findMatches, replacementFor } = await load('components/workspace/findReplace')
    const listeners = new Set<() => void>()
    const eng = {
      doc: [...texts],
      caretPos: null as Pos | null,
      selected: null as string | null,
      search: vi.fn((re: RegExp) => findMatches(eng.doc, re)),
      paint: vi.fn(),
      pulse: vi.fn(),
      clear: vi.fn(),
      space: vi.fn(),
      caret: vi.fn(() => eng.caretPos),
      selectedText: vi.fn(() => eng.selected),
      focusEditor: vi.fn(),
      replace: vi.fn((ms: { block: number; start: number; end: number }[], template: string, regex: boolean): Pos => {
        for (const m of [...ms].reverse()) {
          const s = eng.doc[m.block]
          eng.doc[m.block] = s.slice(0, m.start) + replacementFor(m, template, regex) + s.slice(m.end)
        }
        return { block: ms[0].block, offset: ms[0].start + replacementFor(ms[0], template, regex).length }
      }),
      undo: vi.fn(),
      onChange: (cb: () => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      visible: vi.fn(() => true),
      destroy: vi.fn(),
      /** 编辑区里的字变了（打字、撤销…） */
      edit(doc: string[]) {
        eng.doc = doc
        listeners.forEach((cb) => cb())
      }
    }
    vi.doMock(R + 'components/workspace/vditorFind', () => ({ createVditorFind: vi.fn(() => eng) }))
    return eng
  }

  async function setup(texts: string[], docPath = 'a1/answer.md') {
    vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
    const eng = await fakeEngine(texts)
    const { useFindReplace } = await load('hooks/useFindReplace')
    const body = { name: 'body' }
    const inEditor = { name: 'editor text' }
    const findInput = { focus: vi.fn(), select: vi.fn() }
    const replaceInput = { focus: vi.fn(), select: vi.fn() }
    const button = { name: 'bar button' }
    const host = { current: { contains: (t: unknown) => t === inEditor, ownerDocument: { body }, getBoundingClientRect: () => ({ top: 0 }) } }
    // 查找栏的布局：挂在编辑区顶上的锚点里，top 8、高 32（底边离编辑区顶上 40px）
    const bar = { contains: (t: unknown) => [findInput, replaceInput, button].includes(t as never), offsetParent: { getBoundingClientRect: () => ({ top: 0 }) }, offsetTop: 8, offsetHeight: 32 }
    // 初始化好的 Vditor（同一个对象，和 MarkdownEditor 里一样不会每次渲染都变）
    const vditor = {}
    const h = rt.mount(() => useFindReplace(host, vditor, docPath))
    // React 挂上 ref（查找栏开着时才有输入框）
    h.current.barRef.current = bar
    h.current.findRef.current = findInput
    h.current.replaceRef.current = replaceInput
    await flush()
    // 假的 window（beforeEach 里换上的）上登记的 keydown
    const win = (globalThis as unknown as { window: { addEventListener: ReturnType<typeof vi.fn> } }).window
    const listener = win.addEventListener.mock.calls.filter((c) => c[0] === 'keydown').at(-1)![1] as (e: unknown) => void
    /** 在 target 上按键（窗口捕获阶段收到），返回事件（看有没有被拦下） */
    const press = (target: unknown, k: FakeKey) => {
      const e = { code: '', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, keyCode: 0, ...k, target, preventDefault: vi.fn(), stopPropagation: vi.fn() }
      listener(e)
      return e
    }
    return { h, eng, press, body, inEditor, findInput, replaceInput, button }
  }

  const CMD_F = { key: 'f', code: 'KeyF', metaKey: true }

  it('编辑区里按 ⌘F：选中的一行字预填，从光标往后找第一处，焦点进查找框；⌘F 不交给 Vditor', async () => {
    const { h, eng, press, inEditor, findInput } = await setup(['apple x', 'apple apple', 'y apple'])
    eng.caretPos = { block: 1, offset: 3 }
    eng.selected = 'apple'
    const e = press(inEditor, CMD_F)
    expect(e.preventDefault).toHaveBeenCalled()
    expect(e.stopPropagation).toHaveBeenCalled()
    await flush()
    expect(h.current.open).toBe(true)
    expect(h.current.replaceOpen).toBe(false)
    expect(h.current.query).toBe('apple')
    expect(h.current.total).toBe(4)
    expect(h.current.current).toBe(2)
    expect(eng.paint).toHaveBeenLastCalledWith(expect.any(Array), 2, true)
    expect(findInput.focus).toHaveBeenCalled()
    expect(findInput.select).toHaveBeenCalled()
  })

  it('↵ / ⇧↵ 下一个 / 上一个，到头了从另一头接着；输入法正在输入时的回车不管', async () => {
    const { h, press, inEditor, findInput } = await setup(['apple x', 'apple apple', 'y apple'])
    press(inEditor, CMD_F)
    h.current.setQuery('apple')
    await settle()
    expect(h.current.current).toBe(0)
    const order: number[] = []
    for (const shiftKey of [false, false, false, false, true, true]) {
      expect(press(findInput, { key: 'Enter', shiftKey }).preventDefault).toHaveBeenCalled()
      await flush()
      order.push(h.current.current)
    }
    expect(order).toEqual([1, 2, 3, 0, 3, 2])
    // 拼音还没上屏时按回车（isComposing、keyCode 229）：不跳，也不拦（交给输入法）
    for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
      const e = press(findInput, { key: 'Enter', ...ime })
      expect(e.preventDefault).not.toHaveBeenCalled()
    }
    await flush()
    expect(h.current.current).toBe(2)
  })

  it('打字时停顿一下再找；正则写错了显示说明、没有匹配；区分大小写', async () => {
    const { h, eng, press, inEditor } = await setup(['Apple apple', 'APPLE'])
    press(inEditor, CMD_F)
    h.current.setQuery('apple')
    expect(eng.search).not.toHaveBeenCalled()
    await settle()
    expect(h.current.total).toBe(3)
    h.current.toggleCase()
    await flush()
    expect(h.current.caseSensitive).toBe(true)
    expect(h.current.total).toBe(1)
    h.current.toggleRegex()
    h.current.setQuery('(app')
    await settle()
    expect(h.current.error).toBe('正则表达式有误')
    expect(h.current.total).toBe(0)
    expect(h.current.current).toBe(-1)
    h.current.setQuery('(app)le')
    await settle()
    expect(h.current.error).toBeNull()
    expect(h.current.total).toBe(1)
  })

  it('Esc：在查找栏里按，关闭并让焦点回到编辑区、选中当前匹配；在编辑区里按只关闭（Esc 照样交给 Vditor）；关着时 Esc 不管', async () => {
    const { h, eng, press, inEditor, findInput } = await setup(['a b a'])
    press(inEditor, CMD_F)
    h.current.setQuery('a')
    await settle()
    press(findInput, { key: 'Enter' })
    await flush()
    const e = press(findInput, { key: 'Escape' })
    expect(e.preventDefault).toHaveBeenCalled()
    await flush()
    expect(h.current.open).toBe(false)
    expect(eng.clear).toHaveBeenCalled()
    expect(eng.focusEditor).toHaveBeenLastCalledWith(expect.objectContaining({ block: 0, start: 4 }))

    press(inEditor, CMD_F)
    await flush()
    expect(h.current.open).toBe(true)
    const inside = press(inEditor, { key: 'Escape' })
    expect(inside.preventDefault).not.toHaveBeenCalled()
    await flush()
    expect(h.current.open).toBe(false)
    expect(eng.focusEditor).toHaveBeenCalledTimes(1)
    expect(press(inEditor, { key: 'Escape' }).preventDefault).not.toHaveBeenCalled()
  })

  it('⌥⌘F 连替换一起打开（查找框有字时焦点进替换框）；替换当前这处后跳到下一处；全部替换后提示替换了几处', async () => {
    const { h, eng, press, inEditor, replaceInput } = await setup(['aXa', 'a'])
    h.current.setQuery('a')
    const e = press(inEditor, { ...CMD_F, key: 'ƒ', altKey: true })
    expect(e.preventDefault).toHaveBeenCalled()
    await flush()
    expect(h.current.replaceOpen).toBe(true)
    expect(replaceInput.focus).toHaveBeenCalled()
    h.current.setReplacement('bb')
    expect(h.current.current).toBe(0)
    // 替换框里按 ↵ = 替换当前这处
    press(replaceInput, { key: 'Enter' })
    await flush()
    expect(eng.replace).toHaveBeenLastCalledWith([expect.objectContaining({ block: 0, start: 0 })], 'bb', false)
    expect(eng.doc).toEqual(['bbXa', 'a'])
    expect(h.current.total).toBe(2)
    expect(h.current.current).toBe(0)
    expect(eng.paint).toHaveBeenLastCalledWith([expect.objectContaining({ block: 0, start: 3 }), expect.anything()], 0, true)
    h.current.replaceAll()
    await flush()
    expect(eng.doc).toEqual(['bbXbb', 'bb'])
    expect(h.current.total).toBe(0)
    expect(h.current.notice).toBe('已替换 2 处')
  })

  it('正则替换：$1 交给 FindEngine.replace 展开', async () => {
    const { h, eng, press, inEditor } = await setup(['第 3-5 题'])
    press(inEditor, CMD_F)
    h.current.toggleRegex()
    h.current.setQuery('(\\d)-(\\d)')
    h.current.setReplacement('$2–$1')
    await settle()
    h.current.replace()
    await flush()
    expect(eng.doc).toEqual(['第 5–3 题'])
  })

  it('替换后在查找栏里按 ⌘Z / ⇧⌘Z：撤销 / 重做编辑器里的替换；在输入框里打过字之后是输入框自己的撤销', async () => {
    const { h, eng, press, inEditor, findInput, replaceInput, button } = await setup(['a a'])
    press(inEditor, CMD_F)
    h.current.setQuery('a')
    await settle()
    // 还没替换：输入框自己的撤销，不拦
    expect(press(findInput, { key: 'z', code: 'KeyZ', metaKey: true }).preventDefault).not.toHaveBeenCalled()
    h.current.replace()
    await flush()
    for (const [target, shiftKey] of [
      [replaceInput, false],
      [findInput, true],
      [button, false]
    ] as const) {
      const e = press(target, { key: 'z', code: 'KeyZ', metaKey: true, shiftKey })
      expect(e.preventDefault).toHaveBeenCalled()
      expect(eng.undo).toHaveBeenLastCalledWith(shiftKey)
    }
    expect(eng.undo).toHaveBeenCalledTimes(3)
    h.current.setReplacement('c')
    expect(press(replaceInput, { key: 'z', code: 'KeyZ', metaKey: true }).preventDefault).not.toHaveBeenCalled()
    // 按钮没有自己的撤销：一直是编辑器的
    expect(press(button, { key: 'z', code: 'KeyZ', metaKey: true }).preventDefault).toHaveBeenCalled()
    expect(eng.undo).toHaveBeenCalledTimes(4)
  })

  it('编辑区的字变了：停顿后重新找，当前匹配还是原来那一处', async () => {
    const { h, eng, press, inEditor, findInput } = await setup(['x a', 'a', 'a'])
    press(inEditor, CMD_F)
    h.current.setQuery('a')
    await settle()
    press(findInput, { key: 'Enter' })
    await flush()
    expect(h.current.current).toBe(1)
    // 第一段里多了一处：当前的还是第二段的那个
    eng.edit(['a x a', 'a', 'a'])
    await settle()
    expect(h.current.total).toBe(4)
    expect(h.current.current).toBe(2)
    expect(eng.paint).toHaveBeenLastCalledWith(expect.any(Array), 2, false)
  })

  it('焦点在文件树、标签、按钮上（或者 body）时看得见的编辑器管 ⌘F；在输入框、终端里、弹窗里时不管；Esc 只在 body 上时关掉', async () => {
    const { h, eng, press, body } = await setup(['a'])
    for (const t of [{ tagName: 'TEXTAREA' }, { tagName: 'INPUT' }, { tagName: 'DIV', isContentEditable: true }, { tagName: 'BUTTON', closest: () => ({ name: 'modal' }) }]) {
      expect(press(t, CMD_F).preventDefault).not.toHaveBeenCalled()
      await flush()
      expect(h.current.open).toBe(false)
    }
    eng.visible.mockReturnValue(false)
    press(body, CMD_F)
    await flush()
    expect(h.current.open).toBe(false)
    eng.visible.mockReturnValue(true)
    // 刚从文件树打开文件：焦点在文件树的那一行上
    const row = { tagName: 'BUTTON', closest: () => null }
    expect(press(row, CMD_F).preventDefault).toHaveBeenCalled()
    await flush()
    expect(h.current.open).toBe(true)
    // 文件树上的 Esc 不管（查找栏还开着）；焦点掉到 body 上时 Esc 关掉、回到编辑区
    expect(press(row, { key: 'Escape' }).preventDefault).not.toHaveBeenCalled()
    await flush()
    expect(h.current.open).toBe(true)
    press(body, { key: 'Escape' })
    await flush()
    expect(h.current.open).toBe(false)
    expect(eng.focusEditor).toHaveBeenCalledTimes(1)
    expect(press(body, CMD_F).preventDefault).toHaveBeenCalled()
    await flush()
    expect(h.current.open).toBe(true)
  })

  it('跳到第 k 处后接着打字、换选项：从第 k 处往后找（不回到打开时的光标）；替换后从替换的那一处往后', async () => {
    const { h, press, inEditor, findInput } = await setup(['apple apples applesauce', 'apple b', 'apple c', 'apple d'])
    press(inEditor, CMD_F)
    h.current.setQuery('apple')
    await settle()
    expect(h.current.current).toBe(0)
    for (let i = 0; i < 4; i++) press(findInput, { key: 'Enter' })
    await flush()
    expect([h.current.current, h.current.total]).toEqual([4, 6])
    h.current.setQuery('apple ')
    await settle()
    // 「apple c」还是当前这处
    expect([h.current.current, h.current.total]).toEqual([2, 4])
    h.current.toggleCase()
    await flush()
    expect(h.current.current).toBe(2)
    press(findInput, { key: 'Enter' })
    h.current.setReplacement('pear ')
    h.current.replace()
    await flush()
    // 「apple d」换掉了，下一处从头接着：第一段的那个
    expect([h.current.current, h.current.total]).toEqual([0, 3])
    h.current.setQuery('apple')
    await settle()
    expect([h.current.current, h.current.total]).toEqual([0, 5])
  })

  it('查找栏开着时编辑区上面留出它挡住的高度，关掉时去掉；刚打开、展开替换后当前匹配重新滚进来', async () => {
    const { h, eng, press, inEditor, findInput } = await setup(['a b a'])
    press(inEditor, CMD_F)
    await flush()
    // 查找栏底边离编辑区顶上 40px（假的布局：top 8、高 32）
    expect(eng.space).toHaveBeenLastCalledWith(40)
    h.current.setQuery('a')
    await settle()
    eng.paint.mockClear()
    h.current.toggleReplace()
    await flush()
    expect(eng.paint).toHaveBeenLastCalledWith(expect.any(Array), 0, true)
    press(findInput, { key: 'Escape' })
    await flush()
    expect(eng.space).toHaveBeenLastCalledWith(0)
  })

  it('替换后关掉、再打开查找栏：查找框里的 ⌘Z 是输入框自己的撤销（不再撤销编辑器里后来打的字）', async () => {
    const { h, eng, press, inEditor, findInput } = await setup(['a a'])
    press(inEditor, CMD_F)
    h.current.setQuery('a')
    await settle()
    h.current.replace()
    await flush()
    expect(press(findInput, { key: 'z', code: 'KeyZ', metaKey: true }).preventDefault).toHaveBeenCalled()
    for (const reopen of [() => press(findInput, { key: 'Escape' }), () => h.current.close()]) {
      h.current.replace()
      await flush()
      reopen()
      await flush()
      // 选中编辑器里的字按 ⌘F（预填的字不经过 setQuery）
      eng.selected = 'a'
      press(inEditor, CMD_F)
      await flush()
      expect(press(findInput, { key: 'z', code: 'KeyZ', metaKey: true }).preventDefault).not.toHaveBeenCalled()
    }
    expect(eng.undo).toHaveBeenCalledTimes(1)
  })

  it('收起替换时焦点在替换框里：焦点回到查找框', async () => {
    const { h, press, inEditor, findInput, replaceInput } = await setup(['a'])
    press(inEditor, { ...CMD_F, altKey: true })
    await flush()
    const doc = { activeElement: null as unknown }
    Object.assign(replaceInput, { ownerDocument: doc })
    // 替换框没有焦点时收起不动焦点
    const before = findInput.focus.mock.calls.length
    h.current.toggleReplace()
    await flush()
    expect(findInput.focus.mock.calls.length).toBe(before)
    h.current.toggleReplace()
    await flush()
    doc.activeElement = replaceInput
    h.current.toggleReplace()
    await flush()
    expect(h.current.replaceOpen).toBe(false)
    expect(findInput.focus.mock.calls.length).toBe(before + 1)
    expect(findInput.select).toHaveBeenCalled()
  })

  it('正则模式下选中的字预填进去时按字面找（转义）', async () => {
    const { h, eng, press, inEditor } = await setup(['f(x) = 1', 'fx'])
    press(inEditor, CMD_F)
    h.current.toggleRegex()
    press({ tagName: 'INPUT' }, { key: 'Escape' })
    h.current.close()
    eng.selected = 'f(x)'
    press(inEditor, CMD_F)
    await flush()
    expect(h.current.regex).toBe(true)
    expect(h.current.query).toBe('f\\(x\\)')
    expect([h.current.current, h.current.total]).toEqual([0, 1])
  })

  it('上一次找的字和选项所有 Markdown 编辑器共用：开着的另一个编辑器（另一个标签）里按 ⌘F 也接着用', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
    const { findMatches } = await load('components/workspace/findReplace')
    const engines = new Map<unknown, { search: ReturnType<typeof vi.fn> } & Record<string, unknown>>()
    const fake = (doc: string[]) => ({
      search: vi.fn((re: RegExp) => findMatches(doc, re)),
      paint: vi.fn(),
      pulse: vi.fn(),
      clear: vi.fn(),
      space: vi.fn(),
      caret: vi.fn(() => null),
      selectedText: vi.fn(() => null),
      focusEditor: vi.fn(),
      replace: vi.fn(),
      undo: vi.fn(),
      onChange: () => () => {},
      visible: vi.fn(() => true),
      destroy: vi.fn()
    })
    vi.doMock(R + 'components/workspace/vditorFind', () => ({ createVditorFind: vi.fn((host: unknown) => engines.get(host)) }))
    const { useFindReplace } = await load('hooks/useFindReplace')
    const editorA = { name: 'A text' }
    const editorB = { name: 'B text' }
    const hostOf = (inside: unknown) => ({ current: { contains: (t: unknown) => t === inside, ownerDocument: { body: {} }, getBoundingClientRect: () => ({ top: 0 }) } })
    const hostA = hostOf(editorA)
    const hostB = hostOf(editorB)
    engines.set(hostA.current, fake(['foo']))
    engines.set(hostB.current, fake(['foo bar', 'Foo']))
    const vditor = {}
    // 两个标签的编辑器都挂着（同一个组件里调两次，和两个 MarkdownEditor 一样各管各的）
    const h = rt.mount(() => [useFindReplace(hostA, vditor, 'a1/a.md'), useFindReplace(hostB, vditor, 'a1/b.md')])
    await flush()
    const win = (globalThis as unknown as { window: { addEventListener: ReturnType<typeof vi.fn> } }).window
    const listeners = win.addEventListener.mock.calls.filter((c) => c[0] === 'keydown').map((c) => c[1] as (e: unknown) => void)
    const press = (target: unknown) => {
      const e = { ...CMD_F, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, keyCode: 0, target, preventDefault: vi.fn(), stopPropagation: vi.fn() }
      listeners.forEach((l) => l(e))
    }
    press(editorA)
    h.current[0].setQuery('foo')
    h.current[0].toggleCase()
    await settle()
    expect(h.current[0].total).toBe(1)
    press(editorB)
    await flush()
    expect(h.current[1].query).toBe('foo')
    expect(h.current[1].caseSensitive).toBe(true)
    expect(h.current[1].total).toBe(1)
  })

  it('文件重新载入（编辑器换了 key 重建）：开着的查找栏交给新的编辑器，在新内容里重新找；关着的不打开', async () => {
    const { h, press, inEditor } = await setup(['a'], 'a1/same.md')
    press(inEditor, CMD_F)
    h.current.setQuery('a')
    await settle()
    h.current.toggleReplace()
    // 先拿到 hook（await 之间旧编辑器交出的查找栏会过期）：卸载后马上挂上同一个文件的新编辑器（同一次渲染里）
    const { useFindReplace } = await load('hooks/useFindReplace')
    h.unmount()
    const host = { current: { contains: () => false, ownerDocument: { body: {} }, getBoundingClientRect: () => ({ top: 0 }) } }
    const vditor = {}
    const next = rt.mount(() => useFindReplace(host, vditor, 'a1/same.md'))
    await flush()
    expect(next.current.open).toBe(true)
    expect(next.current.replaceOpen).toBe(true)
    expect(next.current.query).toBe('a')
    expect(next.current.total).toBe(1)
    next.unmount()
    await sleep(10)
    const later = rt.mount(() => useFindReplace(host, vditor, 'a1/same.md'))
    await flush()
    expect(later.current.open).toBe(false)
  })

  /** 动画开着（没有「减少动态效果」）：useOpenMotion 读 tokens.css 的时长（假的样式都是 200ms） */
  const motionOn = (): void => {
    Object.assign((globalThis as unknown as { window: object }).window, { matchMedia: () => ({ matches: false }) })
    vi.stubGlobal('document', { documentElement: {} })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '200ms' }))
  }

  it('动画：关着时 ⌥⌘F，查找栏滑进来、替换那一行跟着出来（自己不展开）；查找栏还在打开时 ⌥⌘F，替换那一行自己展开', async () => {
    motionOn()
    const fresh = await setup(['a'])
    fresh.press(fresh.inEditor, { ...CMD_F, altKey: true })
    await flush()
    expect(fresh.h.current.barMotion).toMatchObject({ shown: true, moving: true })
    expect(fresh.h.current.replaceMotion).toMatchObject({ shown: true, moving: false })
    fresh.h.unmount()
    // 另一个文件（同一个文件会接上刚卸载的那个开着的查找栏）
    const { h, press, inEditor } = await setup(['a'], 'a1/other.md')
    press(inEditor, CMD_F)
    await flush()
    expect(h.current.barMotion.moving).toBe(true)
    press(inEditor, { ...CMD_F, altKey: true })
    await flush()
    expect(h.current.replaceMotion).toMatchObject({ shown: true, moving: true })
  })

  it('动画：文件重新载入时接过来的查找栏直接开着，不重放打开的动画；之后关上照样有动画', async () => {
    motionOn()
    const { h, press, inEditor } = await setup(['a'], 'a1/again.md')
    press(inEditor, { ...CMD_F, altKey: true })
    await flush()
    const { useFindReplace } = await load('hooks/useFindReplace')
    h.unmount()
    const host = { current: { contains: () => false, ownerDocument: { body: {} }, getBoundingClientRect: () => ({ top: 0 }) } }
    const next = rt.mount(() => useFindReplace(host, {}, 'a1/again.md'))
    await flush()
    expect(next.current.barMotion).toMatchObject({ shown: true, moving: false })
    expect(next.current.replaceMotion).toMatchObject({ shown: true, moving: false })
    next.current.close()
    await flush()
    expect(next.current.barMotion).toMatchObject({ shown: true, moving: true })
    next.unmount()
  })

  it('每次全部替换都重新显示「已替换 n 处」：处数一样时 noticeId 也换一个（查找栏据此再淡入一次）', async () => {
    const { h, press, inEditor } = await setup(['apple apple'])
    press(inEditor, { ...CMD_F, altKey: true })
    h.current.setQuery('apple')
    await settle()
    h.current.setReplacement('Apple')
    h.current.replaceAll()
    await flush()
    const first = h.current.noticeId
    // 不区分大小写：换成的 Apple 还是 2 处
    h.current.replaceAll()
    await flush()
    expect(h.current.notice).toBe('已替换 2 处')
    expect(h.current.noticeId).not.toBe(first)
  })
})
