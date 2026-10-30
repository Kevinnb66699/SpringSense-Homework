import { create } from 'zustand'
import type { ManualAssignment } from '@shared/manualAssignments'
import type { AssignmentInfo } from '@shared/types'
import { api } from '../lib/api'

interface ManualStore {
  /** 手动添加的作业（新建的在前）；每一期的卡片由看板按当前时间算（shared/manualAssignments.ts 的 manualCards） */
  items: ManualAssignment[]
  loaded: boolean
  error: string | null
  /** 建在作业库里的文件夹的提交状态：手动作业的 id → 状态（卡片上显示） */
  folders: Record<string, AssignmentInfo>
  /** 重新读（manual-assignments-changed 事件），连同文件夹的提交状态 */
  load(): Promise<void>
  /** 重新读文件夹的提交状态 */
  loadFolders(): Promise<void>
  /** 300ms 防抖的 loadFolders，用于 assignments-changed 事件（保存、提交、同步之后） */
  scheduleLoadFolders(): void
  /** 用接口返回的最新一个就地替换，没有就加在最前面 */
  upsert(item: ManualAssignment): void
  drop(id: string): void
}

let seq = 0
let folderSeq = 0
let folderTimer: ReturnType<typeof setTimeout> | undefined

export const useManual = create<ManualStore>()((set, get) => ({
  items: [],
  loaded: false,
  error: null,
  folders: {},
  async load() {
    const my = ++seq
    void get().loadFolders()
    try {
      const items = await api.manual.list()
      if (my === seq) set({ items, loaded: true, error: null })
    } catch (err) {
      if (my === seq) set({ loaded: true, error: err instanceof Error ? err.message : String(err) })
    }
  },
  async loadFolders() {
    const my = ++folderSeq
    try {
      const list = await api.manual.folders()
      if (my === folderSeq) set({ folders: Object.fromEntries(list.flatMap((a) => (a.manualId ? [[a.manualId, a]] : []))) })
    } catch (err) {
      // 读不出来就先不显示状态，下次有变化再读
      console.error('[manual] folders', err)
    }
  },
  scheduleLoadFolders() {
    clearTimeout(folderTimer)
    folderTimer = setTimeout(() => void get().loadFolders(), 300)
  },
  upsert(item) {
    const items = get().items
    set({ items: items.some((m) => m.id === item.id) ? items.map((m) => (m.id === item.id ? item : m)) : [item, ...items] })
  },
  drop(id) {
    set({ items: get().items.filter((m) => m.id !== id) })
  }
}))
