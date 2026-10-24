import { create } from 'zustand'
import type { RefreshState, SyncResult } from '@shared/types'
import { api } from '../lib/api'
import { useClassmates } from './classmates'

interface RefreshStore {
  state: RefreshState
  /** 最近一次刷新（启动时的自动刷新或手动刷新）的结果；null = 本次打开应用后还没有刷新完成过 */
  results: SyncResult[] | null
  /** 收到的"刷新完成"事件数（全局刷新据此在每次刷新结束时提示 notice） */
  finished: number
  load(): Promise<void>
  setState(state: RefreshState): void
  refreshAll(): Promise<SyncResult[]>
}

export const useRefresh = create<RefreshStore>()((set) => ({
  state: { running: false, lastAt: null },
  results: null,
  finished: 0,
  async load() {
    try {
      const state = await api.app.getRefreshState()
      set(state.results ? { state, results: state.results } : { state })
    } catch (err) {
      console.error('getRefreshState failed', err)
    }
  },
  setState(state) {
    // 只有刷新结束的事件带 results；刷新中保留上一次的结果
    set((s) => (state.results ? { state, results: state.results, finished: s.finished + 1 } : { state }))
  },
  async refreshAll() {
    const results = await api.app.refreshAll()
    set({ results })
    // 手动刷新时同学的提交情况也重新查（后台进行，不等它）
    void useClassmates.getState().refresh()
    return results
  }
}))
