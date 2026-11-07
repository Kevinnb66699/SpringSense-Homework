import { useSyncExternalStore } from 'react'

/** Markdown 的编辑模式：ir = 即时渲染（Vditor），source = 源码 + 预览（左边原文，右边预览） */
export type MarkdownMode = 'ir' | 'source'

/** 所有 Markdown 标签一起用的设置，记在本机（换作业、重启后保持；和 WorkspacePage 的栏宽一样存在 localStorage） */
export interface MarkdownPrefs {
  mode: MarkdownMode
  /** 源码 + 预览：预览开着没有 */
  preview: boolean
  /** 源码 + 预览：原文占多宽（上下排时是多高），0–1 */
  ratio: number
}

const KEY = 'ss.workspace.markdown'
const DEFAULT: MarkdownPrefs = { mode: 'ir', preview: true, ratio: 0.5 }

/** 原文、预览都至少留这么多（比例） */
export const clampRatio = (r: number): number => Math.min(0.8, Math.max(0.2, r))

function load(): MarkdownPrefs {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<MarkdownPrefs>
    return {
      mode: p.mode === 'source' ? 'source' : 'ir',
      preview: p.preview !== false,
      ratio: typeof p.ratio === 'number' && Number.isFinite(p.ratio) ? clampRatio(p.ratio) : DEFAULT.ratio
    }
  } catch {
    return DEFAULT
  }
}

let current: MarkdownPrefs | null = null
const listeners = new Set<() => void>()
const get = (): MarkdownPrefs => (current ??= load())
const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function set(p: Partial<MarkdownPrefs>): void {
  current = { ...get(), ...p }
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
  } catch {
    // 存不了就算了，只影响下次打开时的样子
  }
  for (const fn of listeners) fn()
}

/** Markdown 编辑模式等设置（逻辑部分）：每个标签、每个编辑器读到的都是同一份，改了大家一起变 */
export function useMarkdownPrefs(): MarkdownPrefs & { set(p: Partial<MarkdownPrefs>): void } {
  return { ...useSyncExternalStore(subscribe, get), set }
}
