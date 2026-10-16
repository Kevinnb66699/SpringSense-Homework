import type { FileGitStatus } from '@shared/types'

const MARKS: Record<FileGitStatus, { text: string; color: string; label: string }> = {
  modified: { text: 'M', color: '#d48806', label: '已修改' },
  added: { text: 'A', color: '#389e0d', label: '新文件' },
  untracked: { text: 'U', color: '#389e0d', label: '新文件（未跟踪）' },
  deleted: { text: 'D', color: '#cf1322', label: '已删除' },
  conflicted: { text: '!', color: '#cf1322', label: '有冲突' },
  renamed: { text: 'R', color: '#d48806', label: '已重命名' }
}

/** 文件改动标记：M 已修改 / A、U 新文件 / D 已删除 / ! 冲突 / R 重命名 */
export default function GitStatusMark({ status }: { status: FileGitStatus }): React.JSX.Element {
  const m = MARKS[status]
  return (
    <span title={m.label} style={{ color: m.color, fontWeight: 600, fontFamily: 'monospace', flex: 'none' }}>
      {m.text}
    </span>
  )
}
