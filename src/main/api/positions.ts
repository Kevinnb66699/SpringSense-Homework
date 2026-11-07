import type { Api } from '@shared/api'
import type { ReadingPosition } from '@shared/types'
import { UserError } from '../core/errors'

/** 每门课最多记这么多个文件（最近记的留下） */
const MAX_FILES = 200

const VIEWS = new Set(['edit', 'read', 'code', 'image', 'media'])
const NUMBERS = ['top', 'height', 'count', 'block', 'offset', 'left', 'time'] as const

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const under = (p: string, dir: string): boolean => p === dir || p.startsWith(`${dir}/`)

/** 只留认识的字段（数字不对的不要） */
function clean(from: object): ReadingPosition {
  const p = from as Record<string, unknown>
  const out: ReadingPosition = {}
  if (typeof p.view === 'string' && VIEWS.has(p.view)) out.view = p.view as ReadingPosition['view']
  for (const k of NUMBERS) if (num(p[k])) out[k] = p[k]
  if (p.zoom === null || num(p.zoom)) out.zoom = p.zoom
  const c = p.caret as Record<string, unknown> | null | undefined
  if (c && num(c.anchor) && num(c.head)) out.caret = { anchor: c.anchor, head: c.head, ...(c.view === 'edit' || c.view === 'code' ? { view: c.view } : {}) }
  return out
}

/**
 * 作业工作区里每个文件读到哪了：每门课一份、按文件在仓库里的路径，只放在主进程的内存里（和打开的标签一样，见 tabs.ts）。
 * 应用一直开着就一直记着，退出应用就忘了；不写到磁盘
 */
export function createPositionsApi(): Api['positions'] {
  const all = new Map<string, Map<string, ReadingPosition>>()
  const check = (...s: unknown[]): void => {
    if (!s.every((x) => typeof x === 'string' && x)) throw new UserError('参数不对')
  }
  return {
    get: async (courseId) => Object.fromEntries(all.get(courseId) ?? []),
    async set(courseId, changes) {
      check(courseId)
      const list = changes && typeof changes === 'object' ? Object.entries(changes) : null
      if (!list || !list.every(([path, p]) => path && (p === null || (typeof p === 'object' && !Array.isArray(p))))) throw new UserError('参数不对')
      const files = all.get(courseId) ?? new Map<string, ReadingPosition>()
      // 删了再放：Map 按放进去的顺序，最前面的是最久没记的
      for (const [path, p] of list) {
        files.delete(path)
        if (p) files.set(path, clean(p))
      }
      for (const path of files.keys()) {
        if (files.size <= MAX_FILES) break
        files.delete(path)
      }
      if (files.size) all.set(courseId, files)
      else all.delete(courseId)
    },
    async rename(courseId, from, to) {
      check(courseId, from, to)
      const files = all.get(courseId)
      if (!files || from === to) return
      for (const [path, p] of [...files]) {
        if (!under(path, from)) continue
        files.delete(path)
        files.set(to + path.slice(from.length), p)
      }
    },
    async forget(courseId, path) {
      check(courseId, path)
      const files = all.get(courseId)
      if (!files) return
      for (const p of [...files.keys()]) if (under(p, path)) files.delete(p)
    }
  }
}
