import { useEffect } from 'react'
import { useOpenMotion } from '../../hooks/useOpenMotion'
import { cx } from '../../ui/format'
import styles from './Plaza.module.css'

interface Props {
  open: boolean
  children: React.ReactNode
  /**
   * 包着内容的那层的类名（如上面的间距 gapTop：和内容一起收起，不会在拿掉时跳一下）。
   * 加在收起的那层（grid 的那一格）里面再套的一层上：加在那一格自己身上的 padding 收不掉（0fr 也留着 padding 的高度）
   */
  innerClassName?: string
  /** 消失的动画放完了、里面的内容拿掉了（列表据此拿掉这一行）；一开始就是 open={false} 时马上来 */
  onExited?(): void
}

/**
 * 出现 / 消失时展开、收起并淡入淡出（--ss-motion、--ss-ease）：出现时从 0 高展开，消失时收起，放完才拿掉里面的内容。
 * 系统设置了「减少动态效果」时直接出现、消失
 */
export default function Reveal({ open, children, innerClassName, onExited }: Props): React.JSX.Element | null {
  const m = useOpenMotion(open)
  useEffect(() => {
    if (!m.shown) onExited?.()
  }, [m.shown])
  if (!m.shown) return null
  return (
    <div className={cx(styles.reveal, !open && styles.revealOut)} data-reveal={open ? 'open' : 'closing'} onTransitionEnd={m.onTransitionEnd}>
      <div className={styles.revealInner}>{innerClassName ? <div className={innerClassName}>{children}</div> : children}</div>
    </div>
  )
}
