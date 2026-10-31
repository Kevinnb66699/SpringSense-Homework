import type { Api } from '@shared/api'
import type { OpenTabs } from '@shared/types'
import { UserError } from '../core/errors'

/** 一个作业最多记这么多个标签 */
const MAX_TABS = 200

/**
 * 作业工作区里打开过的标签：每个作业一份，只放在主进程的内存里（渲染进程的内存跟着窗口走，关了窗口、重新加载页面就没了）。
 * 应用一直开着就一直记着，退出应用就忘了；不写到磁盘
 */
export function createTabsApi(): Api['tabs'] {
  const all = new Map<string, OpenTabs>()
  return {
    get: async (key) => all.get(key) ?? null,
    async set(key, tabs) {
      if (typeof key !== 'string' || !key || !Array.isArray(tabs?.paths) || !tabs.paths.every((p) => typeof p === 'string'))
        throw new UserError('参数不对')
      const paths = [...new Set(tabs.paths)].slice(0, MAX_TABS)
      if (!paths.length) {
        all.delete(key)
        return
      }
      all.set(key, { paths, active: typeof tabs.active === 'string' && paths.includes(tabs.active) ? tabs.active : null })
    }
  }
}
