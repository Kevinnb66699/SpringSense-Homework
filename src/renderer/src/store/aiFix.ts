import { create } from 'zustand'
import type { AiFixCheck, AiFixEdit, AiFixResult } from '@shared/types'
import { api, ApiError } from '../lib/api'

/** pending 还没处理；applying 正在应用；applied 应用了；skipped 跳过了；stale 应用时在现在的内容里找不到原文（或不止一处），没改 */
export type FixStatus = 'pending' | 'applying' | 'applied' | 'skipped' | 'stale'

export interface FixChange extends AiFixEdit {
  /** 订正后的内容：开始是 AI 给的 replace，应用之前可以改 */
  text: string
  status: FixStatus
  /** 应用时出的错（读写文件失败、编辑器还没准备好）；状态回到 pending，可以再点一次 */
  error: string | null
  /** 改在了打开着的编辑器里（还没保存，⌘Z 能撤回），不是直接存进文件 */
  inEditor: boolean
}

export interface AiFixEntry {
  running: boolean
  /** 最近一次订正的结果（edits 换成了 changes） */
  result: Omit<AiFixResult, 'edits'> | null
  changes: FixChange[]
  error: ApiError | null
}

export const EMPTY_AI_FIX: AiFixEntry = { running: false, result: null, changes: [], error: null }

interface AiFixStore {
  /** key = `${courseId}/${dir}` */
  entries: Record<string, AiFixEntry>
  start(key: string, consent: boolean, check: AiFixCheck | null): Promise<void>
  cancel(key: string): void
  /** 改一处订正的内容、状态 */
  patchChange(key: string, id: string, p: Partial<Pick<FixChange, 'text' | 'status' | 'error' | 'inEditor'>>): void
}

/** 每份作业最近一次订正的编号：取消或重新开始后，之前那次的结果到了也不用 */
const runs: Record<string, number> = {}

/**
 * AI 一键订正的状态按作业放在 store 里（和 AI 检查一样）：离开工作区再回来，列出的订正、改到一半的内容、应用过哪些都还在（重启应用后清空）。
 * 重新订正时换成新的一批
 */
export const useAiFix = create<AiFixStore>()((set, get) => {
  const patch = (key: string, p: Partial<AiFixEntry>): void =>
    set({ entries: { ...get().entries, [key]: { ...(get().entries[key] ?? EMPTY_AI_FIX), ...p } } })
  return {
    entries: {},
    async start(key, consent, check) {
      const run = (runs[key] = (runs[key] ?? 0) + 1)
      patch(key, { running: true, error: null })
      try {
        const { edits, ...result } = await api.assignments.fix(key, { consent, check })
        // 编号带上这是第几次：上一批里还在应用的（读写文件要一会儿）完成时不会改到这一批里同号的
        const changes = edits.map((e): FixChange => ({ ...e, id: `${run}.${e.id}`, text: e.replace, status: 'pending', error: null, inEditor: false }))
        if (runs[key] === run) patch(key, { running: false, result, changes })
      } catch (err) {
        if (runs[key] === run) patch(key, { running: false, error: err instanceof ApiError ? err : new ApiError(String(err)) })
      }
    },
    cancel(key) {
      runs[key] = (runs[key] ?? 0) + 1
      patch(key, { running: false })
      api.assignments.cancelFix(key).catch(() => {})
    },
    patchChange(key, id, p) {
      const entry = get().entries[key]
      if (!entry?.changes.some((c) => c.id === id)) return
      patch(key, { changes: entry.changes.map((c) => (c.id === id ? { ...c, ...p } : c)) })
    }
  }
})
