import type { ChangedFile } from './types'

/**
 * 提交 assignment-03：新增 2 个文件，修改 1 个文件（省略为 0 的项）。
 * 根目录的 .gitignore（ignoreRules）在作业前面单独提交，不算进去；只勾了它时就是那次提交的说明。
 * 提交面板（hooks/useSubmitPanel.ts）和 AI 工具的「提交」（main/core/agentOps.ts）共用
 */
export function buildCommitMessage(dir: string, files: Pick<ChangedFile, 'status' | 'ignoreRules'>[]): string {
  const work = files.filter((f) => !f.ignoreRules)
  if (files.length && !work.length) return '更新忽略规则（.gitignore）'
  let added = 0
  let modified = 0
  let deleted = 0
  for (const f of work) {
    if (f.status === 'added' || f.status === 'untracked') added++
    else if (f.status === 'deleted') deleted++
    else modified++
  }
  const parts = [
    added ? `新增 ${added} 个文件` : '',
    modified ? `修改 ${modified} 个文件` : '',
    deleted ? `删除 ${deleted} 个文件` : ''
  ].filter(Boolean)
  return parts.length ? `提交 ${dir}：${parts.join('，')}` : `提交 ${dir}`
}
