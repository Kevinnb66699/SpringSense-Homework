import { create } from 'zustand'
import type { AssignmentInfo } from '@shared/types'
import { api } from '../lib/api'

/** 课程筛选里的「我的」：自己添加的、不属于任何课的作业，和课程 id 一起放在 courseIds 里（课程 id 里没有 @，不会重） */
export const MINE = '@mine'

export interface DashboardFilter {
  tab: 'ongoing' | 'history'
  courseIds: string[] // 空 = 全部；可以有 MINE
  showHidden: boolean
}

interface AssignmentsStore {
  items: AssignmentInfo[]
  loading: boolean
  loaded: boolean
  error: string | null
  /** 看板的筛选条件放在 store 里，从工作区返回时保持不变 */
  filter: DashboardFilter
  load(): Promise<void>
  /** 300ms 防抖的 load，用于 assignments-changed 事件 */
  scheduleLoad(): void
  /** 用接口返回的最新信息就地替换一项 */
  upsert(item: AssignmentInfo): void
  /** 工作区报上实际用时后，更新看板上这份作业的「已花」时间（不必重新读取整个列表） */
  setSpent(key: string, spentMs: number): void
  setFilter(patch: Partial<DashboardFilter>): void
}

let seq = 0
let timer: ReturnType<typeof setTimeout> | undefined

export const useAssignments = create<AssignmentsStore>()((set, get) => ({
  items: [],
  loading: false,
  loaded: false,
  error: null,
  filter: { tab: 'ongoing', courseIds: [], showHidden: false },
  async load() {
    const my = ++seq
    set({ loading: true })
    try {
      const items = await api.assignments.list()
      if (my === seq) set({ items, loading: false, loaded: true, error: null })
    } catch (err) {
      if (my === seq) set({ loading: false, loaded: true, error: err instanceof Error ? err.message : String(err) })
    }
  },
  scheduleLoad() {
    clearTimeout(timer)
    timer = setTimeout(() => void get().load(), 300)
  },
  upsert(item) {
    const items = get().items
    const i = items.findIndex((a) => a.key === item.key)
    if (i < 0) return
    set({ items: items.map((a, j) => (j === i ? item : a)) })
  },
  setSpent(key, spentMs) {
    const items = get().items
    if (!items.some((a) => a.key === key)) return
    set({ items: items.map((a) => (a.key === key ? { ...a, time: { ...a.time, spentMs } } : a)) })
  },
  setFilter(patch) {
    set({ filter: { ...get().filter, ...patch } })
  }
}))
