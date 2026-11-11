import Btn from '../courses/Btn'
import { useOpenMotion } from '../../hooks/useOpenMotion'
import { useThemeTrial } from '../../hooks/useThemeTrial'
import { cx } from '../../ui/format'
import styles from './Themes.module.css'

/**
 * 试用主题工坊的主题时，窗口下面的提示条：「保留这个主题吗？N 秒后自动撤销」。主题把界面弄得点不了、看不见时，不用点什么，到时间自己撤销。
 * 出现 / 消失时淡入淡出、上下动一点（收起的动画放完再拿掉）。数据在 hooks/useThemeTrial
 */
export default function ThemeTrialBar(): React.JSX.Element | null {
  const t = useThemeTrial()
  const m = useOpenMotion(t.open)
  if (!m.shown) return null
  return (
    <div className={cx(styles.trial, !t.open && styles.trialOut)} role="group" aria-label="保留这个主题？" data-closing={!t.open || undefined} onTransitionEnd={m.onTransitionEnd}>
      <span className={styles.trialText} role="status">
        已套用「{t.name}」，保留这个主题吗？
      </span>
      <span className={styles.trialCount}>{t.seconds} 秒后自动撤销</span>
      <Btn size="sm" variant="primary" disabled={!t.open} onClick={t.keep}>
        保留
      </Btn>
      <Btn size="sm" disabled={!t.open} onClick={t.revert}>
        撤销
      </Btn>
    </div>
  )
}
