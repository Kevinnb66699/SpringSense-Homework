import { WallpaperLibrary, loadBuiltinWallpapers } from './core/wallpaper'
import { createWallpaperApi, registerWallpaperProtocol } from './wallpaper'
import { isWallpaperBlobNavigation } from './wallpaper/navigation'
import { isPdfViewerNavigation } from './pdfViewer'
import { WALLPAPER_SCHEME } from '@shared/wallpaper'
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, Menu, net, Notification, powerMonitor, protocol, safeStorage, session, shell, systemPreferences, type WebContents } from 'electron'
import type { Api } from '@shared/api'
import { externalUrl } from '@shared/externalUrl'
import { FILE_SCHEME, fromFileUrl } from '@shared/fileUrl'
import type { AppEvent, AppVersionInfo } from '@shared/types'
import { undoBootAttempt, type ShellInfo } from '../boot/hot'
import { createApi } from './api'
import { appMenuTemplate } from './appMenu'
import { createCustomCssApi, type CssFileDialogs } from './api/customCss'
import { AGENT_BACKGROUND_ARG } from '@shared/agent'
import { AGENT_SCRIPT, agentSocketPath, appBundleOf, installedByPackagedApp, installHelper } from './core/agentInstall'
import { agentRedactor, createAgentHandler } from './core/agentOps'
import { createAgentServer } from './core/agentServer'
import { aiRelayFromEnv } from './core/aiProvider'
import { createAutoRefresh } from './core/autoRefresh'
import { serveClassmateFile } from './core/classmates'
import { createContext, type AppContext, type SecretCodec, type ShellOps } from './core/context'
import { CustomCssStore, optionHeldAtLaunch } from './core/customCss'
import { hasHeldFiles, importTracker, trashHeldFiles } from './core/fileHistory'
import { importPaths } from './core/files'
import { createMemoReminderScheduler, type MemoReminderScheduler } from './core/memoReminders'
import { cleanupMemoImages, ensureMemosMigrated, serveMemoImage } from './core/memos'
import { isNotesId, requireNotesFolder } from './core/notes'
import { createReminderScheduler, type ReminderScheduler } from './core/reminders'
import { createTerminalManager, type TerminalManager } from './core/terminal'
import { createUpdater, updateBasesFromEnv } from './core/updater'
import { applyDockIcon } from './dockIcon'
import { registerApi, registerFileImport } from './ipc'
import { keepNotification } from './notifications'
import { createDeadlineTray, type DeadlineTray } from './tray'

app.setName('SpringSense Homework')
// Windows：系统通知（截止提醒）要和安装包建的开始菜单快捷方式用同一个 AppUserModelID 才显示，就是 electron-builder.yml 的 appId
if (process.platform === 'win32') app.setAppUserModelId('com.springsense.homework')
// E2E 测试用独立的数据目录
if (process.env.SPRINGSENSE_USER_DATA) app.setPath('userData', process.env.SPRINGSENSE_USER_DATA)

protocol.registerSchemesAsPrivileged([
  { scheme: WALLPAPER_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  { scheme: FILE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

let mainWindow: BrowserWindow | null = null
/** 编辑器里有未保存修改的 webContents（渲染进程通过 bridge.setUnsaved 上报） */
const unsavedContents = new Set<number>()
/** 每个 webContents 的编辑器里有没保存的修改的文件（bridge.setUnsavedFiles 上报）：AI 工具不改、不提交它们 */
const unsavedFiles = new Map<number, { courseId: string; path: string }[]>()
/**
 * AI 工具调用时应用没在运行，命令行工具在后台打开了它（带 --ss-background）：第一个窗口先不显示、不抢焦点，
 * 点 Dock 图标（activate）、⌘Tab 切过来（did-become-active）时再显示
 */
let startHidden = process.argv.includes(AGENT_BACKGROUND_ARG)
let hiddenWindow: BrowserWindow | null = null
/** 等待渲染进程回复"全部保存"结果的请求 */
const saveRequests = new Map<number, { wcId: number; done: (ok: boolean) => void }>()
let saveSeq = 0
/** 正在退出（⌘Q 等）：关闭窗口的询问结束后要继续退出 */
let quitting = false
/** 这次退出是"重启以更新"：真正退出时再重启（用户在未保存询问里取消就不重启） */
let relaunchOnQuit = false

function cancelQuit(): void {
  quitting = false
  relaunchOnQuit = false
  terminalsQuitConfirmed = false
}

/** 这次退出已经问过终端里在跑的程序（或者没有在跑的）：接下来的关闭不再问；任何一处取消了退出（cancelQuit）就要重新问 */
let terminalsQuitConfirmed = false
let terminalsQuitPrompting = false

/** 终端里还有程序在运行（前台、后台或暂停的）时问要不要结束它们；返回 true = 可以接着退出。没有窗口时（macOS 上关了窗口）不挂在窗口上 */
async function confirmQuitTerminals(win: BrowserWindow | null): Promise<boolean> {
  const running = (await terminals?.busy().catch(() => [])) ?? []
  if (!running.length) return true
  const opts: Electron.MessageBoxOptions = {
    type: 'warning',
    message: '终端里还有程序在运行',
    detail: `${running.join('、')} 还在运行，退出后它们会被结束。`,
    buttons: ['结束并退出', '取消'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  }
  const { response } = win && !win.isDestroyed() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  return response === 0
}

const secrets: SecretCodec = {
  encrypt(plain) {
    if (!process.env.SPRINGSENSE_PLAIN_SECRETS && safeStorage.isEncryptionAvailable())
      return 'v1:' + safeStorage.encryptString(plain).toString('base64')
    return 'plain:' + Buffer.from(plain, 'utf8').toString('base64')
  },
  decrypt(encoded) {
    if (encoded.startsWith('v1:')) return safeStorage.decryptString(Buffer.from(encoded.slice(3), 'base64'))
    if (encoded.startsWith('plain:')) return Buffer.from(encoded.slice(6), 'base64').toString('utf8')
    throw new Error('无法解密')
  }
}

/** 截止提醒的定时器：主进程的事件也交给它（刷新结束、作业有变化时重新检查） */
let reminders: ReminderScheduler | null = null
/** 备忘提醒的定时器：备忘有变化时重新检查 */
let memoReminders: MemoReminderScheduler | null = null
/** 作业工作区里的终端（每个作业一个，离开页面也继续跑；退出应用时结束） */
let terminals: TerminalManager | null = null
/** 菜单栏图标和 Dock 角标（macOS）：作业有变化、刷新结束时重算 */
let deadlineTray: DeadlineTray | null = null
/** 启动时按住了 ⌥ 没有（按住了这次不加载自定义 CSS）：拿到单实例锁就马上查，用户可能看到窗口就松手了 */
let optionAtLaunch: Promise<boolean> = Promise.resolve(false)

function emit(event: AppEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app-event', event)
  reminders?.onEvent(event)
  memoReminders?.onEvent(event)
  deadlineTray?.onEvent(event)
}

type NotifyRequest = Parameters<ShellOps['notify']>[0]

// E2E 测试：不弹真的系统通知，记在主进程的 globalThis.__ssNotifications 上（测试用 electronApp.evaluate 读取、模拟点击）
const FAKE_NOTIFICATIONS = process.env.SPRINGSENSE_FAKE_NOTIFICATIONS === '1'
/** 发出去的通知要留着引用：被垃圾回收之后，再在通知中心里点它就收不到 click 了。只留最近的这么多条 */
const KEEP_NOTIFICATIONS = 30
const shownNotifications = new Set<Notification>()

/** 用主进程的 Notification 发系统通知（渲染进程的网页通知权限一律拒绝，见 denyPermissions） */
function showNotification(n: NotifyRequest, onClick: () => void): boolean {
  if (FAKE_NOTIFICATIONS) {
    const g = globalThis as { __ssNotifications?: unknown[] }
    const list = (g.__ssNotifications ??= [])
    list.push({ title: n.title, body: n.body, open: n.open ?? null, openMemo: n.openMemo ?? null, click: onClick })
    return true
  }
  if (!Notification.isSupported()) return false
  const note = new Notification({ title: n.title, body: n.body })
  note.on('click', onClick)
  note.on('failed', (_e, error) => console.error('[notify] 通知没有发出去:', error))
  keepNotification(shownNotifications, note, KEEP_NOTIFICATIONS)
  note.show()
  return true
}

const isInside = (root: string, p: string): boolean => p === root || p.startsWith(root + sep)

function registerFileProtocol(ctx: AppContext): void {
  protocol.handle(FILE_SCHEME, async (req) => {
    // 同学作业库里的图片 / PDF（只读预览）：主进程从 GitHub 读取
    if (req.url.startsWith(`${FILE_SCHEME}://classmate/`)) return serveClassmateFile(ctx, req.url)
    // 备忘录里的图片：只读 userData/memo-images 里还在的备忘列着的
    if (req.url.startsWith(`${FILE_SCHEME}://memo/`)) return serveMemoImage(ctx, req.url)
    const parsed = fromFileUrl(req.url)
    if (!parsed) return new Response('bad request', { status: 400 })
    let folder: { localPath: string } | undefined
    try {
      folder = isNotesId(parsed.courseId) ? requireNotesFolder(ctx, parsed.courseId, false) : ctx.config.course(parsed.courseId)
    } catch {
      // 笔记文件夹换了、找不到了
    }
    if (!folder) return new Response('not found', { status: 404 })
    const root = resolve(folder.localPath)
    const abs = resolve(root, parsed.path)
    if (!isInside(root, abs)) return new Response('forbidden', { status: 403 })
    // 仓库里的符号链接可能指向仓库外：按真实路径再检查一次
    let real: string
    try {
      real = await realpath(abs)
      if (!isInside(await realpath(root), real)) return new Response('forbidden', { status: 403 })
    } catch {
      return new Response('not found', { status: 404 })
    }
    return net.fetch(pathToFileURL(real).toString(), { headers: req.headers })
  })
}

/**
 * Electron 默认批准所有权限请求（摄像头、麦克风、读剪贴板、通知……），本应用基本都不需要；只放行主页面自己的全屏（视频预览）
 * 和写剪贴板（「复制」按钮的 navigator.clipboard.writeText）。读剪贴板等照样拒绝；壁纸、PDF 等子 frame 什么都不放行
 */
function denyPermissions(): void {
  const allowed = (permission: string, isMainFrame: boolean): boolean => isMainFrame && (permission === 'fullscreen' || permission === 'clipboard-sanitized-write')
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(allowed(permission, details.isMainFrame))
  )
  session.defaultSession.setPermissionCheckHandler((_wc, permission, _origin, details) => allowed(permission, details.isMainFrame))
}

/** 请求渲染进程保存全部未保存的编辑；10 秒没有回应视为超时（之后才到的回复被忽略） */
function requestSaveAll(wc: WebContents): Promise<'ok' | 'failed' | 'timeout'> {
  const id = ++saveSeq
  return new Promise((done) => {
    const timer = setTimeout(() => finish('timeout'), 10_000)
    const finish = (r: 'ok' | 'failed' | 'timeout'): void => {
      clearTimeout(timer)
      saveRequests.delete(id)
      done(r)
    }
    saveRequests.set(id, { wcId: wc.id, done: (ok) => finish(ok ? 'ok' : 'failed') })
    wc.send('save-all-request', id)
  })
}

function registerUnsavedTracking(): void {
  ipcMain.on('unsaved-state', (e, unsaved: unknown) => {
    if (unsaved === true) unsavedContents.add(e.sender.id)
    else unsavedContents.delete(e.sender.id)
  })
  ipcMain.on('unsaved-files', (e, files: unknown) => {
    const list = Array.isArray(files)
      ? files
          .filter((f): f is { courseId: string; path: string } => !!f && typeof f.courseId === 'string' && typeof f.path === 'string')
          .slice(0, 1000)
          .map((f) => ({ courseId: f.courseId, path: f.path }))
      : []
    if (list.length) unsavedFiles.set(e.sender.id, list)
    else unsavedFiles.delete(e.sender.id)
  })
  ipcMain.on('save-all-result', (e, r: { id?: unknown; ok?: unknown } | null) => {
    const req = typeof r?.id === 'number' ? saveRequests.get(r.id) : undefined
    if (req && req.wcId === e.sender.id) req.done(r?.ok === true)
  })
  app.on('before-quit', (e) => {
    quitting = true
    // 没有窗口时（macOS 上关了窗口，终端还在后台跑）不会有窗口的关闭询问：在这里问终端里在跑的程序
    if (terminalsQuitConfirmed || BrowserWindow.getAllWindows().length > 0 || !terminals?.live()) return
    e.preventDefault()
    if (terminalsQuitPrompting) return
    terminalsQuitPrompting = true
    void confirmQuitTerminals(null).then((ok) => {
      terminalsQuitPrompting = false
      if (!ok) return cancelQuit()
      terminalsQuitConfirmed = true
      app.quit()
    })
  })
  app.on('will-quit', () => {
    terminals?.closeAll()
    if (relaunchOnQuit) {
      // 退出前还要等一下（文件栏里删掉的、替换掉的移到废纸篓，见 main()）时 will-quit 会再来一次：只重启一次
      relaunchOnQuit = false
      // 重启以更新是在窗口里点的：命令行工具在后台打开时带的 --ss-background 不带过去（不然重启后窗口不出来）
      app.relaunch({ args: process.argv.slice(1).filter((a) => a !== AGENT_BACKGROUND_ARG) })
    }
  })
}

/**
 * 关闭窗口（⌘W、红色按钮、⌘Q 退出）或重新加载（⌘R）前，编辑器有未保存的修改时询问"保存 / 不保存 / 取消"。
 * 两个入口：窗口 'close'（主进程知道有未保存修改）和 'will-prevent-unload'（渲染进程的 beforeunload 拦下了卸载）。
 */
function guardUnsaved(win: BrowserWindow): void {
  const wc = win.webContents
  const wcId = wc.id
  let allowUnload = false // 用户已作出决定（已保存或不保存），放行接下来的关闭/重新加载
  let closing = false // 关闭已放行，接下来的 will-prevent-unload 属于关闭而不是重新加载
  let prompting = false

  // 退出应用时终端里还有程序在跑（如 python 训练）：先问一下，确认后再接着走未保存的询问。
  // 接着退出要放在 prompting 复位之后：app.quit() 会马上再触发 close，未保存的询问看到 prompting 还在就会什么都不做
  const confirmTerminals = async (): Promise<void> => {
    if (prompting) return
    prompting = true
    let ok = false
    try {
      ok = await confirmQuitTerminals(win)
    } finally {
      prompting = false
    }
    if (!ok) return cancelQuit()
    terminalsQuitConfirmed = true
    if (win.isDestroyed()) return
    if (quitting) app.quit()
    else win.close()
  }

  const resolveUnsaved = async (action: 'close' | 'reload'): Promise<void> => {
    if (prompting) return
    prompting = true
    // 用户作出决定后接着做的事：和 confirmTerminals 一样放在 prompting 复位之后（接着退出时终端的询问才不会什么都不做）
    let next: 'reload' | 'quit' | 'close' | null = null
    try {
      const verb = action === 'reload' ? '重新加载' : quitting ? '退出' : '关闭'
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: '有未保存的修改',
        detail: `编辑器里还有没保存的修改，${verb}前要保存吗？不保存的话这些修改会丢失。`,
        buttons: [`保存并${verb}`, '不保存', '取消'],
        defaultId: 0,
        cancelId: 2,
        noLink: true
      })
      if (response === 2) {
        cancelQuit()
        return
      }
      const saved = response === 0 ? await requestSaveAll(wc) : 'ok'
      if (saved !== 'ok') {
        // 保存失败或超时都不关闭窗口，编辑器里的内容保持原样
        cancelQuit()
        await dialog.showMessageBox(
          win,
          saved === 'timeout'
            ? {
                type: 'error',
                message: '保存超时',
                detail: `10 秒内没能保存完，已取消${verb}，编辑器里的内容都还在。请稍等片刻再${verb}；如果一直保存不了，请在编辑器里检查。`
              }
            : {
                type: 'error',
                message: '保存失败',
                detail: `有文件没能保存，已取消${verb}。请在编辑器里检查后重试，或者选择"不保存"。`
              }
        )
        return
      }
      if (win.isDestroyed()) return
      allowUnload = true
      next = action === 'reload' ? 'reload' : quitting ? 'quit' : 'close'
    } finally {
      prompting = false
    }
    if (!next || win.isDestroyed()) return
    if (next === 'reload') {
      // 询问开着时来过的退出已经被拦下了：不再算在退出中（不然之后关窗口会被当成退出）
      if (quitting) cancelQuit()
      wc.reload()
    } else if (next === 'quit') app.quit()
    else win.close()
  }

  win.on('close', (e) => {
    // 退出应用（⌘Q、重启以更新；Windows / Linux 上关窗口就是退出）时问终端里在跑的程序；macOS 上只关窗口不结束终端，重新打开窗口还在
    if ((quitting || process.platform !== 'darwin') && !terminalsQuitConfirmed && terminals?.live()) {
      e.preventDefault()
      void confirmTerminals()
      return
    }
    if (allowUnload || !unsavedContents.has(wcId)) {
      closing = true
      return
    }
    e.preventDefault()
    void resolveUnsaved('close')
  })
  wc.on('will-prevent-unload', (e) => {
    // preventDefault = 忽略 beforeunload，继续卸载
    if (allowUnload) return e.preventDefault()
    const action = closing ? 'close' : 'reload'
    closing = false
    void resolveUnsaved(action)
  })
  // 重新加载后是全新的页面
  // 界面没了（窗口关了、渲染进程崩了、重新加载）：终端不再等界面确认收到输出（见 TerminalManager.ack）
  win.on('closed', () => terminals?.detachAll())
  wc.on('render-process-gone', () => terminals?.detachAll())
  wc.on('did-navigate', () => {
    terminals?.detachAll()
    allowUnload = false
    unsavedContents.delete(wcId)
    unsavedFiles.delete(wcId)
  })
  win.on('closed', () => {
    unsavedContents.delete(wcId)
    unsavedFiles.delete(wcId)
  })
}

// 自动化测试用：窗口不显示、不占 Dock、不抢焦点（页面照常渲染，截图和操作都不受影响）
const HIDE_WINDOW = process.env.SPRINGSENSE_HIDE_WINDOW === '1'

/** route：直接打开的页面（如点通知时窗口已经关了，新窗口直接打开那个作业） */
function createWindow(api: Api, route?: string): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'SpringSense Homework',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      // 隐藏窗口时也不降低定时器和渲染频率
      backgroundThrottling: !HIDE_WINDOW
    }
  })
  const win = mainWindow
  win.on('ready-to-show', () => {
    if (HIDE_WINDOW) return
    // 命令行工具在后台打开的：先不显示（见 startHidden）
    if (startHidden) {
      startHidden = false
      hiddenWindow = win
      return
    }
    win.show()
  })
  win.webContents.on('will-frame-navigate', (event) => {
    const wallpaperBlob = isWallpaperBlobNavigation(event.url, event.frame?.parent?.url)
    // Chromium 的 PDF 阅读器在自己里面装文档的那一跳（#31）
    const pdfViewer = isPdfViewerNavigation(event.url, event.frame?.parent?.url)
    if (!event.isMainFrame && event.url !== 'about:blank' && !event.url.startsWith('sswallpaper:') && !event.url.startsWith('hwfile:') && !wallpaperBlob && !pdfViewer) event.preventDefault()
  })
  // 网页 / 场景壁纸里的脚本是第三方代码，可以抢走键盘焦点：按键一律不交给壁纸里的 frame（否则能记下你接着输入的 Token、API Key）。
  // 按上级 frame 和来源判断：壁纸自己再建的 about:blank / srcdoc 子 frame 的地址不是 sswallpaper:，来源却是
  win.webContents.on('before-input-event', (event) => {
    const main = win.webContents.mainFrame
    for (let f = win.webContents.focusedFrame; f && f !== main; f = f.parent) {
      if (f.origin.startsWith('sswallpaper://') || /^(blob:)?sswallpaper:/.test(f.url)) {
        event.preventDefault()
        emit({ type: 'wallpaper-focus' })
        return
      }
    }
  })
  // 壁纸的 CSP 挡不住 WebRTC：至少不让它直接走 UDP 连外面（应用自己不用 WebRTC）
  win.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  win.webContents.setWindowOpenHandler(({ url, referrer }) => {
    if (referrer.url.startsWith('sswallpaper:') || referrer.url.startsWith('blob:sswallpaper:')) return { action: 'deny' }
    const target = externalUrl(url)
    if (target) void shell.openExternal(target)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url === win.webContents.getURL()) return
    e.preventDefault()
    const target = externalUrl(url)
    if (target) void shell.openExternal(target)
  })
  guardUnsaved(win)
  // 每次打开窗口都自动刷新（同步课程库 + 提取作业信息），包括 macOS 上从 Dock 重新打开；refreshAll 自带去重
  if (!process.env.SPRINGSENSE_NO_AUTO_REFRESH) {
    win.webContents.once('did-finish-load', () => {
      api.app.refreshAll().catch((err) => console.error('[auto refresh]', err))
    })
  }
  loadPage(win, route)
}

/** 加载界面；route：直接打开的页面（HashRouter 的路径） */
function loadPage(win: BrowserWindow, route?: string): void {
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL + (route ? `#${route}` : ''))
  else void win.loadFile(join(__dirname, '../renderer/index.html'), route ? { hash: route } : undefined)
}

/** 点了通知（或菜单栏图标的菜单）：回到应用，带作业的打开这个作业，带备忘的打开备忘录、定位到这条备忘（窗口关掉了就新开一个，直接打开它） */
function openFromNotification(api: Api, { open, openMemo, openBoard }: Pick<NotifyRequest, 'open' | 'openMemo' | 'openBoard'>): void {
  const route = openMemo
    ? `/memos?memo=${encodeURIComponent(openMemo)}`
    : open
      ? `/assignment/${encodeURIComponent(open.courseId)}/${encodeURIComponent(open.dir)}`
      : openBoard
        ? '/'
        : undefined
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  if (!win) return createWindow(api, route)
  if (!HIDE_WINDOW) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  if (!route) return
  // 页面还没加载完（如 macOS 上点通知会先触发 activate，刚新建了窗口）：界面还收不到事件，直接加载那个页面
  if (win.webContents.isLoading()) loadPage(win, route)
  else if (openMemo) emit({ type: 'open-memo', id: openMemo })
  else if (open) emit({ type: 'open-assignment', courseId: open.courseId, dir: open.dir })
  else if (openBoard) emit({ type: 'open-board' })
}

/**
 * 定时自动刷新（间隔在设置里选，默认 30 分钟）。离线、编辑器里有没保存的修改（合并进来的更新会被没保存的旧内容盖掉）、
 * 没有打开的窗口时晚一点再刷新；跟着系统睡眠停下，醒来后补上。SPRINGSENSE_NO_AUTO_REFRESH 时和打开窗口时的刷新一起关掉；
 * SPRINGSENSE_AUTO_REFRESH_MINUTE_MS：E2E 测试用，一"分钟"按多少毫秒算
 */
function startAutoRefresh(ctx: AppContext): void {
  if (process.env.SPRINGSENSE_NO_AUTO_REFRESH) return
  const minuteMs = Number(process.env.SPRINGSENSE_AUTO_REFRESH_MINUTE_MS)
  const auto = createAutoRefresh({
    ctx,
    minuteMs: minuteMs > 0 ? minuteMs : undefined,
    waitReason: () =>
      !net.isOnline() ? 'offline' : unsavedContents.size > 0 ? 'unsaved' : BrowserWindow.getAllWindows().length === 0 ? 'no-window' : null
  })
  auto.start()
  powerMonitor.on('suspend', () => auto.suspend())
  powerMonitor.on('resume', () => auto.resume())
}

/** 熄屏、锁屏、睡眠时通知界面（作业的实际用时不算这段，见 useActiveTime）。这时窗口不一定收得到 blur */
function watchScreen(ctx: AppContext): void {
  const off = new Set<'display' | 'lock' | 'sleep'>()
  const change = (apply: () => void) => (): void => {
    const was = off.size > 0
    apply()
    if (off.size > 0 !== was) ctx.emit({ type: 'screen', on: was })
  }
  powerMonitor.on('suspend', change(() => off.add('sleep')))
  powerMonitor.on('resume', change(() => off.delete('sleep')))
  powerMonitor.on('lock-screen', change(() => off.add('lock')))
  // 解了锁屏幕一定亮着
  powerMonitor.on('unlock-screen', change(() => off.clear()))
  if (process.platform !== 'darwin') return
  systemPreferences.subscribeWorkspaceNotification('NSWorkspaceScreensDidSleepNotification', change(() => off.add('display')))
  systemPreferences.subscribeWorkspaceNotification('NSWorkspaceScreensDidWakeNotification', change(() => off.delete('display')))
}

/**
 * 当前运行的代码版本。经过启动器（src/boot）的打包版才有热更新：启动器通过环境变量告诉应用代码安装包信息和代码来源；
 * 开发运行、直接运行 out/main/index.js 的测试都算 dev，不检查更新。
 */
function versionInfo(): { current: AppVersionInfo; shell: ShellInfo | null } {
  const env = process.env
  const shellVersion = env.SPRINGSENSE_SHELL_VERSION
  const fingerprint = env.SPRINGSENSE_SHELL_FINGERPRINT
  if (!app.isPackaged || !shellVersion || !fingerprint) {
    const v = app.getVersion()
    return { current: { code: v, shell: v, source: 'dev' }, shell: null }
  }
  return {
    current: { code: env.SPRINGSENSE_CODE_VERSION || shellVersion, shell: shellVersion, source: env.SPRINGSENSE_CODE_SOURCE === 'hot' ? 'hot' : 'builtin' },
    shell: { version: shellVersion, fingerprint }
  }
}

/** 自定义 CSS 的导入 / 导出对话框（有窗口时挂在窗口上；macOS 不显示对话框标题，同样的话放在 message 里） */
const CSS_FILTERS = [{ name: 'CSS', extensions: ['css'] }]
const cssDialogs: CssFileDialogs = {
  async open() {
    const opts: Electron.OpenDialogOptions = { title: '导入自定义 CSS', message: '导入自定义 CSS', buttonLabel: '导入', properties: ['openFile'], filters: CSS_FILTERS }
    const r = mainWindow && !mainWindow.isDestroyed() ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  },
  async save(defaultName) {
    const opts: Electron.SaveDialogOptions = { title: '导出自定义 CSS', message: '导出自定义 CSS', defaultPath: defaultName, filters: CSS_FILTERS }
    const r = mainWindow && !mainWindow.isDestroyed() ? await dialog.showSaveDialog(mainWindow, opts) : await dialog.showSaveDialog(opts)
    return r.canceled || !r.filePath ? null : r.filePath
  }
}

/**
 * AI 工具接入（MCP / 命令行 springsense，见 core/agentInstall.ts、agentServer.ts、agentOps.ts）：把这一版的命令行工具放到 userData/agent，
 * 开本机的 socket 服务（只有这台电脑上自己的账号连得上）。出了问题只记下来，不影响应用别的功能
 */
function startAgent(ctx: AppContext, version: string): void {
  const userData = app.getPath('userData')
  const socket = agentSocketPath(userData)
  const exec = process.execPath
  // 开发运行（npm run dev，没指定 SPRINGSENSE_USER_DATA：和装好的应用共用数据目录）：装好的应用已经放好了命令行工具时不动它，
  // 不然 Claude Code、Cursor 这些的配置都会跑开发用的 Electron、不能在后台打开应用（socket 的位置一样，开着时照样连得上）
  const keepInstalled = !app.isPackaged && !process.env.SPRINGSENSE_USER_DATA && installedByPackagedApp(userData)
  try {
    if (!keepInstalled)
      installHelper({
        userData,
        source: join(__dirname, AGENT_SCRIPT),
        execPath: exec,
        socket,
        version,
        appBundle: app.isPackaged && process.platform === 'darwin' ? appBundleOf(exec) : null,
        exec: app.isPackaged && process.platform !== 'darwin' ? exec : null
      })
  } catch (err) {
    console.error('[agent] 命令行工具没放好:', err)
  }
  const dirty = (courseId: string): string[] => [...unsavedFiles.values()].flat().filter((f) => f.courseId === courseId).map((f) => f.path)
  // 窗口看得到：关掉了（macOS 上应用还开着）、在后台打开还没显示、最小化了都算看不到
  const windowShown = (): boolean => !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()
  const server = createAgentServer({ path: socket, handle: createAgentHandler(ctx, { unsavedFiles: dirty, windowShown, version }), redact: agentRedactor(ctx) })
  server.listen().catch((err) => console.error('[agent] 本机服务没能启动:', err))
  app.on('will-quit', () => void server.close())
}

async function start(): Promise<void> {
  if (HIDE_WINDOW) app.dock?.hide()
  // 自己的应用菜单：没有放大 / 缩小（⌘= ⌘- 留给编辑器的表格），安装包里没有重新载入、开发者工具（appMenu.ts）
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(!app.isPackaged, process.platform === 'darwin')))
  // 带了 dock-icon.png 时换掉 Dock 里的图标（现在没带，不做什么；见 dockIcon.ts）
  applyDockIcon(join(__dirname, '../renderer'))
  const ctx = createContext({
    userData: app.getPath('userData'),
    home: homedir(),
    // E2E 测试：笔记放在临时文件夹里，不碰你的 ~/SpringSense 笔记
    notes: process.env.SPRINGSENSE_NOTES_DIR,
    secrets,
    emit,
    // E2E 测试：GitHub API 请求发到本地桩（或不可达的地址），不访问 api.github.com
    githubApiBase: process.env.SPRINGSENSE_GITHUB_API_BASE,
    // 没填 AI Key 时用的免费转发（E2E 默认关掉，或指向本地桩）
    aiRelayUrl: aiRelayFromEnv(),
    shell: {
      trash: (abs) => shell.trashItem(abs),
      reveal: (abs) => shell.showItemInFolder(abs),
      async openPath(abs) {
        const err = await shell.openPath(abs)
        if (err) throw new Error(err)
      },
      async openExternal(url) {
        const target = externalUrl(url)
        if (!target) throw new Error('只允许打开网页或邮件链接')
        await shell.openExternal(target)
      },
      async pickFolder({ title, defaultPath }) {
        const opts: Electron.OpenDialogOptions = { title, defaultPath, buttonLabel: '选择', properties: ['openDirectory', 'createDirectory'] }
        const r = mainWindow && !mainWindow.isDestroyed() ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
        return r.canceled ? null : (r.filePaths[0] ?? null)
      },
      async pickFolders({ title, defaultPath }) {
        // macOS 不显示对话框标题：同样的话放在文件列表上面（message 只有 macOS 用）
        const opts: Electron.OpenDialogOptions = { title, message: title, defaultPath, buttonLabel: '选择', properties: ['openDirectory', 'multiSelections'] }
        const r = mainWindow && !mainWindow.isDestroyed() ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
        return r.canceled ? [] : r.filePaths
      },
      async pickFiles({ title, filterName, extensions }) {
        const opts: Electron.OpenDialogOptions = { title, message: title, buttonLabel: '添加', properties: ['openFile', 'multiSelections'], filters: [{ name: filterName, extensions }] }
        const r = mainWindow && !mainWindow.isDestroyed() ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
        return r.canceled ? [] : r.filePaths
      },
      // 通知只会在下面建好 api 之后才发出（定时器在那之后才开始）
      notify: (n) => showNotification(n, () => openFromNotification(api, n)),
      // 刷新时合并作业库之前：编辑器里有没保存的修改就请它全部保存（同关闭窗口前）
      async saveEdits() {
        const wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null
        if (!wc || !unsavedContents.has(wc.id)) return true
        return (await requestSaveAll(wc)) === 'ok'
      },
      // 液态玻璃自动变色：截窗口缩小到约 320 像素宽再交给 shared/backdrop.ts 量亮度（不留图、不存盘）
      async captureWindow() {
        if (!mainWindow || mainWindow.isDestroyed()) return null
        const shot = await mainWindow.webContents.capturePage()
        if (shot.isEmpty()) return null
        const small = shot.resize({ width: 320, quality: 'good' })
        const { width, height } = small.getSize()
        return { width, height, data: new Uint8Array(small.toBitmap()), cssWidth: mainWindow.getContentSize()[0] }
      }
    }
  })
  denyPermissions()
  registerFileProtocol(ctx)
  registerUnsavedTracking()
  const { current, shell: shellInfo } = versionInfo()
  const updater = createUpdater({
    ctx,
    current,
    shell: shellInfo,
    hotRoot: join(app.getPath('userData'), 'hot'),
    shellOut: process.env.SPRINGSENSE_SHELL_OUT ?? null,
    bases: updateBasesFromEnv(),
    fetch: (url, init) => net.fetch(url, init),
    relaunch() {
      relaunchOnQuit = true
      app.quit()
    }
  })
  const builtinRoot = app.isPackaged ? join(process.resourcesPath, 'builtin-wallpapers') : join(__dirname, '../../resources/builtin-wallpapers')
  let builtins: Awaited<ReturnType<typeof loadBuiltinWallpapers>> = []
  // 内置场景没有随应用发布（授权未确认）时没有这个文件夹
  if (existsSync(builtinRoot)) try { builtins = await loadBuiltinWallpapers(builtinRoot) } catch (error) { console.error('[wallpaper] 内置场景无法加载:', error) }
  const library = new WallpaperLibrary(app.getPath('userData'), builtins)
  registerWallpaperProtocol(library)
  terminals = createTerminalManager({ emit })
  const customCss = createCustomCssApi(new CustomCssStore(app.getPath('userData')), cssDialogs, optionAtLaunch)
  const api = createApi(ctx, updater, createWallpaperApi(library), terminals, customCss)
  registerApi(api)
  startAgent(ctx, current.code)
  registerFileImport((courseId, destDir, paths, dir) => importPaths(ctx, courseId, destDir, paths, importTracker(ctx, courseId, dir, destDir)))
  reminders = createReminderScheduler(ctx)
  memoReminders = createMemoReminderScheduler(ctx)
  // 菜单栏里点作业和点截止提醒的通知一样打开它
  deadlineTray = createDeadlineTray({
    ctx,
    fake: FAKE_NOTIFICATIONS,
    open: (target) => openFromNotification(api, target),
    refresh: () => void api.app.refreshAll().catch((err) => console.error('[menu bar] 刷新失败:', err)),
    quit: () => app.quit()
  })
  // 旧版本的作业备忘搬进备忘录（只搬没搬过的；备忘录的接口也会先等它）；之后删掉没有备忘在用的图片（旧版本删备忘时留下的等）
  void ensureMemosMigrated(ctx).then(() => cleanupMemoImages(ctx))
  // 上次在文件栏里删掉的、替换掉的等（撤销历史里放着的）没来得及移到废纸篓（应用崩溃了等）：现在移过去
  void trashHeldFiles(ctx).catch((err) => console.error('[files] 移到废纸篓失败', err))
  createWindow(api)
  updater.start()
  startAutoRefresh(ctx)
  watchScreen(ctx)
  reminders.start()
  memoReminders.start()
  deadlineTray.start()
  app.on('will-quit', () => deadlineTray?.stop())
  // 文件栏里删掉的、替换掉的等还能撤销、先放着的：退出前都移到废纸篓，放好了再真的退出（最多等 5 秒）
  let heldTrashed = false
  app.on('will-quit', (e) => {
    if (heldTrashed || !hasHeldFiles(ctx)) return
    heldTrashed = true
    e.preventDefault()
    void Promise.race([trashHeldFiles(ctx).catch(() => {}), new Promise((r) => setTimeout(r, 5000))]).finally(() => app.quit())
  })
  // 睡眠时计时器会停：截止提醒醒来后等刷新结束（最多 1 分钟）看看有没有该发的提醒；备忘提醒、菜单栏图标马上查
  powerMonitor.on('resume', () => {
    reminders?.resumed()
    memoReminders?.resumed()
    deadlineTray?.resumed()
  })
  if (FAKE_NOTIFICATIONS)
    (globalThis as { __ssReminderCheck?: () => Promise<void> }).__ssReminderCheck = async () => {
      await Promise.all([reminders!.check(), memoReminders!.check()])
    }

  /** 在后台打开、还没显示过的窗口：点 Dock 图标、⌘Tab 切过来时显示（open -g 打开时应用不会变成当前的应用，不会自己显示出来） */
  const showHidden = (): void => {
    if (hiddenWindow && !hiddenWindow.isDestroyed()) hiddenWindow.show()
    hiddenWindow = null
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) return createWindow(api)
    showHidden()
  })
  app.on('did-become-active', showHidden)
  // 再次启动应用时，聚焦已有的窗口（没有窗口就新建一个）
  app.on('second-instance', () => {
    // 那个实例的启动器在申请锁之前就改了热更新状态：这个版本已经正常显示过的话再确认一次（见 updater.reconfirm）
    try {
      updater.reconfirm()
    } catch (err) {
      console.error('[boot] 重新确认启动失败', err)
    }
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) return createWindow(api)
    if (HIDE_WINDOW) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })
}

// 只允许一个实例：两个实例会互相覆盖 config.json、同时操作同一批仓库。锁跟随 userData 目录（须在 setPath 之后申请）
if (!app.requestSingleInstanceLock()) {
  // 启动器在这之前就给这个热更新版本记了一次启动：退回去，不然开着应用时多启动几次会把它记成坏版本（见 undoBootAttempt）
  const version = process.env.SPRINGSENSE_CODE_SOURCE === 'hot' ? process.env.SPRINGSENSE_CODE_VERSION : undefined
  if (version) {
    try {
      undoBootAttempt(join(app.getPath('userData'), 'hot'), version)
    } catch (err) {
      console.error('[boot] 退回启动次数失败', err)
    }
  }
  app.quit()
} else {
  optionAtLaunch = optionHeldAtLaunch(process.env, process.platform)
  void app.whenReady().then(start)
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
