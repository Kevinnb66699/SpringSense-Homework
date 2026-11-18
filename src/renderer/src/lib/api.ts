import type { Api, Bridge } from '@shared/api'
import type { AppEvent, ImportResult } from '@shared/types'

declare global {
  interface Window {
    bridge: Bridge
  }
}

/** 主进程返回的错误：message 给用户看，detail 是技术细节（git 输出），可在"查看详情"里展示 */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly detail?: string
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/** 类型安全的主进程接口：api.courses.list() 等 */
export const api: Api = new Proxy({} as Api, {
  get: (_t, ns: string) =>
    new Proxy(
      {},
      {
        get:
          (_t2, method: string) =>
          async (...args: unknown[]) => {
            const r = await window.bridge.invoke(`${ns}.${method}`, ...args)
            if (!r.ok) throw new ApiError(r.error, r.detail)
            return r.value
          }
      }
    )
})

export function onAppEvent(listener: (event: AppEvent) => void): () => void {
  return window.bridge.onEvent(listener)
}

export function pathForFile(file: File): string {
  return window.bridge.pathForFile(file)
}

/** 把拖进来 / 粘贴的本地文件和文件夹（有本地路径的 File）复制到课程仓库的 destDir（在作业文件夹 dir 里，记到它的撤销历史里） */
export async function importFiles(courseId: string, destDir: string, files: File[], dir: string): Promise<ImportResult> {
  const r = await window.bridge.importFiles(courseId, destDir, files, dir)
  if (!r.ok) throw new ApiError(r.error, r.detail)
  return r.value as ImportResult
}

/** 告诉主进程当前是否有未保存的编辑（关闭窗口 / 退出 / 重新加载前据此询问是否保存） */
export function setUnsaved(unsaved: boolean): void {
  window.bridge.setUnsaved(unsaved)
}

/** 告诉主进程编辑器里有没保存的修改的是哪些文件（AI 工具不改、不提交它们） */
export function setUnsavedFiles(files: { courseId: string; path: string }[]): void {
  window.bridge.setUnsavedFiles(files)
}

/** 主进程关闭窗口前请求"全部保存"：handler 返回是否全部保存成功。返回取消注册函数 */
export function onSaveAllRequest(handler: () => Promise<boolean>): () => void {
  return window.bridge.onSaveAllRequest(handler)
}
