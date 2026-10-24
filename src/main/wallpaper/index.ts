import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, dialog, net, protocol, shell } from 'electron'
import * as electron from 'electron'
import type { Api } from '@shared/api'
import { WALLPAPER_SCHEME, WALLPAPER_PLAYER_PATH, validWallpaperId } from '@shared/wallpaper'
import { WallpaperLibrary } from '../core/wallpaper'
import { playerHtml, playerScript } from './player'

export function registerWallpaperProtocol(library: WallpaperLibrary): void {
  // 不让壁纸加载网上的东西、也不能 fetch / WebSocket 出去（不允许 https:）。WebRTC 不归 CSP 管，只在窗口上关了直接走 UDP（见 createWindow）
  const csp = "default-src 'none'; script-src sswallpaper: 'unsafe-inline' 'unsafe-eval' blob:; style-src sswallpaper: 'unsafe-inline'; img-src sswallpaper: data: blob:; media-src sswallpaper: blob:; connect-src sswallpaper:; font-src sswallpaper: data:; frame-src sswallpaper: blob:; worker-src sswallpaper: blob:; object-src 'none'; base-uri sswallpaper:; form-action 'none'"
  protocol.handle(WALLPAPER_SCHEME, async request => {
    try {
      const url = new URL(request.url), path = decodeURIComponent(url.pathname).replace(/^\//, '')
      const headers = { 'Access-Control-Allow-Origin': '*', 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' }
      if (request.method === 'OPTIONS') return new Response(null, { headers: { ...headers, 'Access-Control-Allow-Headers': 'Range', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' } })
      if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 })
      if (path.startsWith(WALLPAPER_PLAYER_PATH + '/')) {
        if (!validWallpaperId(url.hostname) || !library.get().items.some(item => item.id === url.hostname)) return new Response(null, { status: 404 })
        const playerAsset = path.slice(WALLPAPER_PLAYER_PATH.length + 1)
        if (playerAsset === 'index.html') return new Response(playerHtml, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } })
        if (playerAsset === 'player.js') return new Response(playerScript, { headers: { ...headers, 'Content-Type': 'text/javascript' } })
        if (playerAsset === 'engine.js') return new Response(await readFile(join(__dirname, 'wallpaper/engine.js')), { headers: { ...headers, 'Content-Type': 'text/javascript' } })
        return new Response(null, { status: 404 })
      }
      if (path === 'project.json') {
        const project = await library.project(url.hostname)
        if (project) return new Response(JSON.stringify(project), { headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } })
      }
      const file = await library.asset(url.hostname, path)
      if (!file) return new Response(null, { status: 404 })
      const response = await net.fetch(pathToFileURL(file).href, { headers: request.headers, method: request.method })
      const result = new Headers(response.headers)
      for (const [key, value] of Object.entries(headers)) result.set(key, value)
      return new Response(response.body, { status: response.status, headers: result })
    } catch { return new Response(null, { status: 400 }) }
  })
}

export function createWallpaperApi(library: WallpaperLibrary): Api['wallpaper'] {
  let suspended = false
  // Some test doubles and older Electron environments do not expose powerMonitor.
  const powerMonitor = 'powerMonitor' in electron ? electron.powerMonitor : undefined
  powerMonitor?.on('suspend', () => { suspended = true })
  powerMonitor?.on('resume', () => { suspended = false })
  let tail: Promise<unknown> = Promise.resolve()
  const serial = <T>(action: () => T | Promise<T>): Promise<T> => {
    const result = tail.then(action); tail = result.catch(() => {}); return result
  }
  return {
    get: async () => library.get(),
    save: settings => serial(() => library.save(settings)),
    edit: (id, patch) => serial(() => library.edit(id, patch)),
    remove: id => serial(() => library.remove(id, path => shell.trashItem(path))),
    import: folder => serial(async () => {
      const result = await dialog.showOpenDialog({ title: folder ? '导入壁纸文件夹 / Wallpaper Engine 项目' : '导入图片或视频壁纸', properties: folder ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'], ...(folder ? {} : { filters: [{ name: '图片和视频', extensions: ['jpg','jpeg','png','webp','gif','avif','bmp','svg','mp4','webm','mov','m4v','mkv'] }] }) })
      return result.canceled ? { state: library.get(), imported: 0, errors: [] } : library.import(result.filePaths)
    }),
    exportPreset: () => serial(async () => {
      const result = await dialog.showSaveDialog({ title: '导出外观预设', defaultPath: 'SpringSense-appearance.json', filters: [{ name: '外观预设', extensions: ['json'] }] })
      if (result.canceled || !result.filePath) return false
      const { writeFile } = await import('node:fs/promises')
      await writeFile(result.filePath, library.exportPreset(), 'utf8'); return true
    }),
    importPreset: () => serial(async () => {
      const result = await dialog.showOpenDialog({ title: '导入外观预设', properties: ['openFile'], filters: [{ name: '外观预设', extensions: ['json'] }] })
      if (result.canceled) return library.get()
      const { stat } = await import('node:fs/promises')
      if ((await stat(result.filePaths[0])).size > 200_000) throw new Error('预设文件过大')
      return library.importPreset(await readFile(result.filePaths[0], 'utf8'))
    }),
    runtime: async () => ({ visible: BrowserWindow.getAllWindows().some(w => w.isVisible() && !w.isMinimized()), onBattery: powerMonitor?.isOnBatteryPower() ?? false, suspended })
  }
}
