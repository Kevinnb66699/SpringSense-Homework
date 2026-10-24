// 定时自动刷新（src/main/core/autoRefresh.ts）：用假定时器，不真等
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeAutoRefreshMinutes } from '@shared/autoRefresh'
import type { AutoRefreshState, AutoRefreshWait, SyncResult } from '@shared/types'
import { createSettingsApi } from '../src/main/api/settings'
import { extractionFailures } from '../src/main/core/assignments'
import { autoRefreshMinutes, autoRefreshState, createAutoRefresh, updateAutoRefreshMinutes, type AutoRefresh } from '../src/main/core/autoRefresh'
import { setBusy, type AppContext } from '../src/main/core/context'
import { ConfigStore } from '../src/main/core/config'
import { refreshAll } from '../src/main/core/refresh'
import { makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const MIN = 60_000
const T0 = new Date('2026-10-23T10:00:00+08:00').getTime()

let root = ''
let ctx: TestContext
let stop: (() => void) | null = null
/** 每次刷新的开始时间（相对 T0 的分钟数） */
let runs: number[] = []

const okSync = async (_ctx: AppContext, courseId: string): Promise<SyncResult> => ({ courseId, ok: true, newCommits: 0 })
const minutesSinceT0 = (): number => (Date.now() - T0) / MIN
/** 走真正的 refreshAll（去重、更新上次刷新时间、结束时通知），同步换成桩 */
const realRefresh = async (): Promise<unknown> => {
  runs.push(minutesSinceT0())
  return refreshAll(ctx, okSync)
}
const nextIn = (auto: AutoRefresh): number | null => {
  const at = auto.getState().nextAt
  return at === null ? null : (Date.parse(at) - Date.now()) / MIN
}
const autoEvents = (): AutoRefreshState[] => ctx.events.flatMap((e) => (e.type === 'auto-refresh-state' ? [e.state] : []))

function startAuto(opts: { waitReason?: () => AutoRefreshWait | null; refresh?: () => Promise<unknown> } = {}): AutoRefresh {
  const auto = createAutoRefresh({ ctx, refresh: opts.refresh ?? realRefresh, waitReason: opts.waitReason })
  stop = auto.start()
  return auto
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  root = makeTempDir('auto-refresh-')
  ctx = testContext(root)
  runs = []
})

afterEach(() => {
  stop?.()
  stop = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  removeDir(root)
})

describe('定时自动刷新', () => {
  it('默认每 30 分钟：从启动算起到点刷新，之后从每次刷新结束算起；始终只有一个定时器', async () => {
    const auto = startAuto()
    expect(auto.getState()).toEqual({ minutes: 30, nextAt: new Date(T0 + 30 * MIN).toISOString() })
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(30 * MIN - 1)
    expect(runs).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(runs).toEqual([30])
    expect(ctx.runtime.refresh.lastAt).toBe(new Date(T0 + 30 * MIN).toISOString())
    expect(nextIn(auto)).toBe(30)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(90 * MIN)
    expect(runs).toEqual([30, 60, 90, 120])
    expect(vi.getTimerCount()).toBe(1)
  })

  it('本次启动之前的刷新按启动时间算（打开窗口时会刷新），不会一启动就再刷新', async () => {
    ctx.runtime.refresh = { running: false, lastAt: new Date(T0 - 5 * 3600e3).toISOString() }
    const auto = startAuto()
    expect(nextIn(auto)).toBe(30)
    // 打开窗口时的刷新（不是定时器发起的）结束后，从它算起
    await vi.advanceTimersByTimeAsync(2 * MIN)
    await refreshAll(ctx, okSync)
    expect(nextIn(auto)).toBe(30)
    await vi.advanceTimersByTimeAsync(31 * MIN)
    expect(runs).toEqual([32])
  })

  it('手动刷新也算：从它结束时重新算，不会紧接着再自动刷新', async () => {
    const auto = startAuto()
    await vi.advanceTimersByTimeAsync(20 * MIN)
    await refreshAll(ctx, okSync)
    expect(nextIn(auto)).toBe(30)
    await vi.advanceTimersByTimeAsync(29 * MIN)
    expect(runs).toEqual([])
    await vi.advanceTimersByTimeAsync(1 * MIN)
    expect(runs).toEqual([50])
  })

  it('正在刷新时不排定时器，结束后从那次刷新算起', async () => {
    let finish: () => void = () => {}
    const slowSync = (_ctx: AppContext, courseId: string): Promise<SyncResult> =>
      new Promise((r) => (finish = () => r({ courseId, ok: true, newCommits: 0 })))
    ctx.config.update((c) => {
      c.courses = [{ id: 'a', name: 'a', originUrl: '', protocol: 'https', owner: 'o', repo: 'a', upstreamUrl: null, upstreamSource: null, branch: 'main', upstreamBranch: 'main', localPath: join(root, 'a'), addedAt: '' }]
    })
    const auto = startAuto()
    await vi.advanceTimersByTimeAsync(10 * MIN)
    const p = refreshAll(ctx, slowSync)
    // 刷新进行中：间隔改了也不另排
    updateAutoRefreshMinutes(ctx, 15)
    expect(auto.getState()).toEqual({ minutes: 15, nextAt: null })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(5 * MIN)
    finish()
    await p
    expect(nextIn(auto)).toBe(15)
    expect(runs).toEqual([])
  })

  it('到点时有课程在同步 / 提交，或者现在不合适（离线、有没保存的修改）：过 1 分钟再看，不叠加定时器；界面上显示在等什么，时间不跟着往后挪', async () => {
    let wait: AutoRefreshWait | null = null
    const auto = startAuto({ waitReason: () => wait })
    const due = new Date(T0 + 30 * MIN).toISOString()
    const busy = setBusy(ctx, 'a', { phase: 'push', message: '正在推送到作业库' })
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(runs).toEqual([])
    expect(auto.getState()).toEqual({ minutes: 30, nextAt: due, waiting: 'busy' })
    expect(vi.getTimerCount()).toBe(1)
    const events = autoEvents().length
    await vi.advanceTimersByTimeAsync(3 * MIN)
    expect(runs).toEqual([])
    expect(vi.getTimerCount()).toBe(1)
    // 一直在等同一件事：不每分钟发一次事件（读屏软件也不会每分钟念一遍）
    expect(autoEvents()).toHaveLength(events)
    busy.release()
    wait = 'unsaved'
    await vi.advanceTimersByTimeAsync(1 * MIN)
    expect(runs).toEqual([])
    expect(auto.getState()).toEqual({ minutes: 30, nextAt: due, waiting: 'unsaved' })
    expect(autoEvents()).toHaveLength(events + 1)
    wait = 'offline'
    await vi.advanceTimersByTimeAsync(5 * MIN)
    expect(auto.getState()).toEqual({ minutes: 30, nextAt: due, waiting: 'offline' })
    expect(autoEvents()).toHaveLength(events + 2)
    wait = null
    await vi.advanceTimersByTimeAsync(1 * MIN)
    expect(runs).toEqual([40])
    expect(nextIn(auto)).toBe(30)
    expect(auto.getState().waiting).toBeUndefined()
  })

  it('改间隔马上生效，不用重启；关闭后不再刷新；已经超过新的间隔就马上刷新', async () => {
    const auto = startAuto()
    await vi.advanceTimersByTimeAsync(10 * MIN)
    await createSettingsApi(ctx).setAutoRefresh(60)
    expect(nextIn(auto)).toBe(50)
    expect(vi.getTimerCount()).toBe(1)
    expect((await createSettingsApi(ctx).setAutoRefresh(0)).autoRefreshMinutes).toBe(0)
    expect(auto.getState()).toEqual({ minutes: 0, nextAt: null })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(5 * 3600e3)
    expect(runs).toEqual([])
    // 上次刷新（启动时算起）已经过了 5 个多小时：改成每 15 分钟马上刷新
    updateAutoRefreshMinutes(ctx, 15)
    expect(nextIn(auto)).toBe(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(runs).toEqual([310])
    expect(nextIn(auto)).toBe(15)
    expect(JSON.parse(readFileSync(join(ctx.paths.userData, 'config.json'), 'utf8')).autoRefreshMinutes).toBe(15)
  })

  it('只接受可选的间隔', async () => {
    const api = createSettingsApi(ctx)
    for (const bad of [5, -1, 30.5, '30', null]) await expect(api.setAutoRefresh(bad as number)).rejects.toThrow('不支持这个刷新间隔')
    expect(ctx.config.get().autoRefreshMinutes).toBeUndefined()
    expect((await api.get()).autoRefreshMinutes).toBe(30)
  })

  it('电脑睡眠时停下；醒来后错过的那次等半分钟再补，没错过就照原来的时间', async () => {
    const auto = startAuto()
    await vi.advanceTimersByTimeAsync(10 * MIN)
    auto.suspend()
    expect(auto.getState().nextAt).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    // 睡了 5 分钟：还没到点，照原来的时间
    vi.setSystemTime(Date.now() + 5 * MIN)
    auto.resume()
    expect(nextIn(auto)).toBe(15)
    auto.suspend()
    // 睡了一整晚：定时器不走，墙上时间过去了
    vi.setSystemTime(Date.now() + 8 * 3600e3)
    auto.resume()
    expect(nextIn(auto)).toBe(0.5)
    await vi.advanceTimersByTimeAsync(0.5 * MIN - 1)
    expect(runs).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(runs).toHaveLength(1)
    expect(nextIn(auto)).toBe(30)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('没收到醒来的通知：改间隔、手动刷新照常重新排，不会从此不再自动刷新', async () => {
    const auto = startAuto()
    await vi.advanceTimersByTimeAsync(10 * MIN)
    auto.suspend()
    updateAutoRefreshMinutes(ctx, 15)
    expect(nextIn(auto)).toBe(5)
    await vi.advanceTimersByTimeAsync(5 * MIN)
    expect(runs).toEqual([15])
    auto.suspend()
    await vi.advanceTimersByTimeAsync(5 * 3600e3)
    expect(runs).toEqual([15])
    await refreshAll(ctx, okSync)
    expect(nextIn(auto)).toBe(15)
    await vi.advanceTimersByTimeAsync(15 * MIN)
    expect(runs).toEqual([15, 330])
    expect(vi.getTimerCount()).toBe(1)
  })

  it('定时刷新不重试上次 AI 提取失败的作业（不会每隔一段时间再发给 AI 一次）；打开窗口时的、手动的刷新照常重试', async () => {
    ctx.config.update((c) => {
      c.deepseek.apiKeyEnc = ctx.secrets.encrypt('sk-test')
    })
    extractionFailures(ctx).set('a/assignment-01', 'DeepSeek 账户余额不足')
    // 默认的刷新：真正的 refreshAll（没有课程，不用 git）
    const auto = createAutoRefresh({ ctx })
    stop = auto.start()
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(ctx.runtime.refresh.lastAt).toBe(new Date(T0 + 30 * MIN).toISOString())
    expect(extractionFailures(ctx).get('a/assignment-01')).toBe('DeepSeek 账户余额不足')
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(extractionFailures(ctx).size).toBe(1)
    await refreshAll(ctx)
    expect(extractionFailures(ctx).size).toBe(0)
  })

  it('刷新出错（没能更新上次刷新时间）也不会接连重试，等下一个间隔', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const auto = startAuto({
      refresh: async () => {
        runs.push(minutesSinceT0())
        throw new Error('写不了配置')
      }
    })
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(runs).toEqual([30])
    expect(error).toHaveBeenCalledWith('[auto refresh]', expect.any(Error))
    expect(nextIn(auto)).toBe(30)
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(runs).toEqual([30, 60])
  })

  it('停止后清掉定时器；状态变了才发事件', async () => {
    const auto = startAuto()
    expect(autoEvents()).toEqual([{ minutes: 30, nextAt: new Date(T0 + 30 * MIN).toISOString() }])
    auto.reschedule()
    expect(autoEvents()).toHaveLength(1)
    expect(autoRefreshState(ctx)).toBe(auto.getState())
    stop!()
    stop = null
    expect(vi.getTimerCount()).toBe(0)
    expect(auto.getState().nextAt).toBeNull()
    expect(autoEvents()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(3600e3)
    expect(runs).toEqual([])
  })
})

describe('自动刷新的设置', () => {
  it('没设置过、或者是不认识的值：按默认的 30 分钟', () => {
    expect(normalizeAutoRefreshMinutes(undefined)).toBe(30)
    expect(normalizeAutoRefreshMinutes('15')).toBe(30)
    expect(normalizeAutoRefreshMinutes(7)).toBe(30)
    expect(normalizeAutoRefreshMinutes(0)).toBe(0)
    expect(normalizeAutoRefreshMinutes(180)).toBe(180)
  })

  it('没有开定时刷新（测试时）也能读到间隔，下次时间为空', () => {
    const dir = makeTempDir('auto-refresh-off-')
    const other = testContext(dir)
    try {
      other.config.update((c) => {
        c.autoRefreshMinutes = 60
      })
      expect(autoRefreshMinutes(other)).toBe(60)
      expect(autoRefreshState(other)).toEqual({ minutes: 60, nextAt: null })
    } finally {
      removeDir(dir)
    }
  })

  it('配置文件里的值原样读回；不认识的值不影响别的设置', () => {
    const file = join(root, 'cfg', 'config.json')
    mkdirSync(join(root, 'cfg'), { recursive: true })
    writeFileSync(file, JSON.stringify({ version: 1, courses: [], autoRefreshMinutes: 'often', lastRefreshAt: '2026-10-23T01:00:00.000Z' }))
    const store = new ConfigStore(file)
    expect(store.get().lastRefreshAt).toBe('2026-10-23T01:00:00.000Z')
    expect(normalizeAutoRefreshMinutes(store.get().autoRefreshMinutes)).toBe(30)
    store.update((c) => {
      c.autoRefreshMinutes = 180
    })
    expect(new ConfigStore(file).get().autoRefreshMinutes).toBe(180)
  })
})
