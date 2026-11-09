import { create } from 'zustand'
import type { AutoRefreshState, RefreshState, SyncResult } from '@shared/types'
import { api } from '../lib/api'
import { useClassmates } from './classmates'

interface RefreshStore {
  state: RefreshState
  /** 定时自动刷新的间隔和下一次的时间；null = 还没读到 */
  auto: AutoRefreshState | null
  /** 最近一次刷新（启动时的自动刷新或手动刷新）的结果；null = 本次打开应用后还没有刷新完成过 */
  results: SyncResult[] | null
  /** 收到的"刷新完成"事件数（全局刷新据此在每次刷新结束时提示 notice） */
  finished: number
  /** 开始了几次刷新（顶栏「刷新」、定时自动刷新）：作业广场页面据此一起重新读 */
  started: number
  load(): Promise<void>
  setState(state: RefreshState): void
  setAuto(auto: AutoRefreshState): void
  refreshAll(): Promise<SyncResult[]>
}

export const useRefresh = create<RefreshStore>()((set) => ({
  state: { running: false, lastAt: null },
  auto: null,
  results: null,
  finished: 0,
  started: 0,
  async load() {
    try {
      const state = await api.app.getRefreshState()
      set(state.results ? { state, results: state.results } : { state })
    } catch (err) {
      console.error('getRefreshState failed', err)
    }
    try {
      const auto = await api.app.getAutoRefreshState()
      // 读取期间已经收到了事件：事件里的更新
      set((s) => (s.auto ? {} : { auto }))
    } catch (err) {
      console.error('getAutoRefreshState failed', err)
    }
  },
  setState(state) {
    // 只有刷新结束的事件带 results；刷新中保留上一次的结果。从没在刷新变成在刷新 = 开始了一次
    set((s) => {
      const started = s.started + (state.running && !s.state.running ? 1 : 0)
      return state.results ? { state, results: state.results, finished: s.finished + 1, started } : { state, started }
    })
  },
  setAuto(auto) {
    set({ auto })
  },
  async refreshAll() {
    const results = await api.app.refreshAll()
    set({ results })
    // 手动刷新时同学的提交情况也重新查（后台进行，不等它）
    void useClassmates.getState().refresh()
    return results
  }
}))
