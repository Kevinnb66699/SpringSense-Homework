import { create } from 'zustand'
import type { SettingsView } from '@shared/types'
import { api } from '../lib/api'

interface SettingsStore {
  view: SettingsView | null
  loading: boolean
  error: string | null
  load(): Promise<void>
  /** 设置类接口都会返回最新的 SettingsView，直接写回 */
  setView(view: SettingsView): void
}

/** 每次 load / setView 加一；load 返回时已经有更新的结果就丢弃（后发先至时不能用旧的覆盖新的） */
let seq = 0

export const useSettings = create<SettingsStore>()((set) => ({
  view: null,
  loading: false,
  error: null,
  async load() {
    const my = ++seq
    set({ loading: true })
    try {
      const view = await api.settings.get()
      if (my === seq) set({ view, loading: false, error: null })
    } catch (err) {
      if (my === seq) set({ loading: false, error: err instanceof Error ? err.message : String(err) })
    }
  },
  setView(view) {
    seq++
    set({ view, loading: false })
  }
}))
