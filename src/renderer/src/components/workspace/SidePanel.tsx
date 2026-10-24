import { cx } from '../../ui/format'
import IconButton from './IconButton'
import { IconPanelRightClose, IconPanelRightOpen } from './icons'
import styles from './SidePanel.module.css'

export type SideTab = 'submit' | 'check' | 'history'

interface Props {
  tab: SideTab
  onTab(tab: SideTab): void
  /** 改动数，显示在「提交」旁边 */
  changeCount: number
  onCollapse(): void
  children: React.ReactNode
}

/** 右栏：「提交 n / AI 检查 / 历史」切换 + 收起按钮 */
export default function SidePanel({ tab, onTab, changeCount, onCollapse, children }: Props): React.JSX.Element {
  const tabBtn = (key: SideTab, label: string, badge?: number): React.JSX.Element => (
    <button
      type="button"
      role="tab"
      id={`ss-side-${key}`}
      aria-selected={tab === key}
      aria-label={badge ? `${label}，${badge} 个改动` : undefined}
      aria-controls="ss-side-panel"
      className={cx(styles.tab, tab === key && styles.tabOn)}
      onClick={() => onTab(key)}
    >
      {label}
      {!!badge && (
        <span className={styles.badge} aria-hidden="true">
          {badge}
        </span>
      )}
    </button>
  )
  return (
    <aside className={styles.side} aria-label="提交与历史">
      <div className={styles.head}>
        <div role="tablist" aria-label="提交与历史" className={styles.tabs}>
          {tabBtn('submit', '提交', changeCount)}
          {tabBtn('check', 'AI 检查')}
          {tabBtn('history', '历史')}
        </div>
        <IconButton label="收起右栏" onClick={onCollapse}>
          <IconPanelRightClose size={16} />
        </IconButton>
      </div>
      <div id="ss-side-panel" role="tabpanel" aria-labelledby={`ss-side-${tab}`} className={styles.body}>
        {children}
      </div>
    </aside>
  )
}

/** 收起后的窄条 */
export function CollapsedSide({ changeCount, onOpen }: { changeCount: number; onOpen(): void }): React.JSX.Element {
  return (
    <div className={styles.strip}>
      <IconButton label="展开右栏" onClick={onOpen}>
        <IconPanelRightOpen size={16} />
      </IconButton>
      <span className={styles.stripLabel}>提交与历史</span>
      {changeCount > 0 && (
        <span className={styles.badge} title={`${changeCount} 个改动`}>
          {changeCount}
        </span>
      )}
    </div>
  )
}
