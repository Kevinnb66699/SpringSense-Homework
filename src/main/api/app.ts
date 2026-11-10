import { mkdirSync } from 'node:fs'
import type { Api } from '@shared/api'
import { ringLuma } from '@shared/backdrop'
import { externalUrl } from '@shared/externalUrl'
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
      const target = externalUrl(url)
      if (!target) throw new UserError('只能打开网页或邮件链接')
      await ctx.shell.openExternal(target)
    },
    async revealReposRoot() {
      // 还没添加过课程时目录可能不存在
      const root = reposRoot(ctx)
      mkdirSync(root, { recursive: true })
      await ctx.shell.openPath(root)
    },
    async sampleBackdrop(rects) {
      if (!Array.isArray(rects) || rects.length > 64) throw new UserError('参数不对')
      const shot = ctx.shell.captureWindow ? await ctx.shell.captureWindow() : null
      if (!shot || !shot.cssWidth) return null
      const scale = shot.width / shot.cssWidth
      return rects.map((r) =>
        r && [r.x, r.y, r.width, r.height].every((v) => typeof v === 'number' && Number.isFinite(v)) ? ringLuma(shot, scale, r) : null
      )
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
