import type { CopyState } from '../hooks/useCopyText'
import { cx } from './format'
import styles from './CopyLabel.module.css'

const LABELS: [CopyState, string][] = [
  ['idle', '复制'],
  ['copied', '已复制'],
  ['failed', '复制失败']
]

/**
 * 「复制」按钮上的字：三种状态的字叠在同一格里，按钮按最长的那个定宽——复制后按钮不会变宽、把旁边的内容（如 SSH 公钥）挤得换行。
 * 只显示现在这个（换的时候淡入淡出）；别的读屏不读，按钮的名字就是现在这个字
 */
export default function CopyLabel({ state }: { state: CopyState }): React.JSX.Element {
  return (
    <span className={styles.stack}>
      {LABELS.map(([s, text]) => (
        <span key={s} className={cx(styles.label, s === state && styles.on)} aria-hidden={s !== state || undefined}>
          {text}
        </span>
      ))}
    </span>
  )
}
