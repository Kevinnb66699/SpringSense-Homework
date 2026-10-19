import { create } from 'zustand'
import { api } from '../lib/api'
import { defaultAppearance, type AppearanceSettings, type WallpaperState } from '@shared/wallpaper'
interface Store {
  state: WallpaperState; loaded: boolean; error: string
  load(): Promise<void>; change(update: (settings: AppearanceSettings) => void): void
  flush(): Promise<void>; accept(state: WallpaperState): void
}
let pending: ReturnType<typeof setTimeout> | undefined
let tail: Promise<unknown> = Promise.resolve()
let revision = 0
function reuseAppearance(previous: AppearanceSettings, next: AppearanceSettings): AppearanceSettings {
  for (const key of Object.keys(previous) as (keyof AppearanceSettings)[]) {
    if (typeof previous[key] === 'object' && JSON.stringify(previous[key]) === JSON.stringify(next[key])) Object.assign(next, { [key]: previous[key] })
  }
  return next
}
export const useWallpaper = create<Store>((set, get) => ({
  state: { version: 1, items: [], appearance: defaultAppearance() }, loaded: false, error: '',
  async load() {
    if (get().loaded) return
    try { set({ state: await api.wallpaper.get(), loaded: true }) } catch (e) { set({ error: String(e) }) }
  },
  change(update) {
    const state = { ...get().state, appearance: structuredClone(get().state.appearance) }; update(state.appearance); reuseAppearance(get().state.appearance, state.appearance); revision++
    set({ state, error: '' }); clearTimeout(pending)
    pending = setTimeout(() => { void get().flush().catch(() => {}) }, 250)
  },
  async flush() {
    clearTimeout(pending); pending = undefined
    const snapshot = structuredClone(get().state.appearance), current = revision
    const request = tail.then(() => api.wallpaper.save(snapshot)); tail = request.catch(() => {})
    try { const state = await request; if (revision === current) {
      const items = get().state.items
      set({ state: { ...state, appearance: reuseAppearance(get().state.appearance, state.appearance), items: JSON.stringify(items) === JSON.stringify(state.items) ? items : state.items }, error: '' })
    } }
    catch (e) { set({ error: `外观保存失败：${String(e)}` }); throw e }
  },
  accept(state) { revision++; set({ state, error: '' }) }
}))
