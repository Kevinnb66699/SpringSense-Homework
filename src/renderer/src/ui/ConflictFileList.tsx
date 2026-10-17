import type { ConflictFile } from '@shared/types'
import { cx, splitPath } from './format'
import { fileKindOf, isImagePath } from './gitStatus'
import { IconCheck, IconFile, IconFileCode, IconFileText, IconImage, IconTable } from './icons'
import styles from './ConflictFileList.module.css'

/** 已解决时选的是哪种：保留我的 / 采用对方的 / 手动合并 */
export type ConflictResolution = 'mine' | 'incoming' | 'manual'

export interface ConflictFileListProps {
  files: ConflictFile[]
  selected: string | null
  onSelect(path: string): void
  /** 对方叫什么：拉课程库时是「课程库」，同步自己的远端时是「远端作业库」，恢复未提交修改时是「更新后的版本」 */
  incomingLabel?: string
  /** 「采用了 … 」后面的说法，默认「<incomingLabel>的版本」 */
  incomingVersion?: string
  /** 每个文件里的冲突块数，用于「2 处冲突」 */
  hunkCounts?: Record<string, number>
  /** 已解决文件选的是哪种，用于副标题 */
  resolutions?: Record<string, ConflictResolution>
  /** 正在手动编辑的文件 */
  editing?: string | null
  /** 列表下面的一句说明 */
  footnote?: React.ReactNode
  className?: string
}

function subtitle(
  f: ConflictFile,
  incoming: string,
  incomingVersion: string,
  hunks: number | undefined,
  how: ConflictResolution | undefined,
  editing: boolean
): string {
  if (f.resolved) {
    if (how === 'mine') return '保留了你的版本'
    if (how === 'incoming') return `采用了${incomingVersion}`
    if (how === 'manual') return '用了手动合并的内容'
    return '已处理'
  }
  if (editing) return '手动编辑中'
  // 共同祖先里没有、只有一方有：文件夹被移动过，不是另一方删除了它
  if (f.baseExists === false && f.mineExists !== f.incomingExists) return f.mineExists ? '只存在于你这边' : `只存在于${incoming}这边`
  if (!f.incomingExists) return `${incoming}删除了它，你改过`
  if (!f.mineExists) return '你删除了它，对方改过'
  if (f.binary) return isImagePath(f.path) ? '图片，只能二选一' : '二进制文件，只能二选一'
  return hunks ? `${hunks} 处冲突` : '两边都改了'
}

function iconOf(f: ConflictFile): { Icon: typeof IconFile; tone?: string } {
  const kind = fileKindOf(f.path)
  if (kind === 'image') return { Icon: IconImage, tone: styles.iconImage }
  if (kind === 'table') return { Icon: IconTable, tone: styles.iconTable }
  if (kind === 'code') return { Icon: IconFileCode, tone: styles.iconCode }
  if (f.binary) return { Icon: IconFile, tone: styles.iconOther }
  return { Icon: IconFileText }
}

/** 解决冲突页左侧：冲突文件列表，每项显示路径和「待处理 / 已解决 ✓」 */
export default function ConflictFileList({
  files,
  selected,
  onSelect,
  incomingLabel = '课程库',
  incomingVersion = `${incomingLabel}的版本`,
  hunkCounts,
  resolutions,
  editing,
  footnote,
  className
}: ConflictFileListProps): React.JSX.Element {
  return (
    <nav className={cx(styles.list, className)} aria-label="冲突文件">
      <span className={styles.heading}>冲突文件</span>
      {files.map((f) => {
        const { dir, name } = splitPath(f.path)
        const on = f.path === selected
        const { Icon, tone } = iconOf(f)
        return (
          <button
            key={f.path}
            type="button"
            className={cx(styles.item, on && styles.itemOn)}
            aria-current={on ? 'true' : undefined}
            onClick={() => onSelect(f.path)}
          >
            <Icon size={16} className={cx(styles.icon, tone)} />
            <span className={styles.main}>
              <span className={styles.path}>
                <span className={styles.dir}>{dir}</span>
                {name}
              </span>
              <span className={styles.status}>
                {f.resolved ? (
                  <span className={styles.resolved}>
                    <IconCheck size={13} strokeWidth={2.6} />
                    已解决
                  </span>
                ) : (
                  <span className={styles.pending}>
                    <span className={styles.dot} aria-hidden="true" />
                    待处理
                  </span>
                )}
                <span className={styles.sub}>
                  · {subtitle(f, incomingLabel, incomingVersion, hunkCounts?.[f.path], resolutions?.[f.path], editing === f.path)}
                </span>
              </span>
            </span>
          </button>
        )
      })}
      {footnote && <span className={styles.footnote}>{footnote}</span>}
    </nav>
  )
}
