// 主进程入口 src/main/index.ts：用假的 electron 模块驱动窗口、协议、IPC 事件
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppContext } from '../src/main/core/context'
import { makeTempDir, removeDir } from './helpers/fixtures'

interface FakeEvent {
  defaultPrevented: boolean
  preventDefault(): void
}

function fakeEvent(): FakeEvent {
  const e = {
    defaultPrevented: false,
    preventDefault() {
      e.defaultPrevented = true
    }
  }
  return e
}

type ProtocolHandler = (req: { url: string; headers: Headers }) => Promise<Response>

function makeElectron(userData: string, lock: boolean) {
  let nextId = 1
  const windows: FakeWindow[] = []

  class FakeWebContents extends EventEmitter {
    id = nextId++
    sent: unknown[][] = []
    reload = vi.fn()
    isLoading = vi.fn(() => false)
    openHandler?: (d: { url: string; referrer: { url: string } }) => { action: string }
    send(...args: unknown[]): void {
      this.sent.push(args)
    }
    setWindowOpenHandler(handler: NonNullable<FakeWebContents['openHandler']>): void {
      this.openHandler = handler
    }
    setWebRTCIPHandlingPolicy(): void {}
    getURL(): string {
      return 'file:///app/index.html'
    }
  }

  class FakeWindow extends EventEmitter {
    static getAllWindows = (): FakeWindow[] => windows.filter((w) => !w.destroyed)
    webContents = new FakeWebContents()
    destroyed = false
    /** 模拟渲染进程的 beforeunload 拦下卸载（编辑器自己知道有未保存内容） */
    blockUnload = false
    show = vi.fn()
    focus = vi.fn()
    restore = vi.fn()
    loadURL = vi.fn(async () => {})
    loadFile = vi.fn(async () => {})
    constructor() {
      super()
      windows.push(this)
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    isMinimized(): boolean {
      return false
    }
    /** 与 Electron 一致：先 'close'（可取消），再 beforeunload（被拦下时发 will-prevent-unload，未 preventDefault 则取消） */
    close(): void {
      const e = fakeEvent()
      this.emit('close', e)
      if (e.defaultPrevented) return
      if (this.blockUnload) {
        const u = fakeEvent()
        this.webContents.emit('will-prevent-unload', u)
        if (!u.defaultPrevented) return
      }
      this.destroyed = true
      this.emit('closed')
    }
  }

  const app = Object.assign(new EventEmitter(), {
    isPackaged: false,
    setName: vi.fn(),
    setAppUserModelId: vi.fn(),
    setPath: vi.fn(),
    getPath: () => userData,
    requestSingleInstanceLock: vi.fn(() => lock),
    whenReady: vi.fn(() => Promise.resolve()),
    getVersion: () => '0.0.0-test',
    relaunch: vi.fn(),
    exit: vi.fn(),
    quit: vi.fn()
  })
  // 与 Electron 一致：先 before-quit，再逐个关闭窗口，有窗口拒绝关闭就取消退出
  app.quit.mockImplementation(() => {
    app.emit('before-quit', fakeEvent())
    for (const w of FakeWindow.getAllWindows()) {
      w.close()
      if (!w.destroyed) return
    }
  })

  /** 系统通知：只记录，不弹出 */
  class FakeNotification extends EventEmitter {
    static supported = true
    static isSupported = (): boolean => FakeNotification.supported
    static shown: FakeNotification[] = []
    constructor(public opts: { title: string; body: string }) {
      super()
    }
    show(): void {
      FakeNotification.shown.push(this)
    }
  }

  const ipcMain = Object.assign(new EventEmitter(), { handle: vi.fn() })
  const dialog = { showMessageBox: vi.fn(async (..._args: unknown[]) => ({ response: 2, checkboxChecked: false })) }
  const net = { fetch: vi.fn(async (url: string, _init?: unknown) => new Response(url)), isOnline: vi.fn(() => true) }
  const powerMonitor = new EventEmitter()
  /** macOS 的系统通知（熄屏、亮屏）：名字 → 回调 */
  const workspace = new EventEmitter()
  const session = { defaultSession: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() } }
  const protocolHandlers = new Map<string, ProtocolHandler>()
  const protocol = {
    registerSchemesAsPrivileged: vi.fn(),
    handle: vi.fn((scheme: string, fn: ProtocolHandler) => protocolHandlers.set(scheme, fn))
  }
  // 应用菜单（appMenu.ts 有自己的测试）：只记下设了哪一套
  const Menu = { buildFromTemplate: vi.fn((t: unknown) => t), setApplicationMenu: vi.fn() }
  const module = {
    app,
    BrowserWindow: FakeWindow,
    Menu,
    ipcMain,
    dialog,
    net,
    powerMonitor,
    systemPreferences: { subscribeWorkspaceNotification: (name: string, cb: () => void) => void workspace.on(name, cb) },
    protocol,
    session,
    safeStorage: { isEncryptionAvailable: () => false },
    shell: { openExternal: vi.fn() },
    Notification: FakeNotification
  }
  return {
    module,
    Menu,
    Notification: FakeNotification,
    app,
    ipcMain,
    dialog,
    net,
    powerMonitor,
    workspace,
    session,
    protocolHandlers,
    windows,
    alive: () => FakeWindow.getAllWindows()
  }
}

type Electron = ReturnType<typeof makeElectron>
type Win = Electron['windows'][number]

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

let root: string
let userData: string
/** 打开窗口时的刷新（api.app.refreshAll）和定时刷新（core 的 refreshAll）都记在这里 */
let refreshAll: ReturnType<typeof vi.fn>
/** 菜单栏图标（tray.ts 有自己的测试）：记下创建时的参数和调用 */
let tray: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; onEvent: ReturnType<typeof vi.fn>; resumed: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> }
let trayOpts: { fake?: boolean; open(target: { open?: { courseId: string; dir: string }; openBoard?: boolean }): void; refresh(): void; quit(): void } | undefined
/** 传给 createApi 的上下文 */
let apiCtx: { githubApiBase: string; shell: { notify(n: { title: string; body: string; open?: { courseId: string; dir: string }; openMemo?: string }): boolean } } | undefined

async function loadMain(opts: { lock?: boolean } = {}): Promise<Electron> {
  vi.resetModules()
  const e = makeElectron(userData, opts.lock ?? true)
  vi.doMock('electron', () => e.module)
  vi.doMock('../src/main/api', () => ({
    createApi: (ctx: NonNullable<typeof apiCtx>) => {
      apiCtx = ctx
      return { app: { refreshAll } }
    }
  }))
  vi.doMock('../src/main/core/refresh', async (importOriginal) => ({ ...await importOriginal<typeof import('../src/main/core/refresh')>(), refreshAll }))
  vi.doMock('../src/main/tray', () => ({
    createDeadlineTray: (opts: NonNullable<typeof trayOpts>) => {
      trayOpts = opts
      return tray
    }
  }))
  // Startup resource IO is covered by wallpaper.test; keep these window/IPC tests deterministic.
  vi.doMock('../src/main/core/wallpaper', async (importOriginal) => ({
    ...await importOriginal<typeof import('../src/main/core/wallpaper')>(),
    loadBuiltinWallpapers: vi.fn(async () => [])
  }))
  await import('../src/main/index')
  await flush()
  return e
}

function buttonsOf(e: Electron, call = 0): string[] {
  return (e.dialog.showMessageBox.mock.calls[call]?.[1] as { buttons: string[] }).buttons
}

function markUnsaved(e: Electron, win: Win, unsaved = true): void {
  e.ipcMain.emit('unsaved-state', { sender: win.webContents }, unsaved)
}

function replySaveAll(e: Electron, win: Win, ok: boolean): void {
  const req = win.webContents.sent.find(([ch]) => ch === 'save-all-request')
  expect(req).toBeDefined()
  e.ipcMain.emit('save-all-result', { sender: win.webContents }, { id: req![1], ok })
}

beforeEach(() => {
  root = makeTempDir('main-index-')
  userData = join(root, 'userData')
  refreshAll = vi.fn(async () => [])
  vi.stubEnv('SPRINGSENSE_NO_AUTO_REFRESH', '')
  vi.stubEnv('SPRINGSENSE_USER_DATA', '')
  vi.stubEnv('SPRINGSENSE_GITHUB_API_BASE', '')
  vi.stubEnv('SPRINGSENSE_HIDE_WINDOW', '')
  vi.stubEnv('SPRINGSENSE_FAKE_NOTIFICATIONS', '')
  apiCtx = undefined
  tray = { start: vi.fn(), stop: vi.fn(), onEvent: vi.fn(), resumed: vi.fn(), update: vi.fn() }
  trayOpts = undefined
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.doUnmock('electron')
  vi.doUnmock('../src/main/api')
  vi.doUnmock('../src/main/core/refresh')
  vi.doUnmock('../src/main/tray')
  vi.doUnmock('../src/main/core/wallpaper')
  removeDir(root)
})

describe('hwfile:// 协议', () => {
  it('按真实路径校验：指向仓库外的符号链接 → 403，不存在的文件 → 404', async () => {
    const repo = join(root, 'repo')
    const outside = join(root, 'outside')
    mkdirSync(join(repo, 'a'), { recursive: true })
    mkdirSync(outside)
    writeFileSync(join(repo, 'a/ok.txt'), 'ok')
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync(join(outside, 'secret.txt'), join(repo, 'a/link.txt'))
    symlinkSync(outside, join(repo, 'assets'))
    symlinkSync(join(repo, 'a/ok.txt'), join(repo, 'inner-link.txt'))
    mkdirSync(userData, { recursive: true })
    writeFileSync(join(userData, 'config.json'), JSON.stringify({ version: 1, courses: [{ id: 'me__hw', localPath: repo }] }))

    const e = await loadMain()
    const handle = e.protocolHandlers.get('hwfile')!
    const get = (path: string): Promise<Response> => handle({ url: `hwfile://repo/me__hw/${path}`, headers: new Headers() })

    expect((await get('a/link.txt')).status).toBe(403)
    expect((await get('assets/secret.txt')).status).toBe(403)
    expect((await get('../outside/secret.txt')).status).toBe(403)
    expect((await get('a/missing.txt')).status).toBe(404)
    expect((await get('a/ok.txt')).status).toBe(200)
    expect(e.net.fetch).toHaveBeenLastCalledWith(pathToFileURL(realpathSync(join(repo, 'a/ok.txt'))).toString(), expect.anything())
    // 仓库内部的符号链接照常可用
    expect((await get('inner-link.txt')).status).toBe(200)
    expect(e.net.fetch).toHaveBeenCalledTimes(2)
  })

  it('笔记里的图片：按现在的笔记文件夹的编号读；别的编号、文件夹外面的不给', async () => {
    const dir = join(root, 'my-notes')
    mkdirSync(join(dir, 'assets'), { recursive: true })
    writeFileSync(join(dir, 'assets', 'a.png'), 'x')
    writeFileSync(join(root, 'secret.txt'), 's')
    symlinkSync(join(root, 'secret.txt'), join(dir, 'link.png'))
    mkdirSync(userData, { recursive: true })
    writeFileSync(join(userData, 'config.json'), JSON.stringify({ version: 1, courses: [], notesFolder: dir }))
    const e = await loadMain()
    const handle = e.protocolHandlers.get('hwfile')!
    const id = `~notes-${createHash('sha256').update(dir).digest('hex').slice(0, 12)}`
    const get = (courseId: string, path: string): Promise<Response> => handle({ url: `hwfile://repo/${courseId}/${path}`, headers: new Headers() })
    expect((await get(id, 'assets/a.png')).status).toBe(200)
    expect((await get(id, 'link.png')).status).toBe(403)
    expect((await get(id, '..%2Fsecret.txt')).status).toBe(403)
    expect((await get('~notes-000000000000', 'assets/a.png')).status).toBe(404)
    expect(e.net.fetch).toHaveBeenCalledTimes(1)
  })

  it('hwfile://classmate/ 交给同学文件的处理：不读本地文件；不认识的同学 404，网页类型 415', async () => {
    mkdirSync(userData, { recursive: true })
    writeFileSync(join(userData, 'config.json'), JSON.stringify({ version: 1, courses: [{ id: 'me__hw', localPath: join(root, 'repo') }] }))
    const e = await loadMain()
    const handle = e.protocolHandlers.get('hwfile')!
    const get = (url: string): Promise<Response> => handle({ url, headers: new Headers() })
    expect((await get('hwfile://classmate/me__hw/alice/a1/fig.png')).status).toBe(404)
    expect((await get('hwfile://classmate/me__hw/alice/a1/page.html')).status).toBe(415)
    expect(e.net.fetch).not.toHaveBeenCalled()
  })

  it('hwfile://memo/ 交给备忘录的图片：只给 memos.json 里列着的，走不出 memo-images', async () => {
    const at = '2026-10-31T09:00:00.000Z'
    const name = '0123456789abcdef.png'
    mkdirSync(join(userData, 'memo-images', 'm1'), { recursive: true })
    writeFileSync(join(userData, 'memo-images', 'm1', name), Buffer.from('89504e470d0a1a0a', 'hex'))
    writeFileSync(join(userData, 'config.json'), JSON.stringify({ version: 1, courses: [] }))
    writeFileSync(
      join(userData, 'memos.json'),
      JSON.stringify({ version: 1, items: [{ id: 'm1', title: '图', content: '', done: false, createdAt: at, updatedAt: at, remindAt: null, images: [name] }] })
    )
    const e = await loadMain()
    const handle = e.protocolHandlers.get('hwfile')!
    const get = (url: string): Promise<Response> => handle({ url, headers: new Headers() })
    const ok = await get(`hwfile://memo/m1/${name}`)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type')).toBe('image/png')
    expect((await get('hwfile://memo/m1/..%2F..%2Fconfig.json')).status).toBe(404)
    expect((await get('hwfile://memo/m1')).status).toBe(400)
    expect(e.net.fetch).not.toHaveBeenCalled()
  })
})

describe('权限', () => {
  it('拒绝网页的所有权限请求，只放行主页面自己的全屏和写剪贴板（「复制」按钮）；子 frame（壁纸、PDF）一律拒绝', async () => {
    const e = await loadMain()
    const request = e.session.defaultSession.setPermissionRequestHandler.mock.calls[0]?.[0] as
      | ((wc: unknown, permission: string, cb: (ok: boolean) => void, details: { isMainFrame: boolean }) => void)
      | undefined
    const check = e.session.defaultSession.setPermissionCheckHandler.mock.calls[0]?.[0] as
      | ((wc: unknown, permission: string, origin: string, details: { isMainFrame: boolean }) => boolean)
      | undefined
    expect(request).toBeTypeOf('function')
    expect(check).toBeTypeOf('function')
    for (const permission of ['media', 'clipboard-read', 'notifications', 'geolocation', 'openExternal']) {
      const cb = vi.fn()
      request!(null, permission, cb, { isMainFrame: true })
      expect(cb).toHaveBeenCalledWith(false)
      expect(check!(null, permission, 'file://', { isMainFrame: true })).toBe(false)
    }
    const sub = vi.fn()
    request!(null, 'fullscreen', sub, { isMainFrame: false })
    expect(sub).toHaveBeenCalledWith(false)
    const main = vi.fn()
    request!(null, 'fullscreen', main, { isMainFrame: true })
    expect(main).toHaveBeenCalledWith(true)
    // 写剪贴板（navigator.clipboard.writeText）：只有主页面可以；读剪贴板照样不行（上面）
    const write = vi.fn()
    request!(null, 'clipboard-sanitized-write', write, { isMainFrame: true })
    expect(write).toHaveBeenCalledWith(true)
    expect(check!(null, 'clipboard-sanitized-write', 'file://', { isMainFrame: true })).toBe(true)
    const subWrite = vi.fn()
    request!(null, 'clipboard-sanitized-write', subWrite, { isMainFrame: false })
    expect(subWrite).toHaveBeenCalledWith(false)
    expect(check!(null, 'clipboard-sanitized-write', 'sswallpaper://w', { isMainFrame: false })).toBe(false)
  })
})

describe('链接', () => {
  it('窗口从不跳转：网页、邮件链接交给系统打开，本地文件、hwfile: 等不打开；壁纸里打开的一律不管', async () => {
    const e = await loadMain()
    const wc = e.windows[0].webContents
    for (const url of ['http://example.com/a', 'mailto:t@example.com', 'file:///etc/passwd', 'hwfile://repo/c/a.md']) {
      const ev = fakeEvent()
      wc.emit('will-navigate', ev, url)
      expect(ev.defaultPrevented, url).toBe(true)
    }
    const page = { url: 'file:///app/index.html' }
    expect(wc.openHandler!({ url: 'https://example.com/b', referrer: page })).toEqual({ action: 'deny' })
    expect(wc.openHandler!({ url: 'javascript:alert(1)', referrer: page })).toEqual({ action: 'deny' })
    expect(wc.openHandler!({ url: 'https://example.com/c', referrer: { url: 'sswallpaper://w/index.html' } })).toEqual({ action: 'deny' })
    expect(e.module.shell.openExternal.mock.calls.map((c) => c[0])).toEqual(['http://example.com/a', 'mailto:t@example.com', 'https://example.com/b'])
  })

  it('子 frame 只能跳到 hwfile: / about:blank / 壁纸；Chromium 的 PDF 阅读器在自己里面装文档的那一跳也放行（#31），别的 frame 跳到阅读器不行', async () => {
    const e = await loadMain()
    const wc = e.windows[0].webContents
    const viewer = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'
    const prevented = (url: string, parent: string | undefined): boolean => {
      const ev = Object.assign(fakeEvent(), { url, isMainFrame: false, frame: parent === undefined ? null : { parent: { url: parent } } })
      wc.emit('will-frame-navigate', ev)
      return ev.defaultPrevented
    }
    expect(prevented(`${viewer}22b6207f-1fb0-44d2-88ca-765c8ab77154`, `${viewer}index.html`)).toBe(false)
    expect(prevented('hwfile://repo/c/a.pdf', 'file:///app/index.html')).toBe(false)
    expect(prevented('about:blank', 'file:///app/index.html')).toBe(false)
    // 不是阅读器里面的 frame、别的扩展、阅读器里跳到网页：拦下
    expect(prevented(`${viewer}22b6207f-1fb0-44d2-88ca-765c8ab77154`, 'file:///app/index.html')).toBe(true)
    expect(prevented(`${viewer}index.html`, 'sswallpaper://w/index.html')).toBe(true)
    expect(prevented(`${viewer}x`, undefined)).toBe(true)
    expect(prevented('chrome-extension://otherextensionidxxxxxxxxxxxxxxxx/x', `${viewer}index.html`)).toBe(true)
    expect(prevented('https://example.com/', `${viewer}index.html`)).toBe(true)
    expect(prevented('https://example.com/', 'file:///app/index.html')).toBe(true)
  })
})

describe('单实例', () => {
  it('已有实例在运行时直接退出，不建窗口', async () => {
    const e = await loadMain({ lock: false })
    expect(e.app.quit).toHaveBeenCalled()
    expect(e.windows).toHaveLength(0)
  })

  it('已有实例在运行时退出前，把启动器给这个热更新版本记的那次启动退回去', async () => {
    const hot = join(userData, 'hot')
    mkdirSync(hot, { recursive: true })
    const state = (booting: unknown): string => JSON.stringify({ active: '0.2.9', pending: null, bad: [], booting })
    writeFileSync(join(hot, 'state.json'), state({ version: '0.2.9', attempts: 2 }))
    vi.stubEnv('SPRINGSENSE_CODE_SOURCE', 'hot')
    vi.stubEnv('SPRINGSENSE_CODE_VERSION', '0.2.9')
    try {
      await loadMain({ lock: false })
      expect(JSON.parse(readFileSync(join(hot, 'state.json'), 'utf8')).booting).toEqual({ version: '0.2.9', attempts: 1 })
      await loadMain({ lock: false })
      expect(JSON.parse(readFileSync(join(hot, 'state.json'), 'utf8'))).toMatchObject({ active: '0.2.9', bad: [], booting: null })
      // 安装包自带的代码：不动
      writeFileSync(join(hot, 'state.json'), state({ version: '0.2.9', attempts: 1 }))
      vi.stubEnv('SPRINGSENSE_CODE_SOURCE', 'builtin')
      await loadMain({ lock: false })
      expect(JSON.parse(readFileSync(join(hot, 'state.json'), 'utf8')).booting).toEqual({ version: '0.2.9', attempts: 1 })
      // 拿到锁的（真的在启动的）实例绝不退回：不然启动就出错、卡住的版本永远不会被退回
      vi.stubEnv('SPRINGSENSE_CODE_SOURCE', 'hot')
      await loadMain({ lock: true })
      expect(JSON.parse(readFileSync(join(hot, 'state.json'), 'utf8')).booting).toEqual({ version: '0.2.9', attempts: 1 })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('再次启动应用时聚焦已有窗口；没有窗口则新建', async () => {
    const e = await loadMain()
    expect(e.windows).toHaveLength(1)
    e.app.emit('second-instance')
    expect(e.windows).toHaveLength(1)
    expect(e.windows[0].focus).toHaveBeenCalled()
    e.windows[0].close()
    e.app.emit('second-instance')
    expect(e.alive()).toHaveLength(1)
  })
})

describe('应用菜单', () => {
  it('启动时换成自己的应用菜单（appMenu.ts）：没打包时是开发用的那一套', async () => {
    const e = await loadMain()
    const { appMenuTemplate } = await import('../src/main/appMenu')
    expect(e.Menu.setApplicationMenu).toHaveBeenCalledTimes(1)
    expect(e.Menu.setApplicationMenu).toHaveBeenCalledWith(appMenuTemplate(true, process.platform === 'darwin'))
  })
})

describe('打开即刷新', () => {
  it('每个新窗口加载完成都自动刷新（包括 macOS 从 Dock 重新打开窗口）', async () => {
    const e = await loadMain()
    e.windows[0].webContents.emit('did-finish-load')
    expect(refreshAll).toHaveBeenCalledTimes(1)
    e.windows[0].close()
    e.app.emit('activate')
    expect(e.alive()).toHaveLength(1)
    e.alive()[0].webContents.emit('did-finish-load')
    expect(refreshAll).toHaveBeenCalledTimes(2)
  })
})

describe('定时自动刷新', () => {
  // 一"分钟"按 4 毫秒算：默认的 30 分钟 = 120 毫秒
  beforeEach(() => vi.stubEnv('SPRINGSENSE_AUTO_REFRESH_MINUTE_MS', '4'))
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const waitCalled = (n: number): Promise<void> => vi.waitFor(() => expect(refreshAll.mock.calls.length).toBeGreaterThanOrEqual(n), { timeout: 3000 })

  it('应用开着时按间隔自动刷新（不重试 AI 提取失败的作业）；电脑睡眠时停下，醒来后补上', async () => {
    const e = await loadMain()
    await waitCalled(1)
    expect(refreshAll).toHaveBeenLastCalledWith(apiCtx, undefined, { retryFailedExtractions: false, cautiousMerge: true, deferMerge: expect.any(Function) })
    e.powerMonitor.emit('suspend')
    const n = refreshAll.mock.calls.length
    await sleep(300)
    expect(refreshAll).toHaveBeenCalledTimes(n)
    e.powerMonitor.emit('resume')
    await waitCalled(n + 1)
    e.powerMonitor.emit('suspend')
  })

  it('离线、编辑器里有没保存的修改、没有打开的窗口时先不刷新（界面上显示在等什么），条件好了再刷新', async () => {
    const e = await loadMain()
    const { autoRefreshState } = await import('../src/main/core/autoRefresh')
    const waiting = (): string | undefined => autoRefreshState(apiCtx as unknown as AppContext).waiting
    e.net.isOnline.mockReturnValue(false)
    await sleep(300)
    expect(refreshAll).not.toHaveBeenCalled()
    expect(waiting()).toBe('offline')
    e.net.isOnline.mockReturnValue(true)
    markUnsaved(e, e.windows[0])
    await sleep(300)
    expect(refreshAll).not.toHaveBeenCalled()
    expect(waiting()).toBe('unsaved')
    markUnsaved(e, e.windows[0], false)
    e.windows[0].close()
    await sleep(300)
    expect(refreshAll).not.toHaveBeenCalled()
    expect(waiting()).toBe('no-window')
    e.app.emit('activate')
    await waitCalled(1)
    expect(waiting()).toBeUndefined()
    e.powerMonitor.emit('suspend')
  })

  it('SPRINGSENSE_NO_AUTO_REFRESH：不定时刷新，打开窗口时也不刷新', async () => {
    vi.stubEnv('SPRINGSENSE_NO_AUTO_REFRESH', '1')
    const e = await loadMain()
    e.windows[0].webContents.emit('did-finish-load')
    await sleep(300)
    expect(refreshAll).not.toHaveBeenCalled()
  })
})

describe('熄屏、锁屏、睡眠时通知界面（实际用时不算这段）', () => {
  it('只在屏幕真的关了 / 又亮了时各发一次：熄屏后锁屏，要解了锁才算亮', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const e = await loadMain()
    Object.defineProperty(process, 'platform', platform)
    const sent = (): boolean[] =>
      e.windows[0].webContents.sent
        .map((args) => args[1] as { type?: string; on: boolean })
        .filter((x) => x?.type === 'screen')
        .map((x) => x.on)
    e.workspace.emit('NSWorkspaceScreensDidSleepNotification')
    e.powerMonitor.emit('lock-screen')
    e.powerMonitor.emit('suspend')
    expect(sent()).toEqual([false])
    e.powerMonitor.emit('resume')
    e.workspace.emit('NSWorkspaceScreensDidWakeNotification')
    expect(sent()).toEqual([false])
    e.powerMonitor.emit('unlock-screen')
    expect(sent()).toEqual([false, true])
    // 不锁屏、只是熄屏
    e.workspace.emit('NSWorkspaceScreensDidSleepNotification')
    e.workspace.emit('NSWorkspaceScreensDidWakeNotification')
    expect(sent()).toEqual([false, true, false, true])
  })
})

describe('截止提醒的通知', () => {
  it('用主进程的 Notification 发；点了回到窗口并打开那个作业', async () => {
    const e = await loadMain()
    const win = e.windows[0]
    expect(apiCtx!.shell.notify({ title: '还有 2 小时截止：作业 4', body: 'PHY1 · 还没提交', open: { courseId: 'me__2026-PHY1', dir: 'assignment 04' } })).toBe(true)
    const [note] = e.Notification.shown
    expect(note.opts).toEqual({ title: '还有 2 小时截止：作业 4', body: 'PHY1 · 还没提交' })
    note.emit('click')
    expect(win.show).toHaveBeenCalled()
    expect(win.focus).toHaveBeenCalled()
    expect(win.webContents.sent).toContainEqual(['app-event', { type: 'open-assignment', courseId: 'me__2026-PHY1', dir: 'assignment 04' }])
  })

  it('窗口已经关了：新开一个窗口，直接打开那个作业；测试提醒只回到应用', async () => {
    const e = await loadMain()
    e.windows[0].close()
    apiCtx!.shell.notify({ title: 't', body: 'b', open: { courseId: 'me__hw', dir: 'a/b' } })
    e.Notification.shown.at(-1)!.emit('click')
    expect(e.alive()).toHaveLength(1)
    expect(e.alive()[0].loadFile).toHaveBeenCalledWith(expect.stringContaining('index.html'), { hash: '/assignment/me__hw/a%2Fb' })
    apiCtx!.shell.notify({ title: '截止提醒测试', body: 'b' })
    e.Notification.shown.at(-1)!.emit('click')
    expect(e.alive()).toHaveLength(1)
    expect(e.alive()[0].focus).toHaveBeenCalled()
    expect(e.alive()[0].webContents.sent.filter(([ch]) => ch === 'app-event')).toEqual([])
  })

  it('窗口刚建好、页面还没加载完（macOS 点通知时先触发了 activate）：直接加载那个作业的页面', async () => {
    const e = await loadMain()
    e.windows[0].close()
    e.app.emit('activate')
    const win = e.alive()[0]
    win.webContents.isLoading.mockReturnValue(true)
    apiCtx!.shell.notify({ title: 't', body: 'b', open: { courseId: 'me__hw', dir: 'assignment-01' } })
    e.Notification.shown.at(-1)!.emit('click')
    expect(e.alive()).toHaveLength(1)
    expect(win.loadFile).toHaveBeenLastCalledWith(expect.stringContaining('index.html'), { hash: '/assignment/me__hw/assignment-01' })
    expect(win.webContents.sent).toEqual([])
  })

  it('Windows：用安装包的 appId 作为 AppUserModelID（不一致时系统不显示通知）；其它系统不设', async () => {
    expect((await loadMain()).app.setAppUserModelId).not.toHaveBeenCalled()
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    // 假装是 Windows 时 socket 是 \\.\pipe\… 的命名管道：在 macOS 上会在当前文件夹（仓库根目录）里建一个这样名字的 socket 文件，换到临时文件夹
    vi.stubEnv('SPRINGSENSE_AGENT_SOCKET', join(root, 'pipe.sock'))
    try {
      const e = await loadMain()
      const appId = /^appId: (\S+)$/m.exec(readFileSync(join(__dirname, '..', 'electron-builder.yml'), 'utf8'))?.[1]
      expect(appId).toBe('com.springsense.homework')
      expect(e.app.setAppUserModelId).toHaveBeenCalledWith(appId)
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it('备忘提醒：点了回到窗口并打开备忘录、定位到那条备忘；窗口关了就新开一个直接打开；页面还没加载完就直接加载', async () => {
    const e = await loadMain()
    const win = e.windows[0]
    apiCtx!.shell.notify({ title: '备忘提醒：问助教', body: 'b', openMemo: 'm 1' })
    e.Notification.shown.at(-1)!.emit('click')
    expect(win.focus).toHaveBeenCalled()
    expect(win.webContents.sent).toContainEqual(['app-event', { type: 'open-memo', id: 'm 1' }])

    win.webContents.isLoading.mockReturnValue(true)
    e.Notification.shown.at(-1)!.emit('click')
    expect(win.loadFile).toHaveBeenLastCalledWith(expect.stringContaining('index.html'), { hash: '/memos?memo=m%201' })

    win.close()
    e.Notification.shown.at(-1)!.emit('click')
    expect(e.alive()).toHaveLength(1)
    expect(e.alive()[0].loadFile).toHaveBeenCalledWith(expect.stringContaining('index.html'), { hash: '/memos?memo=m%201' })
  })

  it('不支持系统通知时返回 false', async () => {
    const e = await loadMain()
    e.Notification.supported = false
    expect(apiCtx!.shell.notify({ title: 't', body: 'b' })).toBe(false)
    expect(e.Notification.shown).toHaveLength(0)
  })
})

describe('菜单栏图标', () => {
  it('启动时开始；主进程的事件都交给它；醒来、退出时告诉它；点作业和点通知一样打开，窗口关了就新开一个', async () => {
    const e = await loadMain()
    expect(tray.start).toHaveBeenCalledTimes(1)
    expect(trayOpts?.fake).toBe(false)
    ;(apiCtx as unknown as AppContext).emit({ type: 'assignments-changed' })
    expect(tray.onEvent).toHaveBeenCalledWith({ type: 'assignments-changed' })
    e.powerMonitor.emit('resume')
    expect(tray.resumed).toHaveBeenCalledTimes(1)

    const win = e.windows[0]
    trayOpts!.open({ open: { courseId: 'me__hw', dir: 'assignment-01' } })
    expect(win.focus).toHaveBeenCalled()
    expect(win.webContents.sent).toContainEqual(['app-event', { type: 'open-assignment', courseId: 'me__hw', dir: 'assignment-01' }])
    trayOpts!.open({ openBoard: true })
    expect(win.webContents.sent).toContainEqual(['app-event', { type: 'open-board' }])
    trayOpts!.refresh()
    expect(refreshAll).toHaveBeenCalled()

    win.close()
    trayOpts!.open({})
    expect(e.alive()).toHaveLength(1)
    expect(e.alive()[0].loadFile).toHaveBeenCalledWith(expect.stringContaining('index.html'), undefined)

    expect(tray.stop).not.toHaveBeenCalled()
    e.app.emit('will-quit')
    expect(tray.stop).toHaveBeenCalledTimes(1)
  })

  it('E2E（SPRINGSENSE_FAKE_NOTIFICATIONS）：告诉它不建真的图标', async () => {
    vi.stubEnv('SPRINGSENSE_FAKE_NOTIFICATIONS', '1')
    await loadMain()
    expect(trayOpts?.fake).toBe(true)
  })
})

describe('E2E 离线', () => {
  it('SPRINGSENSE_GITHUB_API_BASE：GitHub API 改发到指定地址；没设时是 api.github.com', async () => {
    vi.stubEnv('SPRINGSENSE_GITHUB_API_BASE', 'http://127.0.0.1:4010/')
    await loadMain()
    expect(apiCtx?.githubApiBase).toBe('http://127.0.0.1:4010')
    vi.stubEnv('SPRINGSENSE_GITHUB_API_BASE', '')
    await loadMain()
    expect(apiCtx?.githubApiBase).toBe('https://api.github.com')
  })
})

describe('未保存修改', () => {
  it('没有未保存修改时直接关闭，不询问', async () => {
    const e = await loadMain()
    const win = e.windows[0]
    markUnsaved(e, win)
    markUnsaved(e, win, false)
    win.close()
    expect(win.destroyed).toBe(true)
    expect(e.dialog.showMessageBox).not.toHaveBeenCalled()
  })

  it('有未保存修改：取消 → 窗口保留', async () => {
    const e = await loadMain()
    const win = e.windows[0]
    markUnsaved(e, win)
    e.dialog.showMessageBox.mockResolvedValueOnce({ response: 2, checkboxChecked: false })
    win.close()
    await flush()
    expect(win.destroyed).toBe(false)
    expect(buttonsOf(e)).toEqual(['保存并关闭', '不保存', '取消'])
  })

  it('有未保存修改：不保存 → 关闭', async () => {
    const e = await loadMain()
    const win = e.windows[0]
    markUnsaved(e, win)
    e.dialog.showMessageBox.mockResolvedValueOnce({ response: 1, checkboxChecked: false })
    win.close()
    expect(win.destroyed).toBe(false)
    await flush()
    expect(win.destroyed).toBe(true)
    expect(e.dialog.showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('保存并关闭：渲染进程报告保存成功后才关闭', async () => {
    const e = await loadMain()
    const win = e.windows[0]
    markUnsaved(e, win)
    e.dialog.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    win.close()
    await flush()
    expect(win.destroyed).toBe(false)
    replySaveAll(e, win, true)
    await flush()
    expect(win.destroyed).toBe(true)
  })

  it('保存失败 → 提示错误，窗口保留，下次关闭仍会询问', async () => {
    const e = await loadMain()
    const win = e.windows[0]
    markUnsaved(e, win)
    e.dialog.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    win.close()
    await flush()
    replySaveAll(e, win, false)
    await flush()
    expect(win.destroyed).toBe(false)
    expect(e.dialog.showMessageBox).toHaveBeenCalledTimes(2)
    expect(e.dialog.showMessageBox.mock.calls[1][1]).toMatchObject({ type: 'error', message: '保存失败' })
    win.close()
    await flush()
    expect(e.dialog.showMessageBox).toHaveBeenCalledTimes(3)
    expect(win.destroyed).toBe(false)
  })

  it('渲染进程 10 秒没有回应保存请求 → 提示保存超时，窗口保留；迟到的保存结果不会关闭窗口', async () => {
    const e = await loadMain()
    const win = e.windows[0]
    markUnsaved(e, win)
    vi.useFakeTimers()
    e.dialog.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    win.close()
    await vi.advanceTimersByTimeAsync(9_000)
    expect(e.dialog.showMessageBox).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(e.dialog.showMessageBox).toHaveBeenCalledTimes(2)
    const shown = e.dialog.showMessageBox.mock.calls[1][1] as { type: string; message: string; detail: string }
    expect(shown).toMatchObject({ type: 'error', message: '保存超时' })
    expect(shown.detail).toContain('已取消关闭')
    expect(win.destroyed).toBe(false)
    // 超时之后渲染进程才回复"已保存"：不能据此关闭窗口（用户已被告知取消了关闭）
    replySaveAll(e, win, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(win.destroyed).toBe(false)
    // 仍有未保存修改：下次关闭照常询问
    win.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(e.dialog.showMessageBox).toHaveBeenCalledTimes(3)
    expect(win.destroyed).toBe(false)
  })

  it('⌘Q 时保存超时 → 不退出，提示里写明已取消退出', async () => {
    const e = await loadMain()
    const win = e.windows[0]
    markUnsaved(e, win)
    vi.useFakeTimers()
    e.dialog.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    e.app.quit()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(e.dialog.showMessageBox.mock.calls[1][1]).toMatchObject({ type: 'error', message: '保存超时' })
    expect((e.dialog.showMessageBox.mock.calls[1][1] as { detail: string }).detail).toContain('已取消退出')
    expect(win.destroyed).toBe(false)
    expect(e.app.quit).toHaveBeenCalledTimes(1)
  })

  it('⌘Q 退出：询问后继续退出，不会反复询问', async () => {
    const e = await loadMain()
    const win = e.windows[0]
    markUnsaved(e, win)
    e.dialog.showMessageBox.mockResolvedValueOnce({ response: 1, checkboxChecked: false })
    e.app.quit()
    expect(win.destroyed).toBe(false)
    await flush()
    expect(buttonsOf(e)[0]).toBe('保存并退出')
    expect(e.app.quit).toHaveBeenCalledTimes(2)
    expect(win.destroyed).toBe(true)
    expect(e.dialog.showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('⌘Q 后选择取消：不退出；之后普通关闭窗口也不会触发退出', async () => {
    const e = await loadMain()
    const win = e.windows[0]
    markUnsaved(e, win)
    e.dialog.showMessageBox.mockResolvedValueOnce({ response: 2, checkboxChecked: false })
    e.app.quit()
    await flush()
    expect(win.destroyed).toBe(false)
    e.dialog.showMessageBox.mockResolvedValueOnce({ response: 1, checkboxChecked: false })
    win.close()
    await flush()
    expect(buttonsOf(e, 1)[0]).toBe('保存并关闭')
    expect(win.destroyed).toBe(true)
    expect(e.app.quit).toHaveBeenCalledTimes(1)
  })

  it('关闭时渲染进程的 beforeunload 拦下（主进程尚未收到未保存状态）→ 同样询问后关闭', async () => {
    const e = await loadMain()
    const win = e.windows[0]
    win.blockUnload = true
    e.dialog.showMessageBox.mockResolvedValueOnce({ response: 1, checkboxChecked: false })
    win.close()
    expect(win.destroyed).toBe(false)
    await flush()
    expect(buttonsOf(e)[0]).toBe('保存并关闭')
    expect(win.destroyed).toBe(true)
  })

  it('⌘R 重新加载被 beforeunload 拦下：不保存 → 重新加载；新页面恢复保护', async () => {
    const e = await loadMain()
    const wc = e.windows[0].webContents
    e.dialog.showMessageBox.mockResolvedValueOnce({ response: 1, checkboxChecked: false })
    const first = fakeEvent()
    wc.emit('will-prevent-unload', first)
    expect(first.defaultPrevented).toBe(false)
    await flush()
    expect(buttonsOf(e)[0]).toBe('保存并重新加载')
    expect(wc.reload).toHaveBeenCalledTimes(1)
    const again = fakeEvent()
    wc.emit('will-prevent-unload', again)
    expect(again.defaultPrevented).toBe(true)
    wc.emit('did-navigate')
    const later = fakeEvent()
    wc.emit('will-prevent-unload', later)
    expect(later.defaultPrevented).toBe(false)
  })
})

describe('AI 工具接入', () => {
  it('启动时开好本机的 socket（userData/agent），命令行工具连得上；agent.json 记下 socket（开发运行：不在后台打开应用）', async () => {
    await loadMain()
    const sock = join(userData, 'agent', 's.sock')
    const { AgentClient } = await import('../src/agent/client')
    await vi.waitFor(async () => expect(await new AgentClient(() => ({ socket: sock, launch: null })).call('ping')).toMatchObject({ app: 'SpringSense Homework', protocol: 1 }))
    expect(JSON.parse(readFileSync(join(userData, 'agent', 'agent.json'), 'utf8'))).toMatchObject({ socket: sock, app: null, exec: null })
  })

  it('开发运行（和装好的应用共用数据目录）：装好的应用放好的 agent.json 和小脚本不换成开发用的；socket 照样开着', async () => {
    const dir = join(userData, 'agent')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const packaged = JSON.stringify({ v: 1, socket: join(dir, 's.sock'), app: '/Applications/SpringSense Homework.app', exec: null, version: '0.2.40' })
    writeFileSync(join(dir, 'agent.json'), packaged)
    writeFileSync(join(dir, 'springsense'), '#!/bin/sh\n# packaged\n')
    await loadMain()
    const { AgentClient } = await import('../src/agent/client')
    await vi.waitFor(async () => expect(await new AgentClient(() => ({ socket: join(dir, 's.sock'), launch: null })).call('ping')).toMatchObject({ protocol: 1 }))
    expect(readFileSync(join(dir, 'agent.json'), 'utf8')).toBe(packaged)
    expect(readFileSync(join(dir, 'springsense'), 'utf8')).toBe('#!/bin/sh\n# packaged\n')
  })

  it('命令行工具在后台打开的（--ss-background）：第一个窗口先不显示；点 Dock 图标（activate）再显示', async () => {
    process.argv.push('--ss-background')
    try {
      const e = await loadMain()
      const win = e.windows[0]
      win.emit('ready-to-show')
      expect(win.show).not.toHaveBeenCalled()
      e.app.emit('activate')
      expect(win.show).toHaveBeenCalledTimes(1)
      expect(e.windows).toHaveLength(1)
      // 只显示这一次（之后的 activate 照常）
      e.app.emit('did-become-active')
      expect(win.show).toHaveBeenCalledTimes(1)
    } finally {
      process.argv.splice(process.argv.indexOf('--ss-background'), 1)
    }
    // ⌘Tab 切过来（应用变成当前的应用）：也显示
    process.argv.push('--ss-background')
    try {
      const e = await loadMain()
      const win = e.windows[0]
      win.emit('ready-to-show')
      expect(win.show).not.toHaveBeenCalled()
      e.app.emit('did-become-active')
      expect(win.show).toHaveBeenCalledTimes(1)
    } finally {
      process.argv.splice(process.argv.indexOf('--ss-background'), 1)
    }
    const e = await loadMain()
    e.windows[0].emit('ready-to-show')
    expect(e.windows[0].show).toHaveBeenCalledTimes(1)
  })
})
