import { create } from 'zustand'
import type { ManualAssignment } from '@shared/manualAssignments'
import { api } from '../lib/api'

interface ManualStore {
  /** 手动添加的作业（新建的在前）；每一期的卡片由看板按当前时间算（shared/manualAssignments.ts 的 manualCards） */
  items: ManualAssignment[]
  loaded: boolean
  error: string | null
  /** 重新读（manual-assignments-changed 事件） */
  load(): Promise<void>
  /** 用接口返回的最新一个就地替换，没有就加在最前面 */
  upsert(item: ManualAssignment): void
  drop(id: string): void
}

let seq = 0

export const useManual = create<ManualStore>()((set, get) => ({
  items: [],
  loaded: false,
  error: null,
  async load() {
    const my = ++seq
    try {
      const items = await api.manual.list()
      if (my === seq) set({ items, loaded: true, error: null })
    } catch (err) {
      if (my === seq) set({ loaded: true, error: err instanceof Error ? err.message : String(err) })
    }
  },
  upsert(item) {
    const items = get().items
    set({ items: items.some((m) => m.id === item.id) ? items.map((m) => (m.id === item.id ? item : m)) : [item, ...items] })
  },
  drop(id) {
    set({ items: get().items.filter((m) => m.id !== id) })
  }
}))
