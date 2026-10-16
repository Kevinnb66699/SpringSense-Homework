import { create } from 'zustand'
import type { CourseStatus, SyncResult } from '@shared/types'
import { api } from '../lib/api'

interface CoursesStore {
  statuses: CourseStatus[]
  loading: boolean
  loaded: boolean
  error: string | null
  /** 正在由界面触发同步的课程 id */
  syncing: string[]
  load(): Promise<void>
  /** course-status 事件：就地替换对应课程的状态 */
  applyStatus(status: CourseStatus): void
  sync(id: string): Promise<SyncResult>
}

let seq = 0

export const useCourses = create<CoursesStore>()((set, get) => ({
  statuses: [],
  loading: false,
  loaded: false,
  error: null,
  syncing: [],
  async load() {
    const my = ++seq
    set({ loading: true })
    try {
      const statuses = await api.courses.list()
      if (my === seq) set({ statuses, loading: false, loaded: true, error: null })
    } catch (err) {
      if (my === seq) set({ loading: false, loaded: true, error: err instanceof Error ? err.message : String(err) })
    }
  },
  applyStatus(status) {
    const statuses = get().statuses
    if (!statuses.some((s) => s.course.id === status.course.id)) return
    set({ statuses: statuses.map((s) => (s.course.id === status.course.id ? status : s)) })
  },
  async sync(id) {
    set({ syncing: [...get().syncing, id] })
    try {
      return await api.courses.sync(id)
    } finally {
      set({ syncing: get().syncing.filter((x) => x !== id) })
    }
  }
}))
