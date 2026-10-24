import { create } from 'zustand'
import type { CourseClassmates } from '@shared/types'
import { api } from '../lib/api'
import type { CardClassmates } from '../ui/AssignmentCard'

interface ClassmatesStore {
  /** courseId → 这门课同学们的提交情况 */
  byCourse: Record<string, CourseClassmates>
  /** 正在手动刷新的次数 */
  refreshing: number
  /** 读缓存的结果（过期的主进程会在后台重新查，查完发 classmates-changed）；失败只记日志，不影响看板 */
  load(): Promise<void>
  /** 马上重新查（不传 = 所有课程） */
  refresh(courseId?: string): Promise<void>
}

/** 每次 load / refresh 加一；返回时已经有更新的请求就丢弃 */
let seq = 0

const byId = (list: CourseClassmates[]): Record<string, CourseClassmates> => Object.fromEntries(list.map((c) => [c.courseId, c]))

export const useClassmates = create<ClassmatesStore>()((set) => ({
  byCourse: {},
  refreshing: 0,
  async load() {
    const my = ++seq
    try {
      const list = await api.classmates.overview()
      if (my === seq) set({ byCourse: byId(list) })
    } catch (err) {
      console.error('[classmates] overview', err)
    }
  },
  async refresh(courseId) {
    const my = ++seq
    set((s) => ({ refreshing: s.refreshing + 1 }))
    try {
      const list = await api.classmates.refresh(courseId)
      if (my === seq) set({ byCourse: byId(list) })
    } catch (err) {
      console.error('[classmates] refresh', err)
    } finally {
      set((s) => ({ refreshing: s.refreshing - 1 }))
    }
  }
}))

/** 一个作业的同学提交情况（看板卡片和同学列表用） */
export interface AssignmentClassmates {
  /** 在这个作业文件夹里有改动的同学（GitHub 用户名，班级里的） */
  submitted: string[]
  /** 不算在班级里、但也在这个文件夹里提交了改动的账号 */
  outside: string[]
  /** 同学总数（不含自己）；还没查到为 null */
  total: number | null
  /** GitHub 说没有权限、仓库是空的 */
  unknown: number
  /** 这次还没查到（网络、限流），已提交的人数可能偏少 */
  unchecked: number
  checking: boolean
  checkedAt: string | null
  error: string | null
  /** 查不了的原因 */
  unavailable: string | null
  /** 缺少可用的 Token，或 Token 失效：给「去设置」 */
  needsToken: boolean
}

export function classmatesFor(view: CourseClassmates | undefined, dir: string): AssignmentClassmates | null {
  if (!view) return null
  return {
    submitted: Object.hasOwn(view.submitted, dir) ? view.submitted[dir] : [],
    outside: view.outside && Object.hasOwn(view.outside, dir) ? view.outside[dir] : [],
    total: view.total,
    unknown: view.unknown,
    unchecked: view.unchecked,
    checking: view.checking,
    checkedAt: view.checkedAt,
    error: view.error,
    unavailable: view.unavailable,
    needsToken: !!view.needsToken
  }
}

/** 卡片上的「同学已提交 x/N」：课程库不在 GitHub 上、没有课程库时不显示；缺 Token 时显示灰色入口，点开看说明 */
export function cardClassmates(c: AssignmentClassmates | null): CardClassmates | null {
  if (!c || (c.unavailable && !c.needsToken)) return null
  return {
    submitted: c.submitted.length,
    total: c.unavailable ? null : c.total,
    unavailable: !!c.unavailable,
    checking: c.checking,
    unchecked: c.unavailable || c.total === null ? 0 : c.unchecked
  }
}
