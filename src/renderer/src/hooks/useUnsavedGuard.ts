import { useEffect, useRef } from 'react'
import { onSaveAllRequest, setUnsaved, setUnsavedFiles } from '../lib/api'

// 当前页面（同一时间只有一个页面使用本 hook）的编辑器是否有未保存的修改
let pageDirty = false
/** 有没保存的修改的是哪些文件：AI 工具（main/core/agentOps.ts）不改、不提交它们 */
export interface UnsavedFiles {
  courseId: string
  paths: string[]
}
// 离开页面时发出、还没写完的自动保存：写完之前仍告诉主进程有未保存的修改，关闭窗口/退出时的"全部保存"会等它们写完
const autosaves = new Set<Promise<boolean>>()
const report = (): void => setUnsaved(pageDirty || autosaves.size > 0)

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
