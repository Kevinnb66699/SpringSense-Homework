import { mkdirSync } from 'node:fs'
import type { Api } from '@shared/api'
import { autoRefreshState } from '../core/autoRefresh'
import { reposRoot, type AppContext } from '../core/context'
import { UserError } from '../core/errors'
import { refreshAll } from '../core/refresh'
import type { Updater } from '../core/updater'

export function createAppApi(ctx: AppContext, updater: Updater): Api['app'] {
  return {
    refreshAll: () => refreshAll(ctx),
    getRefreshState: async () => ctx.runtime.refresh,
    getAutoRefreshState: async () => autoRefreshState(ctx),
    async openExternal(url) {
      if (typeof url !== 'string' || !url.startsWith('https://')) throw new UserError('只能打开 https 链接')
      await ctx.shell.openExternal(url)
    },
    async revealReposRoot() {
      // 还没添加过课程时目录可能不存在
      const root = reposRoot(ctx)
      mkdirSync(root, { recursive: true })
      await ctx.shell.openPath(root)
    },
    async pickFolder(opts) {
      if (!opts || typeof opts.title !== 'string') throw new UserError('参数不对')
      return ctx.shell.pickFolder({ title: opts.title, defaultPath: typeof opts.defaultPath === 'string' ? opts.defaultPath : undefined })
    },
    async pickFolders(opts) {
      if (!opts || typeof opts.title !== 'string') throw new UserError('参数不对')
      return ctx.shell.pickFolders({ title: opts.title, defaultPath: typeof opts.defaultPath === 'string' ? opts.defaultPath : undefined })
    },
    getUpdateState: async () => updater.getState(),
    checkForUpdates: () => updater.check(),
    restartToUpdate: async () => updater.restart(),
    reportReady: async () => updater.reportReady(),
    idleMs: async () => ctx.shell.idleMs()
  }
}
