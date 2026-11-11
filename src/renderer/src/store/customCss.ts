import { create } from 'zustand'
import { customCssError } from '@shared/customCss'
import { trackAutosave } from '../hooks/useUnsavedGuard'
import { api } from '../lib/api'

/** 打字停下多久后生效、保存（毫秒） */
export const APPLY_DELAY = 300
/** 试用主题工坊的主题：多久后自动撤销（秒） */
export const TRIAL_SECONDS = 15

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
  /**
   * 正在试用的主题工坊的主题（别人写的 CSS，可能把界面弄得点不了、看不见）：已经用上了，但还没存；
   * until（毫秒时间戳）时自动撤销（CSS 挡不住计时器），点「保留」才存下来。试用时退出、崩溃，下次打开还是原来的
   */
  trial: { name: string; until: number } | null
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
   * 不能用的（太大、引用了网上的地址）报错，什么都不改。
   * trial（主题工坊的主题）：先试用，不存；TRIAL_SECONDS 秒内不「保留」就自动撤销（onTimeout 在自动撤销后调用）
   */
  applyTheme(css: string, trial?: { name: string; onTimeout?(): void }): Promise<SavedCss>
  /** 试用的主题：保留（存下来） */
  keepTrial(): Promise<void>
  /** 试用的主题：撤销（放回原来的，这次按住 ⌥ 跳过的照样不加载） */
  revertTrial(): Promise<void>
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
/** 试用主题工坊的主题：到时间自动撤销的计时器、试用之前的（撤销时放回去） */
let trialTimer: ReturnType<typeof setTimeout> | undefined
let trialPrevious: (SavedCss & { skipped: boolean }) | null = null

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
  /** 不再试用（保留了、撤销了、又做了别的改动）：停掉计时器；返回试用之前的（没在试用时是 null） */
  const stopTrial = (): (SavedCss & { skipped: boolean }) | null => {
    const previous = trialPrevious
    clearTimeout(trialTimer)
    trialTimer = undefined
    trialPrevious = null
    if (get().trial) set({ trial: null })
    return previous
  }
  /** 试用时又做了别的改动（打字、开关、恢复默认、导入导出、套用别的）：还能点、能打字，说明这个主题没把界面弄坏，先当作「保留」存下来 */
  const keepFirst = (): void => {
    if (stopTrial()) void save({ css: get().css, enabled: get().enabled }).catch(() => {})
  }
  return {
    loaded: false,
    css: '',
    applied: '',
    enabled: true,
    skipped: false,
    error: '',
    fileTooLarge: 0,
    trial: null,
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
      keepFirst()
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
      keepFirst()
      set({ enabled })
      await save({ enabled })
    },
    resume() {
      set({ skipped: false })
    },
    async reset() {
      keepFirst()
      const previous = { css: get().css, enabled: get().enabled }
      cancelTimer()
      set({ css: '', applied: '', enabled: true, error: '' })
      await save({ css: '', enabled: true })
      return previous
    },
    async restore(saved) {
      keepFirst()
      cancelTimer()
      const error = customCssError(saved.css)
      set({ css: saved.css, enabled: saved.enabled, ...(error ? { error } : { applied: saved.css, error: '' }) })
      await save(error ? { enabled: saved.enabled } : { css: saved.css, enabled: saved.enabled })
    },
    async applyTheme(css, trial) {
      const error = customCssError(css)
      if (error) throw new Error(error)
      if (!get().loaded) await get().load()
      keepFirst()
      const previous = { css: get().css, enabled: get().enabled }
      const skipped = get().skipped
      cancelTimer()
      set({ css, applied: css, enabled: true, skipped: false, error: '' })
      if (!trial) {
        await save({ css, enabled: true })
        return previous
      }
      trialPrevious = { ...previous, skipped }
      trialTimer = setTimeout(() => {
        void get()
          .revertTrial()
          .catch(() => {})
          .then(() => trial.onTimeout?.())
      }, TRIAL_SECONDS * 1000)
      set({ trial: { name: trial.name, until: Date.now() + TRIAL_SECONDS * 1000 } })
      return previous
    },
    async keepTrial() {
      if (stopTrial()) await save({ css: get().css, enabled: get().enabled })
    },
    async revertTrial() {
      const previous = stopTrial()
      if (!previous) return
      // 原来的是这次按住 ⌥ 跳过的（可能就是写坏了的）：照样不加载（先设好，放回去的时候也不会闪一下）
      if (previous.skipped) set({ skipped: true })
      await get().restore(previous)
    },
    async importFile() {
      keepFirst()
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
      keepFirst()
      await get().flush()
      return queue(() => api.customCss.exportFile())
    }
  }
})
