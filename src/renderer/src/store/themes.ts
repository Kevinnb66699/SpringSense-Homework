import { create } from 'zustand'
import type { ThemeItem, ThemeList } from '@shared/themes'
import { api } from '../lib/api'

interface ThemesStore {
  /** 主题工坊的主题；还没读到为 null */
  list: ThemeList | null
  loading: boolean
  /** 读不到（之前也没读到过；读到过的话在 list.stale 里） */
  error: string | null
  /** 刚删掉的：马上从列表里拿掉；删之前就开始读的列表里还有也不要，主进程读到的也没了就不再记着 */
  removed: number[]
  /** force：马上重新读（顶栏「刷新」、「重试」）；不然主进程 30 秒内读过的直接用 */
  load(force?: boolean): Promise<void>
  /** 发布、更新、点 👍 之后：主进程返回的这一个写回列表（位置不变；front = 新发布的，放在最前面） */
  put(item: ThemeItem, front?: boolean): void
  markRemoved(number: number): void
}

let seq = 0
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export const useThemes = create<ThemesStore>()((set, get) => ({
  list: null,
  loading: false,
  error: null,
  removed: [],
  async load(force = false) {
    const my = ++seq
    set({ loading: true })
    try {
      const list = await api.themes.list({ force })
      if (my !== seq) return
      const removed = get().removed.filter((n) => list.items.some((i) => i.number === n))
      set({ list: { ...list, items: list.items.filter((i) => !removed.includes(i.number)) }, loading: false, error: null, removed })
    } catch (err) {
      if (my === seq) set({ loading: false, error: message(err) })
    }
  },
  put(item, front = false) {
    const list = get().list
    if (!list) return
    // 这之前开始读的列表里还是改之前的：不要它了
    seq++
    const others = list.items.filter((i) => i.number !== item.number)
    const items = front || others.length === list.items.length ? [item, ...others] : list.items.map((i) => (i.number === item.number ? item : i))
    set({ list: { ...list, items }, loading: false })
  },
  markRemoved(number) {
    const list = get().list
    set({ removed: [...get().removed, number], list: list && { ...list, items: list.items.filter((i) => i.number !== number) } })
  }
}))
