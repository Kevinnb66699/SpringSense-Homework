import { create } from 'zustand'
import type { AiCheckPreview, AiCheckResult } from '@shared/types'
import { api, ApiError } from '../lib/api'

export interface AiCheckEntry {
  /** 会发送哪些内容（打开「AI 检查」时读取） */
  preview: AiCheckPreview | null
  previewLoading: boolean
  previewError: string | null
  running: boolean
  result: AiCheckResult | null
  error: ApiError | null
}

export const EMPTY_AI_CHECK: AiCheckEntry = { preview: null, previewLoading: false, previewError: null, running: false, result: null, error: null }

interface AiCheckStore {
  /** key = `${courseId}/${dir}` */
  entries: Record<string, AiCheckEntry>
  loadPreview(key: string): Promise<AiCheckPreview | null>
  /** 记下不发的文件和子文件夹（勾选框马上变，哪些发、多少字等主进程算好再换上）；出错时返回说明，重新读一遍 */
  setExclude(key: string, exclude: string[]): Promise<string | null>
  start(key: string, consent: boolean): Promise<void>
  cancel(key: string): void
}

/** 每份作业最近一次检查的编号：取消或重新开始后，之前那次的结果到了也不用 */
const runs: Record<string, number> = {}
const previewSeq: Record<string, number> = {}

/**
 * AI 检查的状态按作业放在 store 里：离开工作区再回来，检查结果和进行中的检查都还在（重启应用后清空）
 */
export const useAiCheck = create<AiCheckStore>()((set, get) => {
  const patch = (key: string, p: Partial<AiCheckEntry>): void =>
    set({ entries: { ...get().entries, [key]: { ...(get().entries[key] ?? EMPTY_AI_CHECK), ...p } } })
  return {
    entries: {},
    async loadPreview(key) {
      const my = (previewSeq[key] = (previewSeq[key] ?? 0) + 1)
      patch(key, { previewLoading: true })
      try {
        const preview = await api.assignments.checkPreview(key)
        if (previewSeq[key] === my) patch(key, { preview, previewLoading: false, previewError: null })
        return preview
      } catch (err) {
        if (previewSeq[key] === my) patch(key, { previewLoading: false, previewError: err instanceof Error ? err.message : String(err) })
        return null
      }
    },
    async setExclude(key, exclude) {
      const my = (previewSeq[key] = (previewSeq[key] ?? 0) + 1)
      const preview = get().entries[key]?.preview
      if (preview) patch(key, { preview: { ...preview, exclude } })
      try {
        const next = await api.assignments.setCheckExclude(key, exclude)
        if (previewSeq[key] === my) patch(key, { preview: next, previewError: null })
        return null
      } catch (err) {
        if (previewSeq[key] === my) void get().loadPreview(key)
        return err instanceof Error ? err.message : String(err)
      }
    },
    async start(key, consent) {
      const run = (runs[key] = (runs[key] ?? 0) + 1)
      patch(key, { running: true, error: null })
      try {
        const result = await api.assignments.check(key, { consent })
        if (runs[key] === run) patch(key, { running: false, result })
      } catch (err) {
        if (runs[key] === run) patch(key, { running: false, error: err instanceof ApiError ? err : new ApiError(String(err)) })
      }
      // 同意与否、文件列表可能变了（如刚同意过、刚换了供应商）
      if (runs[key] === run) void get().loadPreview(key)
    },
    cancel(key) {
      runs[key] = (runs[key] ?? 0) + 1
      patch(key, { running: false })
      api.assignments.cancelCheck(key).catch(() => {})
    }
  }
})
