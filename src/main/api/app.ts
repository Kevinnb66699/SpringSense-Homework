import { mkdirSync } from 'node:fs'
import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { UserError } from '../core/errors'
import { refreshAll } from '../core/refresh'
import type { Updater } from '../core/updater'

export function createAppApi(ctx: AppContext, updater: Updater): Api['app'] {
  return {
    refreshAll: () => refreshAll(ctx),
    getRefreshState: async () => ctx.runtime.refresh,
    async openExternal(url) {
      if (typeof url !== 'string' || !url.startsWith('https://')) throw new UserError('只能打开 https 链接')
      await ctx.shell.openExternal(url)
    },
    async revealReposRoot() {
      // 还没添加过课程时目录可能不存在
      mkdirSync(ctx.paths.repos, { recursive: true })
      await ctx.shell.openPath(ctx.paths.repos)
    },
    getUpdateState: async () => updater.getState(),
    checkForUpdates: () => updater.check(),
    restartToUpdate: async () => updater.restart(),
    reportReady: async () => updater.reportReady()
  }
}
