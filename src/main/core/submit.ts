// OWNER: files-git agent. 以下为跨模块依赖的签名桩，实现时保持签名不变。
import type { Course, SubmitResult } from '@shared/types'
import type { AppContext } from './context'

/** push 当前分支到 origin；被拒绝时 fetch + mergeIncoming('origin') 后重试。调用方须持有 course lock。不抛错，失败写在 pushError。 */
export async function pushWithRetry(_ctx: AppContext, _course: Course): Promise<SubmitResult> {
  throw new Error('未实现')
}
