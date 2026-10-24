import { ipcMain } from 'electron'
import type { Api } from '@shared/api'
import { errorDetail } from './core/errors'

/** 单一 IPC 通道：渲染进程 invoke('api', 'namespace.method', ...args)，返回 { ok, value } / { ok: false, error, detail } */
export function registerApi(api: Api): void {
  ipcMain.handle('api', async (event, channel: unknown, ...args: unknown[]) => {
    try {
      if (event.senderFrame !== event.sender.mainFrame) throw new Error('仅允许应用主页面调用接口')
      if (typeof channel !== 'string') throw new Error('无效的调用')
      const [ns, method] = channel.split('.')
      if (!ns || !method || ns in Object.prototype || method in Object.prototype) throw new Error(`未知接口 ${channel}`)
      const target = (api as unknown as Record<string, Record<string, unknown>>)[ns]
      const fn = target?.[method]
      if (typeof fn !== 'function') throw new Error(`未知接口 ${channel}`)
      const value = await (fn as (...a: unknown[]) => Promise<unknown>).apply(target, args)
      return { ok: true, value }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error(`[api] ${String(channel)} failed:`, err)
      return { ok: false, error: message, detail: errorDetail(err) }
    }
  })
}
