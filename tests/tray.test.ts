// 菜单栏图标和 Dock 角标（macOS）：数字、菜单、设置开关、什么时候重算；测试模式只记在 globalThis.__ssTray
import { inflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssignmentInfo } from '@shared/types'
import type { UpcomingSource } from '../src/main/core/upcoming'
import { updateMenuBar } from '../src/main/core/upcoming'
import { createDeadlineTray, type DeadlineTray, type FakeTrayState, type TrayOpenTarget } from '../src/main/tray'
import { TRAY_ICON_1X, TRAY_ICON_2X } from '../src/main/trayIcon'
import { makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const e = vi.hoisted(() => {
  type Handler = () => void
  class FakeImage {
    reps: unknown[] = []
    template = false
    constructor(public url: string) {}
    addRepresentation(rep: unknown): void {
      this.reps.push(rep)
    }
    setTemplateImage(v: boolean): void {
      this.template = v
    }
  }
  class FakeTray {
    static all: FakeTray[] = []
    title = ''
    tooltip = ''
    destroyed = false
    popped: { items: { label?: string; type?: string; enabled?: boolean; click?: () => void }[] }[] = []
    handlers = new Map<string, Handler>()
    setIgnoreDoubleClickEvents = vi.fn()
    constructor(public image: FakeImage) {
      FakeTray.all.push(this)
    }
    on(event: string, fn: Handler): void {
      this.handlers.set(event, fn)
    }
    popUpContextMenu(menu: FakeTray['popped'][number]): void {
      this.popped.push(menu)
    }
    setTitle(title: string): void {
      this.title = title
    }
    getTitle(): string {
      return this.title
    }
    setToolTip(tip: string): void {
      this.tooltip = tip
    }
    destroy(): void {
      this.destroyed = true
    }
  }
  return { FakeImage, FakeTray, setBadge: vi.fn(), focus: vi.fn() }
})

vi.mock('electron', () => ({
  app: { dock: { setBadge: (t: string) => e.setBadge(t) }, focus: (o: unknown) => e.focus(o) },
  Tray: e.FakeTray,
  Menu: { buildFromTemplate: (items: unknown[]) => ({ items }) },
  nativeImage: { createFromDataURL: (url: string) => new e.FakeImage(url) }
}))

const ID = 'student__2026-TEST'
const H = 3600e3
const NOW = Date.parse('2026-10-20T12:00:00+08:00')

function item(dir: string, deadline: number, patch: Partial<AssignmentInfo> = {}): AssignmentInfo {
  return {
    key: `${ID}/${dir}`,
    courseId: ID,
    courseName: '2026-TEST',
    dir,
    title: `作业 ${dir}`,
    summary: null,
    requirements: [],
    deadline: new Date(deadline).toISOString(),
    deadlineText: null,
    deadlineSource: 'manual',
    isAssignment: true,
    hidden: false,
    archived: false,
    publishedAt: null,
    updatedAt: null,
    status: 'not_submitted',
    lastSubmittedAt: null,
    changedFiles: 0,
    category: 'ongoing',
    extraction: 'skipped',
    override: {},
    time: { aiMinutes: null, aiBasis: null, ai: 'skipped', manualMinutes: null, spentMs: 0 },
    ...patch
  }
}

let root: string
let ctx: TestContext
let assignments: AssignmentInfo[]
let load: ReturnType<typeof vi.fn<() => Promise<UpcomingSource>>>
let open: ReturnType<typeof vi.fn<(target: TrayOpenTarget) => void>>
let refresh: ReturnType<typeof vi.fn<() => void>>
let quit: ReturnType<typeof vi.fn<() => void>>
let tray: DeadlineTray | null

const fakeState = (): FakeTrayState => (globalThis as { __ssTray?: FakeTrayState }).__ssTray!
const labels = (items: { label?: string; type?: string }[]): string[] => items.map((i) => (i.type === 'separator' ? '---' : i.label!))

function make(fake: boolean): DeadlineTray {
  tray = createDeadlineTray({ ctx, fake, open, refresh, quit, load })
  return tray
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  root = makeTempDir('tray-')
  ctx = testContext(root)
  assignments = [item('a', NOW + 2 * H), item('b', NOW + 30 * H), item('c', NOW + H, { status: 'submitted', lastSubmittedAt: new Date(NOW - H).toISOString() })]
  load = vi.fn(async () => ({ assignments, manual: [], courseName: () => undefined }))
  open = vi.fn()
  refresh = vi.fn()
  quit = vi.fn()
  e.FakeTray.all = []
  e.setBadge.mockClear()
  e.focus.mockClear()
  tray = null
})

afterEach(() => {
  tray?.stop()
  delete (globalThis as { __ssTray?: unknown }).__ssTray
  vi.useRealTimers()
  removeDir(root)
})

describe.runIf(process.platform === 'darwin')('菜单栏图标（macOS）', () => {
  it('测试模式：不建真的图标、不改 Dock，数字和菜单记在 __ssTray；点菜单项打开作业、打开应用、刷新、退出', async () => {
    make(true).start()
    await vi.advanceTimersByTimeAsync(0)
    expect(e.FakeTray.all).toHaveLength(0)
    expect(e.setBadge).not.toHaveBeenCalled()
    const s = fakeState()
    expect(s).toMatchObject({ tray: true, title: '1', badge: '1', tooltip: 'SpringSense Homework：24 小时内有 1 个作业截止' })
    const menu = s.menu()
    expect(labels(menu)).toEqual(['作业 a · 2026-TEST · 还有 2 小时', '作业 b · 2026-TEST · 还有 1 天 6 小时', '---', '打开 SpringSense Homework', '立即刷新', '退出'])
    menu[0].click!({} as never, undefined, {} as never)
    expect(open).toHaveBeenLastCalledWith({ open: { courseId: ID, dir: 'a' } })
    menu[3].click!({} as never, undefined, {} as never)
    expect(open).toHaveBeenLastCalledWith({})
    menu[4].click!({} as never, undefined, {} as never)
    expect(refresh).toHaveBeenCalledTimes(1)
    menu[5].click!({} as never, undefined, {} as never)
    expect(quit).toHaveBeenCalledTimes(1)
    // 测试模式不抢前台
    expect(e.focus).not.toHaveBeenCalled()
  })

  it('剩余时间每次点开都是新的；0 个时没有数字，菜单里说没有', async () => {
    make(true).start()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(30 * 60e3)
    expect(labels(fakeState().menu())[0]).toBe('作业 a · 2026-TEST · 还有 1 小时 30 分钟')
    assignments = []
    await fakeState().update()
    expect(fakeState()).toMatchObject({ tray: true, title: '', badge: '', tooltip: 'SpringSense Homework' })
    expect(fakeState().menu()[0]).toMatchObject({ label: '最近没有要交的作业', enabled: false })
  })

  it('真的图标：模板图（1x、2x），标题是数字，点了现建菜单弹出；点作业时切到前台；Dock 角标同一个数', async () => {
    make(false).start()
    await vi.advanceTimersByTimeAsync(0)
    expect(e.FakeTray.all).toHaveLength(1)
    const t = e.FakeTray.all[0]
    expect(t.image.url).toMatch(/^data:image\/png;base64,/)
    expect(t.image.reps).toEqual([{ scaleFactor: 2, dataURL: expect.stringMatching(/^data:image\/png;base64,/) }])
    expect(t.image.template).toBe(true)
    expect(t.title).toBe('1')
    expect(e.setBadge).toHaveBeenLastCalledWith('1')
    expect((globalThis as { __ssTray?: unknown }).__ssTray).toBeUndefined()
    t.handlers.get('click')!()
    expect(labels(t.popped[0].items)[0]).toBe('作业 a · 2026-TEST · 还有 2 小时')
    t.popped[0].items[0].click!()
    expect(e.focus).toHaveBeenCalledWith({ steal: true })
    expect(open).toHaveBeenLastCalledWith({ open: { courseId: ID, dir: 'a' } })
    t.handlers.get('right-click')!()
    expect(t.popped).toHaveLength(2)
    // 退出：清掉角标，菜单栏图标不自己拿掉（自己拿掉的话 macOS 会忘掉用户拖好的位置，进程退出时它自己就没了）；之后不再重算
    tray!.stop()
    expect(t.destroyed).toBe(false)
    expect(e.setBadge).toHaveBeenLastCalledWith('')
    const titles = t.title
    await vi.advanceTimersByTimeAsync(24 * 3600e3)
    expect(t.title).toBe(titles)
    expect(e.FakeTray.all).toHaveLength(1)
  })

  it('设置：关掉菜单栏图标就去掉（角标还在），关掉角标就清掉；再打开都回来；都关了不扫描', async () => {
    make(false).start()
    await vi.advanceTimersByTimeAsync(0)
    const first = e.FakeTray.all[0]
    updateMenuBar(ctx, { tray: false })
    expect(first.destroyed).toBe(true)
    expect(e.setBadge).toHaveBeenLastCalledWith('1')
    updateMenuBar(ctx, { dockBadge: false })
    expect(e.setBadge).toHaveBeenLastCalledWith('')
    const loads = load.mock.calls.length
    await vi.advanceTimersByTimeAsync(20 * 60e3)
    expect(load.mock.calls.length).toBe(loads)

    updateMenuBar(ctx, { tray: true, dockBadge: true })
    await vi.advanceTimersByTimeAsync(1000)
    expect(e.FakeTray.all).toHaveLength(2)
    expect(e.FakeTray.all[1].title).toBe('1')
    expect(e.setBadge).toHaveBeenLastCalledWith('1')
  })

  it('一串作业变化合并成一次重算；刷新结束、醒来时很快重算；到了截止时间（最多隔 15 分钟）也重算', async () => {
    make(true).start()
    await vi.advanceTimersByTimeAsync(0)
    expect(load).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 5; i++) {
      tray!.onEvent({ type: 'assignments-changed' })
      await vi.advanceTimersByTimeAsync(1000)
    }
    // 第一次变化后 5 秒算了一次（之后的变化不往后推，都算在这一次里）
    expect(load).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5000)
    expect(load).toHaveBeenCalledTimes(2)

    tray!.onEvent({ type: 'refresh-state', state: { running: true, lastAt: null } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(load).toHaveBeenCalledTimes(2)
    tray!.onEvent({ type: 'refresh-state', state: { running: false, lastAt: null } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(load).toHaveBeenCalledTimes(3)
    tray!.resumed()
    await vi.advanceTimersByTimeAsync(1000)
    expect(load).toHaveBeenCalledTimes(4)

    // 没有变化：15 分钟后再算一次；作业 a 截止后数字变成 0
    await vi.advanceTimersByTimeAsync(15 * 60e3)
    expect(load).toHaveBeenCalledTimes(5)
    expect(fakeState().title).toBe('1')
    await vi.advanceTimersByTimeAsync(2 * H)
    expect(fakeState().title).toBe('')
  })
})

describe('别的系统', () => {
  it('不是 macOS：什么都不做', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      make(false).start()
      await vi.advanceTimersByTimeAsync(20 * 60e3)
      expect(e.FakeTray.all).toHaveLength(0)
      expect(e.setBadge).not.toHaveBeenCalled()
      expect(load).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })
})

/** 解 8 位 RGBA、不隔行的 PNG（菜单栏图标就是这种），返回宽高和像素 */
function decodePng(dataUrl: string): { width: number; height: number; px: Uint8Array } {
  const buf = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64')
  expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  expect([buf[24], buf[25], buf[28]]).toEqual([8, 6, 0]) // 8 位、RGBA、不隔行
  const idat: Buffer[] = []
  for (let p = 8; p < buf.length; p += 12 + buf.readUInt32BE(p)) {
    if (buf.toString('latin1', p + 4, p + 8) === 'IDAT') idat.push(buf.subarray(p + 8, p + 8 + buf.readUInt32BE(p)))
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * 4
  const px = new Uint8Array(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? px[y * stride + x - 4] : 0
      const b = y > 0 ? px[(y - 1) * stride + x] : 0
      const c = x >= 4 && y > 0 ? px[(y - 1) * stride + x - 4] : 0
      const p = a + b - c
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c
      const pred = [0, a, b, (a + b) >> 1, paeth][filter]
      px[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + pred) & 255
    }
  }
  return { width, height, px }
}

describe('菜单栏图标的图稿', () => {
  it.each([
    { url: TRAY_ICON_1X, size: 16, margin: 1 },
    { url: TRAY_ICON_2X, size: 32, margin: 2 }
  ])('$size 像素：只用黑色和透明度，四周留空', ({ url, size, margin }) => {
    const { width, height, px } = decodePng(url)
    expect([width, height]).toEqual([size, size])
    let ink = 0
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4
        expect([px[i], px[i + 1], px[i + 2]]).toEqual([0, 0, 0])
        if (px[i + 3]) ink++
        if (x < margin || y < margin || x >= size - margin || y >= size - margin) expect(px[i + 3]).toBe(0)
      }
    }
    expect(ink).toBeGreaterThan(size * 2)
  })
})
