import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { Api } from '@shared/api'
import { errorDetail } from './core/errors'

/** 只接受应用主页面（不接受壁纸等子 frame）的调用；返回 { ok, value } / { ok: false, error, detail } */
async function reply(event: IpcMainInvokeEvent, label: string, run: () => Promise<unknown>): Promise<unknown> {
  try {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error('仅允许应用主页面调用接口')
    return { ok: true, value: await run() }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[api] ${label} failed:`, err)
    return { ok: false, error: message, detail: errorDetail(err) }
  }
}

/** 单一 IPC 通道：渲染进程 invoke('api', 'namespace.method', ...args)，返回 { ok, value } / { ok: false, error, detail } */
export function registerApi(api: Api): void {
  ipcMain.handle('api', (event, channel: unknown, ...args: unknown[]) =>
    reply(event, String(channel), async () => {
      if (typeof channel !== 'string') throw new Error('无效的调用')
      const [ns, method] = channel.split('.')
      if (!ns || !method || ns in Object.prototype || method in Object.prototype) throw new Error(`未知接口 ${channel}`)
      const target = (api as unknown as Record<string, Record<string, unknown>>)[ns]
      const fn = target?.[method]
      if (typeof fn !== 'function') throw new Error(`未知接口 ${channel}`)
      return (fn as (...a: unknown[]) => Promise<unknown>).apply(target, args)
    })
  )
}

/**
 * 拖进来的本地文件复制到课程仓库：只有 preload 的 bridge.importFiles 用这个通道，路径是 preload 用 webUtils 从 File 取得的。
 * 通用的 'api' 通道里没有按路径复制的接口，渲染进程不能自己指定复制电脑上的哪个文件。dir：作业文件夹（复制进来的记到它的撤销历史里）
 */
export function registerFileImport(importPaths: (courseId: string, destDir: string, paths: string[], dir: string) => Promise<unknown>): void {
  ipcMain.handle('import-files', (event, courseId: unknown, destDir: unknown, paths: unknown, dir: unknown) =>
    reply(event, 'files.importPaths', async () => {
      if (typeof courseId !== 'string' || typeof destDir !== 'string' || typeof dir !== 'string' || !Array.isArray(paths) || !paths.every((p) => typeof p === 'string'))
        throw new Error('无效的调用')
      return importPaths(courseId, destDir, paths, dir)
    })
  )
}
