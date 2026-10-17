import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { cx } from '../../ui/format'
import { IconSpinner } from '../../ui/icons'
import styles from './Btn.module.css'

export interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** default 白底描边；primary 墨蓝实心；danger 红色实心；dangerText 白底红字；soft 浅墨蓝底；warn 白底橙字；link 纯文字 */
  variant?: 'default' | 'primary' | 'danger' | 'dangerText' | 'soft' | 'warn' | 'link' | 'success'
  /** sm 28 / md 32 / lg 34 */
  size?: 'sm' | 'md' | 'lg'
  icon?: ReactNode
  loading?: boolean
  ref?: Ref<HTMLButtonElement>
}

/** 画布里的紧凑按钮（课程卡片操作、设置页小按钮等），颜色全部来自 tokens.css */
export default function Btn({ variant = 'default', size = 'md', icon, loading, disabled, className, children, ref, ...rest }: BtnProps): React.JSX.Element {
  return (
    <button
      ref={ref}
      type="button"
      className={cx(styles.btn, styles[variant], styles[size], className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <IconSpinner size={size === 'sm' ? 13 : 14} className={styles.spin} /> : icon}
      {children}
    </button>
  )
}
