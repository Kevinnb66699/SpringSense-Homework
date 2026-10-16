import { create } from 'zustand'
import type { RefreshState, SyncResult } from '@shared/types'
import { api } from '../lib/api'

interface RefreshStore {
  state: RefreshState
  /** 最近一次手动刷新的结果；null = 本次打开应用后还没手动刷新过 */
  results: SyncResult[] | null
  load(): Promise<void>
  setState(state: RefreshState): void
  refreshAll(): Promise<SyncResult[]>
}

export const useRefresh = create<RefreshStore>()((set) => ({
  state: { running: false, lastAt: null },
  results: null,
  async load() {
    try {
      set({ state: await api.app.getRefreshState() })
    } catch (err) {
      console.error('getRefreshState failed', err)
    }
  },
  setState(state) {
    set({ state })
  },
  async refreshAll() {
    const results = await api.app.refreshAll()
    set({ results })
    return results
  }
}))
