import { create } from 'zustand'
import { customCssError } from '@shared/customCss'
import { trackAutosave } from '../hooks/useUnsavedGuard'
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
  /** 太大了、引用了网上的地址、保存失败 */
  error: string
  /** 存着的 custom-theme.css 超过上限、没加载：它的字节数（存了新的 CSS 后是 0） */
  fileTooLarge: number
  load(): Promise<void>
  edit(css: string): void
  /** 马上生效、保存（不等打字停下）；不能用时（太大、网上的地址）报错 */
  flush(): Promise<void>
  setEnabled(enabled: boolean): Promise<void>
  /** 这次也加载（按住 ⌥ 启动的） */
  resume(): void
  /** 恢复默认：清空 CSS、开关打开；返回原来的（撤销时 restore） */
  reset(): Promise<SavedCss>
  restore(saved: SavedCss): Promise<void>
  /**
   * 套用一个主题（内置主题、主题工坊）：CSS 换成它，开关打开，这次按住 ⌥ 跳过的也加载（换掉了原来的）；返回原来的（撤销时 restore）。
   * 不能用的（太大、引用了网上的地址）报错，什么都不改
   */
  applyTheme(css: string): Promise<SavedCss>
  /** 选一个 .css 文件换掉现在的；取消返回 null */
  importFile(): Promise<{ name: string; previous: SavedCss } | null>
  /** 先存好再导出；取消返回 false */
  exportFile(): Promise<boolean>
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

let timer: ReturnType<typeof setTimeout> | undefined
/**
 * 打字后还没存好（等打字停下、存着）：登记给关窗口 / 退出前的「全部保存」（hooks/useUnsavedGuard 的 trackAutosave），
 * ⌘Q 时等它存好，不丢最后打的字。settle 在存好（或不用存了）时调用
 */
let settle: ((ok: boolean) => void) | undefined
function pending(): void {
  if (!settle) trackAutosave(new Promise<boolean>((resolve) => (settle = resolve)))
}
function settled(ok: boolean): void {
  settle?.(ok)
  settle = undefined
}
/** 不等打字停下了（恢复默认、撤销、导入换掉了打着的字） */
function cancelTimer(): void {
  clearTimeout(timer)
  timer = undefined
  settled(true)
}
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
      if (patch.css !== undefined) {
        savedCss = patch.css
        set({ fileTooLarge: 0 })
      }
      if (!customCssError(get().css)) set({ error: '' })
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
    fileTooLarge: 0,
    async load() {
      if (get().loaded) return
      try {
        const s = await api.customCss.get()
        savedCss = s.css
        // 存着的不能用（在别的编辑器里加了网上的地址）：显示原因，不用上
        const error = customCssError(s.css)
        set({
          loaded: true,
          css: s.css,
          applied: error ? '' : s.css,
          enabled: s.enabled,
          // 按住了 ⌥ 但本来就没有要加载的：不算跳过（不提示，接着写马上生效）
          skipped: s.skipped && s.enabled && !!s.css.trim(),
          error: error ?? '',
          fileTooLarge: s.tooLarge ?? 0
        })
      } catch (e) {
        set({ error: `自定义 CSS 读不出来：${message(e)}` })
      }
    },
    edit(css) {
      clearTimeout(timer)
      timer = undefined
      const error = customCssError(css)
      set({ css, error: error ?? '' })
      // 不能用的不存（退出时也没有要存的）
      if (error) return settled(true)
      pending()
      timer = setTimeout(() => void get().flush().catch(() => {}), APPLY_DELAY)
    },
    async flush() {
      clearTimeout(timer)
      timer = undefined
      const { css } = get()
      const error = customCssError(css)
      if (error) {
        set({ error })
        settled(true)
        throw new Error(error)
      }
      set({ applied: css })
      try {
        if (css !== savedCss) await save({ css })
        else set({ error: '' })
      } catch (e) {
        // 存的时候又打了字：等那一次存好再说
        if (!timer) settled(false)
        throw e
      }
      if (!timer) settled(true)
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
      cancelTimer()
      set({ css: '', applied: '', enabled: true, error: '' })
      await save({ css: '', enabled: true })
      return previous
    },
    async restore(saved) {
      cancelTimer()
      const error = customCssError(saved.css)
      set({ css: saved.css, enabled: saved.enabled, ...(error ? { error } : { applied: saved.css, error: '' }) })
      await save(error ? { enabled: saved.enabled } : { css: saved.css, enabled: saved.enabled })
    },
    async applyTheme(css) {
      const error = customCssError(css)
      if (error) throw new Error(error)
      if (!get().loaded) await get().load()
      const previous = { css: get().css, enabled: get().enabled }
      cancelTimer()
      set({ css, applied: css, enabled: true, skipped: false, error: '' })
      await save({ css, enabled: true })
      return previous
    },
    async importFile() {
      // 先把打着的存好（太大存不了也照样导入：导入的换掉它）
      await get()
        .flush()
        .catch(() => {})
      const previous = { css: get().css, enabled: get().enabled }
      const result = await queue(() => api.customCss.importFile())
      if (!result) return null
      cancelTimer()
      savedCss = result.state.css
      set({ css: result.state.css, applied: result.state.css, enabled: result.state.enabled, error: '', fileTooLarge: 0 })
      return { name: result.name, previous }
    },
    async exportFile() {
      await get().flush()
      return queue(() => api.customCss.exportFile())
    }
  }
})
