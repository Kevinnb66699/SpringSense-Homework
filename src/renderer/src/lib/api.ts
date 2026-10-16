import type { Api, Bridge } from '@shared/api'
import type { AppEvent } from '@shared/types'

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
