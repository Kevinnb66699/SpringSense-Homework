import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, net, protocol, safeStorage, shell } from 'electron'
import { FILE_SCHEME, fromFileUrl } from '@shared/fileUrl'
import type { AppEvent } from '@shared/types'
import { createApi } from './api'
import { createContext, type AppContext, type SecretCodec } from './core/context'
import { registerApi } from './ipc'

app.setName('SpringSense Homework')
// E2E 测试用独立的数据目录
if (process.env.SPRINGSENSE_USER_DATA) app.setPath('userData', process.env.SPRINGSENSE_USER_DATA)

protocol.registerSchemesAsPrivileged([
  { scheme: FILE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

let mainWindow: BrowserWindow | null = null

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

function emit(event: AppEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app-event', event)
}

function registerFileProtocol(ctx: AppContext): void {
  protocol.handle(FILE_SCHEME, async (req) => {
    const parsed = fromFileUrl(req.url)
    if (!parsed) return new Response('bad request', { status: 400 })
    const course = ctx.config.course(parsed.courseId)
    if (!course) return new Response('not found', { status: 404 })
    const root = resolve(course.localPath)
    const abs = resolve(root, parsed.path)
    if (abs !== root && !abs.startsWith(root + sep)) return new Response('forbidden', { status: 403 })
    return net.fetch(pathToFileURL(abs).toString(), { headers: req.headers })
  })
}

function createWindow(): void {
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
      contextIsolation: true
    }
  })
  const win = mainWindow
  win.on('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url === win.webContents.getURL()) return
    e.preventDefault()
    if (url.startsWith('https://')) void shell.openExternal(url)
  })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

app.whenReady().then(() => {
  const ctx = createContext({
    userData: app.getPath('userData'),
    home: homedir(),
    secrets,
    emit,
    shell: {
      trash: (abs) => shell.trashItem(abs),
      reveal: (abs) => shell.showItemInFolder(abs),
      async openPath(abs) {
        const err = await shell.openPath(abs)
        if (err) throw new Error(err)
      },
      async openExternal(url) {
        if (!url.startsWith('https://')) throw new Error('只允许打开 https 链接')
        await shell.openExternal(url)
      }
    }
  })
  registerFileProtocol(ctx)
  const api = createApi(ctx)
  registerApi(api)
  createWindow()
  // 每次打开应用自动刷新（同步课程库 + 提取作业信息）
  if (!process.env.SPRINGSENSE_NO_AUTO_REFRESH) {
    mainWindow?.webContents.once('did-finish-load', () => {
      api.app.refreshAll().catch((err) => console.error('[startup refresh]', err))
    })
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
