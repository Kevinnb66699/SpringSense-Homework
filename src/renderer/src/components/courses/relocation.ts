import type { CourseStatus } from '@shared/types'

/** 原来的文件夹已经找不到了（被移动了、在没插上的移动硬盘上） */
export const oldFolderGone = (status: CourseStatus | null): boolean => status?.state.kind === 'not_cloned'

/** 不能换文件夹的原因：原来文件夹里还没处理完的东西换了位置就找不到了 */
export function relocateBlockedReason(status: CourseStatus | null): string | null {
  if (status?.stashPending && !oldFolderGone(status)) return '原来的文件夹里有自动暂存、还没恢复的修改。请先在课程卡片上点「恢复暂存的修改」，再换文件夹'
  if (status?.state.kind === 'conflict') return '原来的文件夹里还有没解决的冲突。请先解决冲突，再换文件夹'
  if (status?.state.kind === 'busy') return '正在同步或提交，等它完成后再换文件夹'
  return null
}

/** 换了文件夹之后，原来文件夹里应用就不再管的东西 */
export function leftBehind(status: CourseStatus | null): string[] {
  const out: string[] = []
  if (status && status.myUnpushedCommits > 0) out.push(`${status.myUnpushedCommits} 次没推送到 GitHub 的提交`)
  if (status && status.dirtyFiles > 0) out.push(`${status.dirtyFiles} 个没提交的修改`)
  // 选的不是原来那个文件夹（移走的）的话，自动暂存的修改留在原来文件夹的 git stash 里
  if (status?.stashPending && oldFolderGone(status))
    out.push('被自动暂存、尚未恢复的修改（选的不是原来那个文件夹的话，它们留在原来文件夹的 git stash「springsense-autostash」里）')
  return out
}
