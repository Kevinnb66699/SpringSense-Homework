// 菜单栏图标和 Dock 角标（只有 macOS）：图标旁边是 24 小时内截止、还没交的作业数（0 个时只有图标），Dock 图标上的角标是同一个数。
// 点图标时现建菜单（剩余时间每次都是新的）：最近截止的几个作业，点一个打开它（和点截止提醒的通知一样）；然后是打开应用、立即刷新、退出。
// 什么时候重算：启动后马上算一次；刷新结束、作业 / 课程 / 手动作业有变化（一串变化合并成一次）；到了下一个会变的时间（最多隔 15 分钟）；电脑醒来；改了设置。
// 关了窗口图标还在（macOS 上关窗口不退出），这时不会定时自动刷新（和以前一样），菜单里有「立即刷新」。
// 测试（SPRINGSENSE_FAKE_NOTIFICATIONS）：不建真的菜单栏图标、不改 Dock 角标（并行跑的 E2E 会往菜单栏里塞一堆图标），记在 globalThis.__ssTray 上。
import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions, type NativeImage } from 'electron'
import type { AppEvent } from '@shared/types'
import type { AppContext } from './core/context'
import { loadUpcomingSource, menuBarSettings, summarizeUpcoming, watchMenuBarSettings, type UpcomingSource, type UpcomingSummary } from './core/upcoming'
import { TRAY_ICON_1X, TRAY_ICON_2X } from './trayIcon'

const SOON_MS = 1_000
/** 作业有变化（保存文件、提交、改截止时间…）后多久重算；这期间再有变化不会往后推。只扫描本机的仓库，比截止提醒（30 秒）快，交完作业数字很快就变 */
const CHANGED_DELAY_MS = 5_000
/** 两次重算最多隔多久（电脑睡眠时计时器会停；醒来时另外会马上重算） */
const MAX_WAIT_MS = 15 * 60_000
/** 菜单里作业名最多显示这么多个字 */
const TITLE_MAX = 30

/** 点菜单项时打开什么：open = 课程里的作业；openBoard = 作业看板（手动添加的作业）；都没有 = 只是回到应用 */
export interface TrayOpenTarget {
  open?: { courseId: string; dir: string }
  openBoard?: boolean
}

export interface DeadlineTrayOptions {
  ctx: AppContext
  /** 回到应用并打开 target（窗口关了就新开一个） */
  open(target: TrayOpenTarget): void
  refresh(): void
  quit(): void
  /** 测试：不建真的图标、不改角标，记在 globalThis.__ssTray */
  fake?: boolean
  /** 算的材料；只供测试替换，默认扫描所有课程 */
  load?: () => Promise<UpcomingSource>
}

export interface DeadlineTray {
  /** 开始：马上算一次，之后按下一个会变的时间重算 */
  start(): void
  /** 退出应用：去掉图标和角标，不再重算 */
  stop(): void
  /** 主进程发出的每个事件都交给它：刷新结束、作业或课程有变化时重算 */
  onEvent(event: AppEvent): void
  /** 电脑从睡眠中醒来 */
  resumed(): void
  /** 马上重算一次（等它算完） */
  update(): Promise<void>
}

/** 测试模式下记在 globalThis.__ssTray 上的状态 */
export interface FakeTrayState {
  /** 菜单栏里有没有图标 */
  tray: boolean
  title: string
  tooltip: string
  badge: string
  /** 现建菜单（和点图标时一样），菜单项带 click */
  menu(): MenuItemConstructorOptions[]
  update(): Promise<void>
}

/** 模板图：1x 和 2x，系统按菜单栏的深浅色换颜色 */
function trayIcon(): NativeImage {
  const image = nativeImage.createFromDataURL(TRAY_ICON_1X)
  image.addRepresentation({ scaleFactor: 2, dataURL: TRAY_ICON_2X })
  image.setTemplateImage(true)
  return image
}

const clip = (s: string): string => (s.length > TITLE_MAX ? `${s.slice(0, TITLE_MAX - 1)}…` : s)

export function createDeadlineTray(opts: DeadlineTrayOptions): DeadlineTray {
  const { ctx, fake = false } = opts
  const load = opts.load ?? (() => loadUpcomingSource(ctx))
  let source: UpcomingSource | null = null
  let tray: Tray | null = null
  let badge = ''
  let timer: ReturnType<typeof setTimeout> | null = null
  let timerAt = Infinity
  let stopped = true
  let running: Promise<void> | null = null
  let again = false

  const go = (target: TrayOpenTarget): void => {
    // 点菜单栏的菜单不会让应用到前台：主动切过来，窗口才会在最前面
    if (!fake) app.focus({ steal: true })
    opts.open(target)
  }

  const template = (s: UpcomingSummary | null): MenuItemConstructorOptions[] => [
    ...(!s
      ? [{ label: '正在读取作业…', enabled: false }]
      : s.entries.length
        ? s.entries.map((e) => ({
            label: [clip(e.title), e.course, `还有 ${e.left}`].filter(Boolean).join(' · '),
            click: () => go(e.open ? { open: e.open } : { openBoard: true })
          }))
        : [{ label: '最近没有要交的作业', enabled: false }]),
    { type: 'separator' },
    { label: '打开 SpringSense Homework', click: () => go({}) },
    { label: '立即刷新', click: () => opts.refresh() },
    { label: '退出', click: () => opts.quit() }
  ]

  const fakeState: FakeTrayState | null = fake
    ? { tray: false, title: '', tooltip: '', badge: '', menu: () => template(render()), update: () => run() }
    : null
  if (fakeState) (globalThis as { __ssTray?: FakeTrayState }).__ssTray = fakeState

  const showTray = (view: { title: string; tooltip: string } | null): void => {
    if (fakeState) {
      Object.assign(fakeState, { tray: !!view, title: view?.title ?? '', tooltip: view?.tooltip ?? '' })
      return
    }
    if (!view) {
      tray?.destroy()
      tray = null
      return
    }
    if (!tray) {
      // 建不出来（不该发生）也不影响应用别的部分
      try {
        const t = new Tray(trayIcon())
        t.setIgnoreDoubleClickEvents(true)
        // 不设固定的菜单：每次点开时现建，剩余时间是新的
        const pop = (): void => t.popUpContextMenu(Menu.buildFromTemplate(template(render())))
        t.on('click', pop)
        t.on('right-click', pop)
        tray = t
      } catch (err) {
        console.error('[menu bar] 建菜单栏图标失败:', err)
        return
      }
    }
    if (tray.getTitle() !== view.title) tray.setTitle(view.title, { fontType: 'monospacedDigit' })
    tray.setToolTip(view.tooltip)
  }

  const setBadge = (text: string): void => {
    if (text === badge) return
    badge = text
    if (fakeState) fakeState.badge = text
    else app.dock?.setBadge(text)
  }

  /** 按现在的时间和设置更新图标、角标；返回算出来的结果（还没读到作业时为 null） */
  const render = (): UpcomingSummary | null => {
    const settings = menuBarSettings(ctx)
    const s = source ? summarizeUpcoming(source, ctx.now()) : null
    const count = s?.count ?? 0
    const title = count ? String(count) : ''
    showTray(!stopped && settings.tray ? { title, tooltip: count ? `SpringSense Homework：24 小时内有 ${count} 个作业截止` : 'SpringSense Homework' } : null)
    setBadge(!stopped && settings.dockBadge ? title : '')
    return s
  }

  const clear = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    timerAt = Infinity
  }
  /** 最晚 ms 毫秒后重算（已经约了更早的就不变） */
  const later = (ms: number): void => {
    if (stopped) return
    const now = Date.now()
    const at = now + ms
    // 约好的时间已经过了还没算（电脑睡眠时计时器停着）：不算数，重新约
    if (timer && timerAt <= at && timerAt > now) return
    clear()
    timerAt = at
    timer = setTimeout(() => {
      timer = null
      timerAt = Infinity
      void run()
    }, ms)
    timer.unref?.()
  }

  const run = (): Promise<void> => {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      try {
        do {
          again = false
          const settings = menuBarSettings(ctx)
          // 都关了就不用扫描
          if (!settings.tray && !settings.dockBadge) continue
          try {
            source = await load()
          } catch (err) {
            console.error('[menu bar] 读作业失败:', err)
          }
        } while (again)
        const s = render()
        const settings = menuBarSettings(ctx)
        if (settings.tray || settings.dockBadge) later(Math.min(Math.max((s?.nextChangeAt ?? Infinity) - ctx.now().getTime(), SOON_MS), MAX_WAIT_MS))
      } finally {
        running = null
      }
    })()
    return running
  }

  watchMenuBarSettings(ctx, () => {
    if (stopped) return
    // 关掉的马上去掉；打开的先显示出来，再读一次作业
    render()
    later(SOON_MS)
  })

  return {
    start() {
      if (process.platform !== 'darwin') return
      stopped = false
      render()
      later(0)
    },
    stop() {
      stopped = true
      clear()
      // 退出时不自己拿掉菜单栏图标：自己拿掉（removeStatusItem）的话 macOS 会把用户 ⌘ 拖好的位置一起删掉，
      // 下次打开（包括热更新后的重启）图标就排到最后。进程退出时图标自己就没了。Dock 角标照样清掉
      setBadge('')
    },
    onEvent(e) {
      if (e.type === 'refresh-state' && !e.state.running) later(SOON_MS)
      else if (e.type === 'assignments-changed' || e.type === 'courses-changed' || e.type === 'manual-assignments-changed') later(CHANGED_DELAY_MS)
    },
    resumed() {
      later(SOON_MS)
    },
    update: run
  }
}
