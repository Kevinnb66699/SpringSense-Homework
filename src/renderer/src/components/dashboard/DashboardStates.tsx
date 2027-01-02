import { Button } from 'antd'
import { IconArchive, IconCheckCircle } from '../../ui/icons'
import { IconFilter } from './icons'
import styles from './DashboardStates.module.css'

/** 读取作业列表时的卡片骨架（和真实卡片同一位置、同一大小） */
export function CardGridSkeleton({ count = 6 }: { count?: number }): React.JSX.Element {
  return (
    <div className={styles.grid} aria-busy="true" aria-label="正在读取作业">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={styles.card}>
          <div className={styles.row}>
            <span className={styles.skTag} />
            <span className={styles.skDir} style={{ width: i % 2 ? 80 : 96 }} />
          </div>
          <span className={styles.skTitle} style={{ width: `${[62, 54, 70][i % 3]}%` }} />
          <span className={styles.skLine} style={{ width: `${[88, 76, 82][i % 3]}%` }} />
          <span className={styles.grow} />
          <span className={styles.skDue} />
          <span className={styles.skStatus} />
        </div>
      ))}
    </div>
  )
}

interface EmptyProps {
  tab: 'ongoing' | 'history'
  /** 筛选中的课程代号（和「我的」）；空 = 全部 */
  filtered: string[]
  /** 只选了「我的」：自己添加的、不属于任何课的作业 */
  mineOnly: boolean
  onShowAll(): void
}

/** 当前分类（和筛选）下没有作业 */
export function EmptyAssignments({ tab, filtered, mineOnly, onShowAll }: EmptyProps): React.JSX.Element {
  const who = filtered.join('、')
  const [icon, title, text] = mineOnly
    ? [
        <IconFilter size={22} strokeWidth={1.9} />,
        tab === 'ongoing' ? '「我的」里现在没有进行中的作业' : '「我的」里还没有历史作业',
        tab === 'ongoing' ? '点「添加作业」，不选课程，就会出现在这里。' : '自己添加的、不属于任何课的作业，完成以后会出现在这里。'
      ]
    : filtered.length > 0
      ? [
          <IconFilter size={22} strokeWidth={1.9} />,
          tab === 'ongoing' ? `${who} 现在没有进行中的作业` : `${who} 还没有历史作业`,
          tab === 'ongoing' ? '可能都已经提交，或者老师还没发布新作业。' : '已经提交、或者你手动归档的作业会出现在这里。'
        ]
      : tab === 'ongoing'
        ? [<IconCheckCircle size={22} strokeWidth={1.9} />, '现在没有进行中的作业', '可能都已经提交，或者老师还没发布新作业。']
        : [<IconArchive size={22} strokeWidth={1.9} />, '还没有历史作业', '已经提交、或者你手动归档的作业会出现在这里。']
  return (
    <div className={styles.empty}>
      <span className={styles.emptyIcon}>{icon}</span>
      <span className={styles.emptyTitle}>{title}</span>
      <span className={styles.emptyText}>{text}</span>
      {filtered.length > 0 && (
        <Button size="small" className={styles.emptyBtn} onClick={onShowAll}>
          {mineOnly ? '看全部作业' : '看全部课程'}
        </Button>
      )}
    </div>
  )
}
