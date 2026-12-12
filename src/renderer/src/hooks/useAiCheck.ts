import { useCallback, useMemo, useRef } from 'react'
import { setFileIncluded, setFolderIncluded, topFolder } from '@shared/aiCheckSelect'
import { useFeedback } from '../lib/feedback'
import { EMPTY_AI_CHECK, useAiCheck as useAiCheckStore } from '../store/aiCheck'
import { useAiFix as useAiFixStore } from '../store/aiFix'
import { folderFiles, sendList } from './aiCheckFiles'

interface Options {
  /** 检查前保存编辑器里未保存的文件（检查的是磁盘上的文件）；ok = false 时取消检查 */
  beforeCheck?(): Promise<{ ok: boolean }>
}

/** 一份作业的 AI 检查：会发送的内容（勾选发哪些文件，一键订正也按它发）、开始 / 取消、结果（状态在 store/aiCheck.ts，离开工作区也还在） */
export function useAiCheck(key: string, opts: Options = {}) {
  const feedback = useFeedback()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const entry = useAiCheckStore((s) => s.entries[key]) ?? EMPTY_AI_CHECK
  const store = useAiCheckStore.getState
  // 不随渲染变化：工作区在切到「AI 检查」时调用它（放在 effect 的依赖里）
  const loadPreview = useCallback(() => useAiCheckStore.getState().loadPreview(key), [key])

  /** AI 一键订正正在进行（和检查同时只能进行一个） */
  const fixing = (): boolean => !!useAiFixStore.getState().entries[key]?.running
  const dir = key.slice(key.indexOf('/') + 1)
  const list = useMemo(() => sendList(entry.preview, dir), [entry.preview, dir])

  const saveExclude = async (next: (exclude: string[]) => string[]): Promise<void> => {
    const preview = store().entries[key]?.preview
    if (!preview) return
    const error = await store().setExclude(key, next(preview.exclude))
    if (error) feedback.error(`没能记下要发送的文件：${error}`)
  }

  /** consent：同意把文件发送给当前 AI 供应商（第一次检查、换了供应商时界面上要先确认）；一键订正正在进行时不开始 */
  const start = async (consent = false): Promise<void> => {
    if (fixing()) return
    const saved = (await optsRef.current.beforeCheck?.()) ?? { ok: true }
    if (!saved.ok) return feedback.error('有文件没能保存，已取消检查')
    await store().start(key, consent)
  }

  return {
    ...entry,
    loadPreview,
    /** 文件有变化时：读过「会发送的内容」才重新读 */
    refreshPreview: () => {
      if (store().entries[key]?.preview) void store().loadPreview(key)
    },
    start,
    /** 「会发送的内容」：根目录的文件、第一层子文件夹（见 aiCheckFiles.ts） */
    list,
    /** 勾上 / 取消勾选一个文件（按作业记着） */
    setFile: (path: string, include: boolean): Promise<void> =>
      saveExclude((exclude) => {
        const prefix = topFolder(path, dir)
        const preview = store().entries[key]?.preview
        return setFileIncluded(exclude, path, include, prefix && preview ? { prefix, files: folderFiles(preview, prefix) } : undefined)
      }),
    /** 勾上 / 取消整个子文件夹（prefix 以 / 结尾；取消之后里面新建的也不发） */
    setFolder: (prefix: string, include: boolean): Promise<void> => saveExclude((exclude) => setFolderIncluded(exclude, prefix, include)),
    /** 一键检查（提交面板里的「AI 检查」）：同意过就直接开始；没同意过、没配置 AI 时只读出要发送的内容，让你在 AI 检查页里先确认；检查、一键订正正在进行时不开始 */
    quickStart: async (): Promise<void> => {
      if (store().entries[key]?.running || fixing()) return
      const preview = await store().loadPreview(key)
      if (preview?.hasKey && !preview.needsConsent) await start(false)
    },
    cancel: () => store().cancel(key)
  }
}
