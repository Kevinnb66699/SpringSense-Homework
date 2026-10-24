import { create } from 'zustand'
import { sortMemos } from '@shared/memos'
import type { Memo } from '@shared/types'
import { api } from '../lib/api'

interface MemosStore {
  /** 按备忘录的顺序排好（没完成的在前） */
  items: Memo[]
  loaded: boolean
  error: string | null
  /** 重新读（memos-changed 事件） */
  load(): Promise<void>
  /** 用接口返回的最新一条就地替换，没有就加上 */
  upsert(memo: Memo): void
  drop(id: string): void
}

let seq = 0

export const useMemos = create<MemosStore>()((set, get) => ({
  items: [],
  loaded: false,
  error: null,
  async load() {
    const my = ++seq
    try {
      const items = await api.memos.list()
      if (my === seq) set({ items, loaded: true, error: null })
    } catch (err) {
      if (my === seq) set({ loaded: true, error: err instanceof Error ? err.message : String(err) })
    }
  },
  upsert(memo) {
    const items = get().items
    set({ items: sortMemos(items.some((m) => m.id === memo.id) ? items.map((m) => (m.id === memo.id ? memo : m)) : [...items, memo]) })
  },
  drop(id) {
    set({ items: get().items.filter((m) => m.id !== id) })
  }
}))
