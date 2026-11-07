import type { Api } from '@shared/api'
import type { OpenTabs, OpenTabsGroup } from '@shared/types'
import { UserError } from '../core/errors'

/** 一个作业最多记这么多个标签 */
const MAX_TABS = 200

const isPaths = (v: unknown): v is string[] => Array.isArray(v) && v.every((p) => typeof p === 'string')
const isGroup = (g: unknown): g is OpenTabsGroup => {
  if (!g || typeof g !== 'object') return false
  const { paths, active } = g as Partial<OpenTabsGroup>
  return isPaths(paths) && (active === null || active === undefined || typeof active === 'string')
}
/** 当前标签不在这一栏里时记成 null */
const activeIn = (paths: string[], active: unknown): string | null => (typeof active === 'string' && paths.includes(active) ? active : null)

/**
 * 作业工作区里打开过的标签：每个作业一份，只放在主进程的内存里（渲染进程的内存跟着窗口走，关了窗口、重新加载页面就没了）。
 * 应用一直开着就一直记着，退出应用就忘了；不写到磁盘。
 * 分成两栏时还记两栏各自的标签、当前标签和焦点在哪一栏：一个文件只记在一栏里（重复的留在左边），有一栏空了就按一栏记（和以前一样只有 paths / active）
 */
export function createTabsApi(): Api['tabs'] {
  const all = new Map<string, OpenTabs>()
  return {
    get: async (key) => all.get(key) ?? null,
    async set(key, tabs) {
      if (typeof key !== 'string' || !key || !isPaths(tabs?.paths)) throw new UserError('参数不对')
      const { groups, focused } = tabs
      if (groups !== undefined && !(Array.isArray(groups) && groups.length === 2 && groups.every(isGroup))) throw new UserError('参数不对')
      if (focused !== undefined && focused !== 0 && focused !== 1) throw new UserError('参数不对')
      if (!groups) {
        const paths = [...new Set(tabs.paths)].slice(0, MAX_TABS)
        if (!paths.length) all.delete(key)
        else all.set(key, { paths, active: activeIn(paths, tabs.active) })
        return
      }
      const seen = new Set<string>()
      const once = (paths: string[]): string[] => paths.filter((p) => !seen.has(p) && !!seen.add(p))
      const left = once(groups[0].paths).slice(0, MAX_TABS)
      const right = once(groups[1].paths).slice(0, MAX_TABS - left.length)
      if (!left.length || !right.length) {
        const [paths, g] = left.length ? [left, groups[0]] : [right, groups[1]]
        if (!paths.length) all.delete(key)
        else all.set(key, { paths, active: activeIn(paths, g.active) })
        return
      }
      const at = focused === 1 ? 1 : 0
      const kept: [OpenTabsGroup, OpenTabsGroup] = [
        { paths: left, active: activeIn(left, groups[0].active) },
        { paths: right, active: activeIn(right, groups[1].active) }
      ]
      all.set(key, { paths: [...left, ...right], active: kept[at].active, groups: kept, focused: at })
    }
  }
}
