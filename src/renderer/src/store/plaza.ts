import { create } from 'zustand'
import type { PlazaDetail, PlazaList } from '@shared/plaza'
import { api } from '../lib/api'

export interface PlazaDetailState {
  data: PlazaDetail | null
  loading: boolean
  /** 读不到（之前也没读到过） */
  error: string | null
}

interface PlazaStore {
  /** 作业广场的作业；还没读到为 null */
  list: PlazaList | null
  loading: boolean
  /** 读不到（之前也没读到过；读到过的话在 list.stale 里） */
  error: string | null
  /** 科目筛选：课程代号（如 2026-CSF）；null = 全部 */
  course: string | null
  /** 每一条的详情和讨论 */
  details: Record<number, PlazaDetailState>
  /** 刚删掉的：马上从列表里拿掉（离开的动画见 usePlazaPage）；删之前就开始读的列表里还有也不要，主进程读到的也没了就不再记着 */
  removed: number[]
  /** force：马上重新读（「刷新」）；不然主进程 30 秒内读过的直接用 */
  load(force?: boolean): Promise<void>
  loadDetail(number: number, force?: boolean): Promise<void>
  /** 发评论、异议、处理异议之后：接口返回的最新详情直接写回（列表里的这一条也换掉） */
  setDetail(detail: PlazaDetail): void
  setCourse(course: string | null): void
  markRemoved(number: number): void
}

let seq = 0
const detailSeq = new Map<number, number>()
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export const usePlaza = create<PlazaStore>()((set, get) => ({
  list: null,
  loading: false,
  error: null,
  course: null,
  details: {},
  removed: [],
  async load(force = false) {
    const my = ++seq
    set({ loading: true })
    try {
      const list = await api.plaza.list({ force })
      if (my === seq) {
        const removed = get().removed.filter((n) => list.items.some((i) => i.number === n))
        set({ list: { ...list, items: list.items.filter((i) => !removed.includes(i.number)) }, loading: false, error: null, removed })
      }
    } catch (err) {
      if (my === seq) set({ loading: false, error: message(err) })
    }
  },
  async loadDetail(number, force = false) {
    const my = (detailSeq.get(number) ?? 0) + 1
    detailSeq.set(number, my)
    const cur = get().details[number]
    set({ details: { ...get().details, [number]: { data: cur?.data ?? null, loading: true, error: null } } })
    try {
      const data = await api.plaza.detail(number, { force })
      if (detailSeq.get(number) === my) get().setDetail(data)
    } catch (err) {
      if (detailSeq.get(number) === my) set({ details: { ...get().details, [number]: { data: get().details[number]?.data ?? null, loading: false, error: message(err) } } })
    }
  },
  setDetail(detail) {
    const n = detail.item.number
    detailSeq.set(n, (detailSeq.get(n) ?? 0) + 1)
    const list = get().list
    set({
      details: { ...get().details, [n]: { data: detail, loading: false, error: null } },
      list: list && { ...list, viewer: detail.viewer, items: list.items.map((i) => (i.number === n ? detail.item : i)) }
    })
  },
  setCourse(course) {
    set({ course })
  },
  markRemoved(number) {
    const list = get().list
    set({ removed: [...get().removed, number], list: list && { ...list, items: list.items.filter((i) => i.number !== number) } })
  }
}))
