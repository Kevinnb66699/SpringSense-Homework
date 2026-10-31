import { create } from 'zustand'
import type { ManualCard } from '@shared/manualAssignments'
import type { TeacherFeedback } from '@shared/types'
import { api } from '../lib/api'
import type { CardFeedback } from '../ui/AssignmentCard'

/** 一份评语的一个版本（看过、提示过都按它记） */
export const feedbackKey = (f: Pick<TeacherFeedback, 'courseId' | 'path' | 'blob'>): string => `${f.courseId}\0${f.path}\0${f.blob}`

/** 正在看的评语：哪门课、哪个文件夹（同一个文件夹里的几份评语可以切换）、哪一份 */
export interface FeedbackTarget {
  courseId: string
  dir: string
  path: string
}

interface TeacherFeedbackStore {
  /** 所有课程的评语（新的在前） */
  items: TeacherFeedback[]
  loaded: boolean
  error: string | null
  /** 「老师给了新的评语」弹窗里列着的（feedbackKey）；空 = 没弹 */
  prompt: string[]
  /** 「老师的评语」列表（看板上点开的，列出全部评语）开着 */
  listing: boolean
  /** 正在看的评语；null = 评语窗口没打开 */
  viewing: FeedbackTarget | null
  /** 重新读（feedback-changed 事件） */
  load(): Promise<void>
  /** 弹窗里加上这些（已经在里面的不重复） */
  addPrompt(keys: string[]): void
  closePrompt(): void
  /** 打开 / 关掉「老师的评语」列表（放在仓库根目录、不在任何作业卡片上的评语也从这里看） */
  openList(): void
  closeList(): void
  /** 打开评语窗口；path 不传 = 这个文件夹里第一份没看过的（都看过了就是最新的一份） */
  open(courseId: string, dir: string, path?: string): void
  close(): void
  /** 看过了这个版本（先在界面上改掉，再告诉主进程） */
  markSeen(courseId: string, path: string, blob: string): Promise<void>
  /** 这些版本提示过了 */
  markNotified(list: TeacherFeedback[]): Promise<void>
}

let seq = 0

export const useTeacherFeedback = create<TeacherFeedbackStore>()((set, get) => ({
  items: [],
  loaded: false,
  error: null,
  prompt: [],
  listing: false,
  viewing: null,
  async load() {
    const my = ++seq
    try {
      const items = await api.feedback.list()
      if (my === seq) set({ items, loaded: true, error: null })
    } catch (err) {
      if (my === seq) set({ loaded: true, error: err instanceof Error ? err.message : String(err) })
    }
  },
  addPrompt(keys) {
    const cur = get().prompt
    const add = keys.filter((k) => !cur.includes(k))
    if (add.length) set({ prompt: [...cur, ...add] })
  },
  closePrompt() {
    set({ prompt: [] })
  },
  openList() {
    set({ listing: true })
  },
  closeList() {
    set({ listing: false })
  },
  open(courseId, dir, path) {
    const files = get().items.filter((f) => f.courseId === courseId && f.dir === dir)
    const pick = path ?? (files.find((f) => !f.seen) ?? files[0])?.path
    if (pick) set({ viewing: { courseId, dir, path: pick } })
  },
  close() {
    set({ viewing: null })
  },
  async markSeen(courseId, path, blob) {
    const hit = (f: TeacherFeedback): boolean => f.courseId === courseId && f.path === path && f.blob === blob
    if (!get().items.some((f) => hit(f) && !f.seen)) return
    ++seq
    set({ items: get().items.map((f) => (hit(f) ? { ...f, seen: true, notified: true } : f)) })
    try {
      await api.feedback.markSeen(courseId, path, blob)
    } catch (err) {
      console.error('[feedback] markSeen', err)
    }
  },
  async markNotified(list) {
    const keys = new Set(list.filter((f) => !f.notified).map(feedbackKey))
    if (!keys.size) return
    ++seq
    set({ items: get().items.map((f) => (keys.has(feedbackKey(f)) ? { ...f, notified: true } : f)) })
    try {
      await api.feedback.markNotified(list.filter((f) => keys.has(feedbackKey(f))).map(({ courseId, path, blob }) => ({ courseId, path, blob })))
    } catch (err) {
      console.error('[feedback] markNotified', err)
    }
  }
}))

/** 卡片上的评语：这个作业文件夹里有评语才有；fresh = 有还没看过的 */
export function cardFeedback(items: TeacherFeedback[], courseId: string | null, dir: string | null): CardFeedback | null {
  if (!courseId || !dir) return null
  const files = items.filter((f) => f.courseId === courseId && f.dir === dir)
  const unseen = files.filter((f) => !f.seen).length
  return files.length ? { fresh: unseen > 0, count: files.length, unseen } : null
}

/** 手动作业的文件夹每一期共用：评语只标在每个作业最新的一张卡片上（这一期，没有就是最近的一期；cards 按 manualCards 的顺序，同 folderOf） */
export function latestManualCards(cards: ManualCard[]): Set<string> {
  const ids = new Set<string>()
  const keys = new Set<string>()
  for (const c of cards)
    if (!ids.has(c.item.id)) {
      ids.add(c.item.id)
      keys.add(c.key)
    }
  return keys
}
