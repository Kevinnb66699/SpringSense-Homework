import { create } from 'zustand'
import type { UpdateState } from '@shared/types'
import { api } from '../lib/api'

interface UpdateStore {
  /** null = 还没读到 */
  state: UpdateState | null
  load(): Promise<void>
  setState(state: UpdateState): void
}

/** 热更新状态：主进程定时检查、下载，状态变化时发 update-state 事件 */
export const useUpdate = create<UpdateStore>()((set) => ({
  state: null,
  async load() {
    try {
      set({ state: await api.app.getUpdateState() })
    } catch (err) {
      console.error('getUpdateState failed', err)
    }
  },
  setState(state) {
    set({ state })
  }
}))
