import { create } from 'zustand'
import { customCssSizeError } from '@shared/customCss'
import { api } from '../lib/api'

/** 打字停下多久后生效、保存（毫秒） */
export const APPLY_DELAY = 300

/** 撤销「恢复默认」「导入」时放回去的 */
export interface SavedCss {
  css: string
  enabled: boolean
}

interface Store {
  loaded: boolean
  /** 编辑器里的 CSS */
  css: string
  /** 页面上用着的：打字停下 APPLY_DELAY 后跟上 css（太大时不跟） */
  applied: string
  enabled: boolean
  /** 这次启动时按住了 ⌥、本来有 CSS 要加载：先不加载，点「这次也加载」后才加载 */
  skipped: boolean
  /** 太大了、保存失败 */
  error: string
  load(): Promise<void>
  edit(css: string): void
  /** 马上生效、保存（不等打字停下）；太大时报错 */
  flush(): Promise<void>
  setEnabled(enabled: boolean): Promise<void>
  /** 这次也加载（按住 ⌥ 启动的） */
  resume(): void
  /** 恢复默认：清空 CSS、开关打开；返回原来的（撤销时 restore） */
  reset(): Promise<SavedCss>
  restore(saved: SavedCss): Promise<void>
  /** 选一个 .css 文件换掉现在的；取消返回 null */
  importFile(): Promise<{ name: string; previous: SavedCss } | null>
  /** 先存好再导出；取消返回 false */
  exportFile(): Promise<boolean>
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

let timer: ReturnType<typeof setTimeout> | undefined
/** 保存一个接一个发（后发的不会被先发的盖掉） */
let tail: Promise<unknown> = Promise.resolve()
function queue<T>(run: () => Promise<T>): Promise<T> {
  const result = tail.then(run)
  tail = result.catch(() => {})
  return result
}
/** 主进程那边存着的 CSS（没变就不再存） */
let savedCss = ''

/** 页面上要用的 CSS：开着、这次没跳过时才有 */
export function activeCss(s: Pick<Store, 'loaded' | 'enabled' | 'skipped' | 'applied'>): string {
  return s.loaded && s.enabled && !s.skipped ? s.applied : ''
}

export const useCustomCss = create<Store>((set, get) => {
  const save = async (patch: { css?: string; enabled?: boolean }): Promise<void> => {
    try {
      await queue(() => api.customCss.save(patch))
      if (patch.css !== undefined) savedCss = patch.css
      if (!customCssSizeError(get().css)) set({ error: '' })
    } catch (e) {
      set({ error: `自定义 CSS 没保存：${message(e)}` })
      throw e
    }
  }
  return {
    loaded: false,
    css: '',
    applied: '',
    enabled: true,
    skipped: false,
    error: '',
    async load() {
      if (get().loaded) return
      try {
        const s = await api.customCss.get()
        savedCss = s.css
        // 按住了 ⌥ 但本来就没有要加载的：不算跳过（不提示，接着写马上生效）
        set({ loaded: true, css: s.css, applied: s.css, enabled: s.enabled, skipped: s.skipped && s.enabled && !!s.css.trim() })
      } catch (e) {
        set({ error: `自定义 CSS 读不出来：${message(e)}` })
      }
    },
    edit(css) {
      clearTimeout(timer)
      timer = undefined
      const error = customCssSizeError(css)
      set({ css, error: error ?? '' })
      if (!error) timer = setTimeout(() => void get().flush().catch(() => {}), APPLY_DELAY)
    },
    async flush() {
      clearTimeout(timer)
      timer = undefined
      const { css } = get()
      const error = customCssSizeError(css)
      if (error) {
        set({ error })
        throw new Error(error)
      }
      set({ applied: css })
      if (css !== savedCss) await save({ css })
      else set({ error: '' })
    },
    async setEnabled(enabled) {
      set({ enabled })
      await save({ enabled })
    },
    resume() {
      set({ skipped: false })
    },
    async reset() {
      const previous = { css: get().css, enabled: get().enabled }
      clearTimeout(timer)
      timer = undefined
      set({ css: '', applied: '', enabled: true, error: '' })
      await save({ css: '', enabled: true })
      return previous
    },
    async restore(saved) {
      clearTimeout(timer)
      timer = undefined
      const error = customCssSizeError(saved.css)
      set({ css: saved.css, enabled: saved.enabled, ...(error ? { error } : { applied: saved.css, error: '' }) })
      await save(error ? { enabled: saved.enabled } : { css: saved.css, enabled: saved.enabled })
    },
    async importFile() {
      // 先把打着的存好（太大存不了也照样导入：导入的换掉它）
      await get()
        .flush()
        .catch(() => {})
      const previous = { css: get().css, enabled: get().enabled }
      const result = await queue(() => api.customCss.importFile())
      if (!result) return null
      clearTimeout(timer)
      timer = undefined
      savedCss = result.state.css
      set({ css: result.state.css, applied: result.state.css, enabled: result.state.enabled, error: '' })
      return { name: result.name, previous }
    },
    async exportFile() {
      await get().flush()
      return queue(() => api.customCss.exportFile())
    }
  }
})
