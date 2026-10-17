/**
 * 组件用到的数据结构（照抄交付要求里的定义）。
 * 程序里的 src/shared/types.ts 是它们的超集，接入时直接换成 `@shared/types` 即可。
 */

export type SubmissionStatus = 'not_submitted' | 'editing' | 'submitted' | 'modified_after_submit' | 'unpushed'

export interface AssignmentInfo {
  key: string
  courseId: string
  courseName: string
  dir: string
  title: string
  summary: string | null
  requirements: string[]
  deadline: string | null // ISO 8601
  deadlineText: string | null // README 原文片段
  deadlineSource: 'ai' | 'regex' | 'manual' | null
  hidden: boolean
  archived: boolean
  status: SubmissionStatus
  lastSubmittedAt: string | null
  changedFiles: number
  category: 'ongoing' | 'history'
  extraction: 'pending' | 'done' | 'failed' | 'skipped'
}

export type FileGitStatus = 'modified' | 'added' | 'deleted' | 'untracked' | 'conflicted' | 'renamed'

export interface FileNode {
  name: string
  path: string
  type: 'file' | 'dir'
  gitStatus?: FileGitStatus
  children?: FileNode[]
}

export interface ChangedFile {
  path: string
  status: FileGitStatus
  inAssignment: boolean
  /** 程序里 renamed 时带原路径（可选） */
  oldPath?: string
}

export interface CommitInfo {
  sha: string
  shortSha: string
  subject: string
  authorName: string
  date: string
  isMerge: boolean
  isMine: boolean
  pushed: boolean
  files: { path: string; status: FileGitStatus }[]
}

export interface ConflictFile {
  path: string
  binary: boolean
  mineExists: boolean
  incomingExists: boolean
  resolved: boolean
}
