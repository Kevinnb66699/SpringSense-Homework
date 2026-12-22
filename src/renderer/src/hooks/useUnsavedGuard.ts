import { useEffect, useRef } from 'react'
import { api, onSaveAllRequest, setUnsaved, setUnsavedFiles } from '../lib/api'

// 当前页面（同一时间只有一个页面使用本 hook）的编辑器是否有未保存的修改
let pageDirty = false
/** 有没保存的修改的是哪些文件：AI 工具（main/core/agentOps.ts）不改、不提交它们 */
export interface UnsavedFiles {
  courseId: string
  paths: string[]
}
// 离开页面时发出、还没写完的自动保存：写完之前仍告诉主进程有未保存的修改，关闭窗口/退出时的"全部保存"会等它们写完
const autosaves = new Set<Promise<boolean>>()
/** 离开「笔记」页时没能存好的一篇（文件夹不见了、磁盘满了）；saved：编辑器上次读到、存好的内容 */
export interface Draft {
  path: string
  text: string
  saved: string
}
// 笔记文件夹的编号 → 没能存好的：留在内存里，再打开「笔记」页时放回编辑器接着存；关闭窗口/退出时照样会问，选保存就再试一次
const drafts = new Map<string, Draft[]>()
let offDrafts: (() => void) | null = null
const report = (): void => setUnsaved(pageDirty || autosaves.size > 0 || drafts.size > 0)

/** 登记一次离开页面时的自动保存；write 的结果为是否全部保存成功（失败由调用方提示用户） */
export function trackAutosave(write: Promise<boolean>): void {
  autosaves.add(write)
  const off = onSaveAllRequest(() => write)
  report()
  const settle = (): void => {
    autosaves.delete(write)
    off()
    report()
  }
  void write.then(settle, settle)
}

async function saveDrafts(): Promise<boolean> {
  for (const [id, list] of [...drafts])
    for (const d of list) {
      try {
        await api.notes.save(id, d.path, d.text, d.saved)
      } catch {
        return false
      }
      setDrafts(id, (drafts.get(id) ?? []).filter((x) => x !== d))
    }
  return true
}

function setDrafts(id: string, list: Draft[]): void {
  if (list.length) drafts.set(id, list)
  else drafts.delete(id)
  if (drafts.size) offDrafts ??= onSaveAllRequest(saveDrafts)
  else {
    offDrafts?.()
    offDrafts = null
  }
  report()
}

export const keepDraft = (id: string, d: Draft): void => setDrafts(id, [...(drafts.get(id) ?? []).filter((x) => x.path !== d.path), d])
export const hasDrafts = (id: string): boolean => drafts.has(id)
/** 拿走（放回编辑器，或者不要了） */
export function takeDrafts(id: string): Draft[] {
  const list = drafts.get(id) ?? []
  if (list.length) setDrafts(id, [])
  return list
}

/** 离开页面时的自动保存都写完了（不管成功没有）：回到作业时先等它们写完，再从磁盘读 */
export function autosaved(): Promise<void> {
  return Promise.allSettled([...autosaves]).then(() => {})
}

/**
 * 有未保存的编辑时：通知主进程（关闭窗口/退出前询问，并可请求全部保存），并拦截页面重载。
 * dirty 用于通知主进程；isDirtyNow 在页面卸载前同步检查最新状态；saveAll 返回是否全部保存成功。
 * files：是哪些文件（作业工作区的编辑器报给主进程，离开页面时清掉）
 */
export function useUnsavedGuard(dirty: boolean, isDirtyNow: () => boolean, saveAll: () => Promise<boolean>, files?: UnsavedFiles): void {
  const ref = useRef({ isDirtyNow, saveAll })
  ref.current = { isDirtyNow, saveAll }

  useEffect(() => {
    pageDirty = dirty
    report()
  }, [dirty])

  const fileKey = files ? JSON.stringify([files.courseId, files.paths]) : ''
  useEffect(() => {
    if (!files) return
    setUnsavedFiles(files.paths.map((path) => ({ courseId: files.courseId, path })))
    return () => setUnsavedFiles([])
  }, [fileKey])

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent): void => {
      if (!ref.current.isDirtyNow()) return
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    const off = onSaveAllRequest(() => ref.current.saveAll())
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      off()
      pageDirty = false
      report()
    }
  }, [])
}
