// 只读查看同学文件的 hook（useClassmateViewer）：换了文件、关了弹窗时告诉主进程不用再读 / 下载了，被中断的那次也不显示错误。
// 用一个极简的 hooks 运行时代替 React（只有 useState / useEffect），api 换成假的
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Cell {
  state?: unknown
  setState?: (v: unknown) => void
  deps?: readonly unknown[]
  cleanup?: unknown
}

/** 状态更新后在微任务里重新渲染；effect 在渲染后按声明顺序执行 */
function createHookRuntime() {
  const cells: Cell[] = []
  let index = 0
  let effects: (() => void)[] = []
  let rerender: (() => void) | null = null
  let scheduled = false
  const next = (): Cell => (cells[index++] ??= {})
  const same = (a?: readonly unknown[], b?: readonly unknown[]): boolean => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
  const react = {
    useState(init: unknown) {
      const c = next()
      if (!c.setState) {
        c.state = typeof init === 'function' ? (init as () => unknown)() : init
        c.setState = (v) => {
          const s = typeof v === 'function' ? (v as (prev: unknown) => unknown)(c.state) : v
          if (Object.is(s, c.state)) return
          c.state = s
          if (scheduled || !rerender) return
          scheduled = true
          queueMicrotask(() => {
            scheduled = false
            rerender?.()
          })
        }
      }
      return [c.state, c.setState]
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
  function mount<T>(hook: () => T): { readonly current: T; rerender(): void } {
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
      rerender: render
    }
  }
  return { react, mount }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

/** 一直等着、由测试决定结果的调用 */
function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (err: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const R = '../src/renderer/src/'
/** 动态导入渲染层模块（路径不是字面量：渲染层文件不属于 tsconfig.node.json 的类型检查范围） */
const load = async (path: string): Promise<any> => import(R + path)

let rt: ReturnType<typeof createHookRuntime>
let classmates: Record<'files' | 'read' | 'prepare' | 'cancel', ReturnType<typeof vi.fn>>

beforeEach(() => {
  vi.resetModules()
  rt = createHookRuntime()
  classmates = { files: vi.fn(), read: vi.fn(), prepare: vi.fn(), cancel: vi.fn(async () => {}) }
  vi.doMock('react', () => rt.react)
  vi.doMock(R + 'lib/api', () => ({ api: { classmates } }))
})

afterEach(() => {
  for (const m of ['react', R + 'lib/api']) vi.doUnmock(m)
})

describe('useClassmateViewer', () => {
  it('换了文件、关了弹窗：告诉主进程不用再读 / 下载上一个文件；被中断的那次不显示错误', async () => {
    const { useClassmateViewer } = await load('hooks/useClassmateViewer')
    classmates.files.mockResolvedValue({
      login: 'alice',
      dir: 'hw1',
      repo: 'alice/2026-PHY1',
      branch: 'main',
      webUrl: 'https://github.com/alice/2026-PHY1/tree/main/hw1',
      exists: true,
      truncated: false,
      files: [
        { path: 'hw1/answer.md', size: 10, changed: true },
        { path: 'hw1/fig.png', size: 10, changed: true }
      ]
    })
    const reads = [deferred<unknown>(), deferred<unknown>()]
    classmates.read.mockReturnValueOnce(reads[0].promise).mockReturnValueOnce(reads[1].promise)
    classmates.prepare.mockReturnValue(deferred<unknown>().promise)
    let target: { courseId: string; dir: string } | null = { courseId: 'c1', dir: 'hw1' }
    const h = rt.mount(() => useClassmateViewer(target))
    h.current.select('alice')
    await flush()
    expect(classmates.read).toHaveBeenCalledWith('c1', 'alice', 'hw1/answer.md')
    expect(classmates.cancel).not.toHaveBeenCalled()

    // 还在读 answer.md 时打开图片
    h.current.open('hw1/fig.png')
    await flush()
    expect(classmates.cancel).toHaveBeenLastCalledWith('c1', 'alice', 'hw1/answer.md')
    expect(classmates.prepare).toHaveBeenCalledWith('c1', 'alice', 'hw1/fig.png')

    // 又回到 answer.md：上一次读被中断的结果（「已取消」）不显示，只用这一次的
    h.current.open('hw1/answer.md')
    await flush()
    expect(classmates.cancel).toHaveBeenLastCalledWith('c1', 'alice', 'hw1/fig.png')
    reads[0].reject(new Error('已取消'))
    await flush()
    expect(h.current.content).toEqual({ loading: true })
    reads[1].resolve({ kind: 'text', content: '# 答案' })
    await flush()
    expect(h.current.content).toEqual({ loading: false, data: { kind: 'text', content: '# 答案' } })

    // 关掉弹窗：已经读完的也说一声（主进程那边没有要放手的，什么都不做）
    target = null
    h.rerender()
    await flush()
    expect(classmates.cancel).toHaveBeenLastCalledWith('c1', 'alice', 'hw1/answer.md')
    expect(classmates.cancel).toHaveBeenCalledTimes(3)
  })
})
