import { useRef } from 'react'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useAiCheck as useAiCheckStore } from '../store/aiCheck'
import { EMPTY_AI_FIX, useAiFix as useAiFixStore } from '../store/aiFix'
import { applyFixChange, fixCounts, groupChanges, serially, type FixTarget } from './aiFixChanges'

interface Options {
  courseId: string
  /** 订正前保存编辑器里未保存的文件（发送的是磁盘上的文件）；ok = false 时取消 */
  beforeFix?(): Promise<{ ok: boolean }>
  /** 改到打开着的编辑器里（useEditorTabs 的 applyEdit） */
  applyInEditor: FixTarget['inEditor']
  /** 直接改了磁盘上的文件（文件没在编辑器里打开）之后：刷新文件树、提交面板，打开着的预览重新读（等它读完了才应用这个文件的下一处） */
  onWritten?(path: string): void | Promise<void>
  /** 这个文件开着编辑器、有没保存的修改（「还没保存」的提醒只算这些文件） */
  unsaved(path: string): boolean
}

/** 每个文件正在应用的（key = 课程 id + 路径）：同一个文件的几处一处一处来，见 serially */
const applying = new Map<string, Promise<void>>()

/**
 * 一份作业的 AI 一键订正（状态在 store/aiFix.ts，离开工作区也还在）：开始 / 取消、列出的订正按文件分组、改「订正后」的内容、一处一处应用或跳过。
 * 发送的内容、同意、Key 都和 AI 检查共用（读 AI 检查的「会发送的内容」），附上最近一次 AI 检查的结果；两个同时只能进行一个
 */
export function useAiFix(key: string, opts: Options) {
  const feedback = useFeedback()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const entry = useAiFixStore((s) => s.entries[key]) ?? EMPTY_AI_FIX
  const check = useAiCheckStore((s) => s.entries[key])
  const store = useAiFixStore.getState
  const preview = check?.preview ?? null

  /** consent：同意把文件发送给当前 AI 供应商（和 AI 检查共用：没同意过时界面上要先确认） */
  const start = async (consent = false): Promise<void> => {
    if (store().entries[key]?.running || useAiCheckStore.getState().entries[key]?.running) return
    const saved = (await optsRef.current.beforeFix?.()) ?? { ok: true }
    if (!saved.ok) return feedback.error('有文件没能保存，已取消订正')
    const r = useAiCheckStore.getState().entries[key]?.result
    await store().start(key, consent, r ? { verdict: r.verdict, summary: r.summary, checklist: r.checklist, suggestions: r.suggestions } : null)
    // 同意与否、文件列表可能变了（刚同意过）：AI 检查那边「会发送的内容」重新读
    void useAiCheckStore.getState().loadPreview(key)
  }

  /**
   * 应用一处：在这时候的内容里重新找原文，正好一处才改；找不到时标成「内容已经变了」，出错时可以再点一次。
   * 同一个文件的上一处还在应用（读写文件、刷新预览要一会儿）时先等它完成，再在那之后的内容里找
   */
  const apply = async (id: string): Promise<void> => {
    const c = store().entries[key]?.changes.find((x) => x.id === id)
    if (!c || (c.status !== 'pending' && c.status !== 'stale')) return
    const before = c.status
    store().patchChange(key, id, { status: 'applying', error: null })
    const { courseId } = optsRef.current
    const out = await serially(applying, `${courseId}\n${c.file}`, async () => {
      const o = optsRef.current
      const r = await applyFixChange({ inEditor: o.applyInEditor, read: (p) => api.files.read(courseId, p), write: (p, t) => api.files.write(courseId, p, t) }, c)
      if (r.kind === 'applied' && !r.inEditor) await o.onWritten?.(c.file)
      return r
    })
    if (out.kind === 'applied') store().patchChange(key, id, { status: 'applied', inEditor: out.inEditor })
    else if (out.kind === 'stale') store().patchChange(key, id, { status: 'stale' })
    else store().patchChange(key, id, { status: before, error: out.message })
  }

  const sendable = !!preview?.files.some((f) => f.send === 'full' || f.send === 'truncated')
  return {
    ...entry,
    groups: groupChanges(entry.changes),
    counts: fixCounts(entry.changes, opts.unsaved),
    /** 能不能开始：配置好了 AI、有要发送的文件、AI 检查和订正都没在进行 */
    canStart: !!preview?.hasKey && sendable && !entry.running && !check?.running,
    /** 还没同意把文件发送给当前供应商（和 AI 检查共用） */
    needsConsent: !!preview?.needsConsent,
    /** 发给谁，如「DeepSeek（api.deepseek.com）」 */
    provider: preview ? `${preview.provider.name}（${preview.provider.host}）` : null,
    start,
    cancel: () => store().cancel(key),
    /** 改「订正后」的内容（应用之前） */
    edit: (id: string, text: string) => store().patchChange(key, id, { text }),
    apply,
    skip: (id: string) => {
      const c = store().entries[key]?.changes.find((x) => x.id === id)
      if (c && c.status !== 'applying' && c.status !== 'applied') store().patchChange(key, id, { status: 'skipped', error: null })
    }
  }
}
