// OWNER: courses-sync agent. 以下为跨模块依赖的签名桩，实现时保持签名不变。
import type { Course, SyncResult } from '@shared/types'
import type { AppContext } from './context'

/** 获取课程更新：fetch origin + upstream，合并 upstream/<upstreamBranch>（自动暂存/恢复未提交修改）。内部获取 course lock。 */
export async function syncCourse(_ctx: AppContext, _courseId: string): Promise<SyncResult> {
  throw new Error('未实现')
}

/**
 * 把 source 远端的分支合并进当前分支（含 stash 处理与冲突检测）。
 * 调用方必须已持有 course lock，且已 fetch 过该远端。submit 在 push 被拒绝时用 source='origin' 调用。
 */
export async function mergeIncoming(_ctx: AppContext, _course: Course, _source: 'upstream' | 'origin'): Promise<SyncResult> {
  throw new Error('未实现')
}

/** 恢复应用自动暂存的未提交修改（见 SPEC 1.2）。调用方须持有 course lock。 */
export async function restoreAutostash(_ctx: AppContext, _course: Course): Promise<SyncResult> {
  throw new Error('未实现')
}
