import { cx } from '../../ui/format'
import styles from './IconButton.module.css'

interface Props {
  /** 无障碍名称，同时作为悬停提示 */
  label: string
  onClick(e: React.MouseEvent<HTMLButtonElement>): void
  disabled?: boolean
  /** 正在忙（如刷新中）：不能点、鼠标显示忙，但不用 disabled，焦点留在按钮上（disabled 会把焦点丢到 body） */
  busy?: boolean
  /** 26（文件栏/右栏工具条）或 28（编辑区工具条） */
  size?: 26 | 28 | 32
  className?: string
  children: React.ReactNode
}

/** 只有图标的小按钮（带中文 aria-label） */
export default function IconButton({ label, onClick, disabled, busy, size = 26, className, children }: Props): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      className={cx(styles.btn, className)}
      style={{ width: size, height: size }}
      onClick={busy ? undefined : onClick}
    >
      {children}
    </button>
  )
}
