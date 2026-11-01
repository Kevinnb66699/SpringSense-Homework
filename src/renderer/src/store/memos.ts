import { create } from 'zustand'
import { sortMemos } from '@shared/memos'
import type { Memo } from '@shared/types'
import { api } from '../lib/api'

interface MemosStore {
  /** 按备忘录的顺序排好（没完成的在前） */
  items: Memo[]
  loaded: boolean
  error: string | null
  /** 打了勾的马上排到最下面（存在主进程的配置里）；null = 还没选过（第一次打勾时问），读出来之前也是 null */
  autoSort: boolean | null
  /** 重新读（memos-changed 事件） */
  load(): Promise<void>
  /** 用接口返回的最新一条就地替换，没有就加上 */
  upsert(memo: Memo): void
  drop(id: string): void
  /** 改「完成的自动排到最下面」：先在界面上改，存不进去改回来并抛错 */
  setAutoSort(on: boolean): Promise<void>
}

let seq = 0
let prefSeq = 0

export const useMemos = create<MemosStore>()((set, get) => ({
  items: [],
  loaded: false,
  error: null,
  autoSort: null,
  async load() {
    const my = ++seq
    const myPref = prefSeq
    try {
      const [items, prefs] = await Promise.all([api.memos.list(), api.memos.prefs()])
      if (my !== seq) return
      // 读的时候改了偏好：以改的为准
      set({ items, loaded: true, error: null, ...(myPref === prefSeq ? { autoSort: prefs.autoSort } : {}) })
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
  },
  async setAutoSort(on) {
    const before = get().autoSort
    const my = ++prefSeq
    set({ autoSort: on })
    try {
      const prefs = await api.memos.setAutoSort(on)
      if (my === prefSeq) set({ autoSort: prefs.autoSort })
    } catch (err) {
      if (my === prefSeq) set({ autoSort: before })
      throw err
    }
  }
}))
