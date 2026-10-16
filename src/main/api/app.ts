import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { UserError } from '../core/errors'
import { refreshAll } from '../core/refresh'

export function createAppApi(ctx: AppContext): Api['app'] {
  return {
    refreshAll: () => refreshAll(ctx),
    getRefreshState: async () => ctx.runtime.refresh,
    async openExternal(url) {
      if (typeof url !== 'string' || !url.startsWith('https://')) throw new UserError('只能打开 https 链接')
      await ctx.shell.openExternal(url)
    }
  }
}
