// AI 一键订正的 hooks（useAiFix、useAiCheck）：同一个没打开的文件的几处很快地接连点「应用」，一处一处来，都改上了（后一处在前一处写完、预览重新读完之后才读）；
// 一键订正进行中不能开始 AI 检查（AI 检查页的「开始检查」、提交面板里的「AI 检查」都不行）。
// 项目没有 DOM 测试环境：React 换成只有 useRef / useCallback 的假的（每次调用 hook 算一次渲染），store 是真的、hook 直接读它现在的状态；api、反馈换成假的
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FixChange } from '../../src/renderer/src/store/aiFix'

const R = '../../src/renderer/src/'
const KEY = 'c1/a1'

let disk: Record<string, string>
let order: string[]
let api: {
  files: Record<'read' | 'write', ReturnType<typeof vi.fn>>
  assignments: Record<'check' | 'checkPreview' | 'cancelCheck' | 'fix' | 'cancelFix', ReturnType<typeof vi.fn>>
}

beforeEach(() => {
  vi.resetModules()
  disk = { 'a1/answer.md': '一。二。三。' }
  order = []
  api = {
    files: {
      read: vi.fn(async (_courseId: string, path: string) => {
        order.push('读')
        return { kind: 'text', content: disk[path] }
      }),
      // 写要等一会儿（主进程里排队等工作区锁）
      write: vi.fn(async (_courseId: string, path: string, content: string) => {
        await new Promise((r) => setTimeout(r, 20))
        disk[path] = content
        order.push('写')
      })
    },
    assignments: {
      check: vi.fn(async () => ({ verdict: 'ready', summary: '', checklist: [], suggestions: [] })),
      checkPreview: vi.fn(async () => ({ hasKey: true, needsConsent: false, files: [] })),
      cancelCheck: vi.fn(async () => {}),
      fix: vi.fn(),
      cancelFix: vi.fn(async () => {})
    }
  }
  vi.doMock('react', () => ({ useRef: (v: unknown) => ({ current: v }), useCallback: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn() }))
  vi.doMock(R + 'lib/api', () => ({ api, ApiError: class extends Error {} }))
  vi.doMock(R + 'lib/feedback', () => ({ useFeedback: () => ({ error: vi.fn() }) }))
  // 真的 store，只是 hook 换成直接读它现在的状态（测试里的 React 没有 useSyncExternalStore）
  for (const [path, name] of [
    ['store/aiFix', 'useAiFix'],
    ['store/aiCheck', 'useAiCheck']
  ])
    vi.doMock(R + path, async (importOriginal) => {
      const real = (await importOriginal()) as Record<string, { getState(): unknown }>
      const store = real[name]
      return { ...real, [name]: Object.assign((sel: (s: unknown) => unknown) => sel(store.getState()), store) }
    })
})

/** 动态导入渲染层模块（每个测试一份新的，store 也是新的） */
const load = async (path: string): Promise<any> => import(R + path)

const change = (id: string, find: string, text: string): FixChange => ({
  id,
  file: 'a1/answer.md',
  find,
  replace: text,
  text,
  reason: '',
  before: '',
  after: '',
  status: 'pending',
  error: null,
  inEditor: false
})

describe('useAiFix：同一个文件的几处一处一处来', () => {
  it('文件没打开，接连点三处「应用」：都改上了，后一处在前一处写完、预览重新读完之后才读；状态都是「应用了」', async () => {
    const { useAiFix } = await load('hooks/useAiFix')
    const store = (await load('store/aiFix')).useAiFix
    store.setState({ entries: { [KEY]: { running: false, result: { skipped: 0, files: [], usedCheck: false, provider: '', fixedAt: '' }, changes: [change('1.1', '一。', '1。'), change('1.2', '二。', '2。'), change('1.3', '三。', '3。')], error: null } } })
    const onWritten = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10))
      order.push('预览重新读')
    })
    const fix = useAiFix(KEY, { courseId: 'c1', applyInEditor: () => 'closed', onWritten, unsaved: () => false })
    await Promise.all([fix.apply('1.1'), fix.apply('1.2'), fix.apply('1.3')])
    expect(disk['a1/answer.md']).toBe('1。2。3。')
    expect(order).toEqual(['读', '写', '预览重新读', '读', '写', '预览重新读', '读', '写', '预览重新读'])
    expect(store.getState().entries[KEY].changes.map((c: FixChange) => c.status)).toEqual(['applied', 'applied', 'applied'])
    expect(onWritten).toHaveBeenCalledTimes(3)
  })

  it('「还没保存」只算那个文件现在还没保存的', async () => {
    const { useAiFix } = await load('hooks/useAiFix')
    const store = (await load('store/aiFix')).useAiFix
    const applied = { ...change('1.1', '一。', '1。'), status: 'applied' as const, inEditor: true }
    store.setState({ entries: { [KEY]: { running: false, result: null, changes: [applied], error: null } } })
    const opts = { courseId: 'c1', applyInEditor: () => 'closed' as const }
    expect(useAiFix(KEY, { ...opts, unsaved: () => true }).counts.inEditor).toBe(1)
    expect(useAiFix(KEY, { ...opts, unsaved: () => false }).counts.inEditor).toBe(0)
  })
})

describe('useAiCheck：一键订正进行中不开始检查', () => {
  it('「开始检查」和提交面板里的「AI 检查」（quickStart）都不发请求；订正完了才可以', async () => {
    const { useAiCheck } = await load('hooks/useAiCheck')
    const fixStore = (await load('store/aiFix')).useAiFix
    fixStore.setState({ entries: { [KEY]: { running: true, result: null, changes: [], error: null } } })
    const check = useAiCheck(KEY)
    await check.start(false)
    await check.quickStart()
    expect(api.assignments.check).not.toHaveBeenCalled()
    expect(api.assignments.checkPreview).not.toHaveBeenCalled()

    fixStore.setState({ entries: { [KEY]: { running: false, result: null, changes: [], error: null } } })
    await check.quickStart()
    expect(api.assignments.check).toHaveBeenCalledTimes(1)
  })
})
