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

export const useSettings = create<SettingsStore>()((set) => ({
  view: null,
  loading: false,
  error: null,
  async load() {
    set({ loading: true })
    try {
      set({ view: await api.settings.get(), loading: false, error: null })
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : String(err) })
    }
  },
  setView(view) {
    set({ view })
  }
}))
