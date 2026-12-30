import { useSyncExternalStore } from 'react'

/** Markdown 的编辑模式：ir = 即时渲染（Vditor），source = 源码 + 预览（左边原文，右边预览） */
export type MarkdownMode = 'ir' | 'source'

/** 粘贴的 AI 回答里有 \( \)、\[ \] 写的公式时：ask = 每次弹窗问，convert = 自动换成 $ 写法，keep = 保留原样（usePasteMathPrompt.ts） */
export type PasteMathPref = 'ask' | 'convert' | 'keep'

/** 编辑区一栏里的 Markdown 标签一起用的 */
export interface PaneMarkdown {
  mode: MarkdownMode
  /** 源码 + 预览：预览开着没有 */
  preview: boolean
  /** 源码 + 预览：原文占多宽（上下排时是多高），0–1 */
  ratio: number
}

/** Markdown 的设置，记在本机（换作业、重启后保持；和 WorkspacePage 的栏宽一样存在 localStorage）。最外面的 mode 等是左边（不分栏时唯一）那一栏的 */
export interface MarkdownPrefs extends PaneMarkdown {
  /** 分栏时右边那一栏的 */
  right: PaneMarkdown
  /** 粘贴 AI 回答里的公式：每次问，还是记住了的选择（弹窗里勾「以后不再询问」，设置 → 编辑器 里改回来） */
  pasteMath: PasteMathPref
}

const KEY = 'ss.workspace.markdown'
const PANE: PaneMarkdown = { mode: 'ir', preview: true, ratio: 0.5 }

/** 原文、预览都至少留这么多（比例） */
export const clampRatio = (r: number): number => Math.min(0.8, Math.max(0.2, r))

const paneOf = (p: Partial<PaneMarkdown>): PaneMarkdown => ({
  mode: p.mode === 'source' ? 'source' : 'ir',
  preview: p.preview !== false,
  ratio: typeof p.ratio === 'number' && Number.isFinite(p.ratio) ? clampRatio(p.ratio) : PANE.ratio
})

function load(): MarkdownPrefs {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<MarkdownPrefs>
    return {
      ...paneOf(p),
      // 以前的版本两栏共用一份，没有 right
      right: paneOf(p.right ?? p),
      pasteMath: p.pasteMath === 'convert' || p.pasteMath === 'keep' ? p.pasteMath : 'ask'
    }
  } catch {
    return { ...PANE, right: PANE, pasteMath: 'ask' }
  }
}

let current: MarkdownPrefs | null = null
const listeners = new Set<() => void>()
/** 现在的设置（不在组件里的逻辑用，如粘贴时看要不要问） */
export const getMarkdownPrefs = (): MarkdownPrefs => (current ??= load())
const get = getMarkdownPrefs
const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 改设置（不在组件里的逻辑用）：记到本机，用到的组件跟着变 */
export function setMarkdownPrefs(p: Partial<MarkdownPrefs>): void {
  current = { ...get(), ...p }
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
  } catch {
    // 存不了就算了，只影响下次打开时的样子
  }
  for (const fn of listeners) fn()
}

/** Markdown 的设置（逻辑部分）：读到的都是同一份，改了大家一起变 */
export function useMarkdownPrefs(): MarkdownPrefs & { set(p: Partial<MarkdownPrefs>): void } {
  return { ...useSyncExternalStore(subscribe, get), set: setMarkdownPrefs }
}

/** 编辑区这一栏（0 = 左边，1 = 右边）的编辑模式、预览开没开、原文占多宽：分栏时两栏各用各的，同一栏里的标签一起变 */
export const getPaneMarkdown = (group: 0 | 1): PaneMarkdown => (group ? get().right : get())

export function usePaneMarkdown(group: 0 | 1): PaneMarkdown & { set(p: Partial<PaneMarkdown>): void } {
  const { mode, preview, ratio } = useSyncExternalStore(subscribe, () => getPaneMarkdown(group))
  return { mode, preview, ratio, set: (p) => setMarkdownPrefs(group ? { right: { ...get().right, ...p } } : p) }
}

/** to 那一栏变成和 from 一样：刚分栏时右边跟左边一样；左边空了、右边的挪到左边时左边跟右边一样（看着的编辑器都不换样子） */
export function copyPaneMarkdown(from: 0 | 1, to: 0 | 1): void {
  const { mode, preview, ratio } = getPaneMarkdown(from)
  setMarkdownPrefs(to ? { right: { mode, preview, ratio } } : { mode, preview, ratio })
}
