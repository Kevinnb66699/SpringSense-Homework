import type { FileNode } from './types'
import { cx } from './format'
import { GIT_MARKS, fileKindOf, type FileKind } from './gitStatus'
import {
  IconChevronDown,
  IconFile,
  IconFileCode,
  IconFileText,
  IconFolder,
  IconFolderOpen,
  IconImage,
  IconPlaySquare,
  IconTable,
  type IconProps
} from './icons'
import styles from './FileTreeRow.module.css'

export interface FileTreeRowProps {
  node: FileNode
  /** 层级：作业文件夹本身是 0，里面的文件/文件夹从 1 开始 */
  depth: number
  /** 文件夹是否展开 */
  expanded?: boolean
  selected?: boolean
  /** 右键菜单打开时给这一行描边 */
  active?: boolean
  /** 文件夹：里面有改动时在名字后面显示橙点 */
  hasChangesInside?: boolean
  /** event：看按没按着 ⌘ / ⇧（多选） */
  onClick(node: FileNode, event: React.MouseEvent<HTMLElement>): void
  onContextMenu?(node: FileNode, event: React.MouseEvent<HTMLElement>): void
  className?: string
}

const FILE_ICON: Record<FileKind, (p: IconProps) => React.JSX.Element> = {
  markdown: IconFileText,
  table: IconTable,
  image: IconImage,
  code: IconFileCode,
  pdf: IconFileText,
  media: IconPlaySquare,
  other: IconFile
}

/** 文件树的一行：缩进、图标、名字、改动标记（M 已修改 / A、U 新文件 / D 已删除 / ! 冲突 / R 重命名） */
export default function FileTreeRow({
  node,
  depth,
  expanded = false,
  selected = false,
  active = false,
  hasChangesInside = false,
  onClick,
  onContextMenu,
  className
}: FileTreeRowProps): React.JSX.Element {
  const isDir = node.type === 'dir'
  const status = node.gitStatus
  const mark = status ? GIT_MARKS[status] : null
  const deleted = status === 'deleted'
  const kind = fileKindOf(node.name)
  const Icon = FILE_ICON[kind]
  // 读屏：名字作为名称，改动状态作为补充说明
  const description = [mark?.label, isDir && hasChangesInside ? '里面有改动' : null].filter(Boolean).join('，')

  return (
    <button
      type="button"
      role="treeitem"
      aria-label={node.name}
      aria-description={description || undefined}
      aria-level={depth + 1}
      aria-selected={selected}
      aria-expanded={isDir ? expanded : undefined}
      title={node.path}
      className={cx(
        styles.row,
        selected && styles.selected,
        active && styles.active,
        deleted && styles.deleted,
        status === 'conflicted' && styles.conflicted,
        !isDir && styles[`kind_${kind}`],
        className
      )}
      style={{ paddingLeft: 4 + depth * 16 + (isDir ? 0 : 20) }}
      onClick={(e) => onClick(node, e)}
      onContextMenu={
        onContextMenu
          ? (e) => {
              e.preventDefault()
              onContextMenu(node, e)
            }
          : undefined
      }
    >
      {isDir ? (
        <>
          <IconChevronDown size={14} className={cx(styles.chevron, !expanded && styles.chevronClosed)} />
          {expanded ? <IconFolderOpen size={16} className={styles.folder} /> : <IconFolder size={16} className={styles.folder} />}
        </>
      ) : (
        <Icon size={16} className={styles.icon} />
      )}
      <span className={styles.name}>{node.name}</span>
      {isDir && hasChangesInside && <span className={styles.dot} title="里面有改动" />}
      {mark && (
        <span className={cx(styles.mark, styles[`tone_${mark.tone}`])} title={mark.label}>
          {mark.letter}
        </span>
      )}
    </button>
  )
}
