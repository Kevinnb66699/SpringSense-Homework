import { scheduleLabel } from '@shared/manualAssignments'
import type { PlazaItem } from '@shared/plaza'
import CourseTag from '../../ui/CourseTag'
import { cx, formatDeadline, formatShortTime } from '../../ui/format'
import { IconCheck, IconMessage, IconRepeat } from '../../ui/icons'
import PlazaAvatar from './PlazaAvatar'
import styles from './Plaza.module.css'

interface Props {
  item: PlazaItem
  now: Date
  selected: boolean
  /** 已经拉取到看板上了（或者是自己发布的） */
  pulled: boolean
  /** 自己有这门课时的课程名（悬停课程标签时显示） */
  courseName?: string
  onOpen(): void
}

/** 「每周四 21:00」/「截止 11月10日 周二 21:00」/「已截止 · …」 */
export function plazaWhen(item: Pick<PlazaItem, 'schedule'>, now: Date): string {
  const s = item.schedule
  if (s.kind === 'weekly') return scheduleLabel(s)
  return `${Date.parse(s.deadline) <= now.getTime() ? '已截止 · ' : '截止 '}${formatDeadline(s.deadline, now)}`
}

/** 列表里的一条：课程标签、截止时间、已拉取；名称；发布的人、什么时候、几条讨论。整条都能点（标题按钮的伪元素铺满） */
export default function PlazaItemRow({ item, now, selected, pulled, courseName, onOpen }: Props): React.JSX.Element {
  return (
    <article className={cx(styles.row, selected && styles.rowOn)} aria-label={item.title} aria-current={selected || undefined}>
      <div className={styles.rowHead}>
        <CourseTag courseId={item.course} courseName={courseName ?? item.course} size="small" />
        <span className={styles.rowSchedule}>
          {item.schedule.kind === 'weekly' && <IconRepeat size={11} />}
          <span>{plazaWhen(item, now)}</span>
        </span>
        {pulled && (
          <span className={styles.pulled} title="已经在你的作业看板上了">
            <IconCheck size={11} />
            已拉取
          </span>
        )}
      </div>
      <h3 className={styles.rowTitle}>
        <button type="button" className={styles.rowOpen} onClick={onOpen}>
          {item.title}
        </button>
      </h3>
      <div className={styles.rowMeta}>
        <PlazaAvatar login={item.author} size={18} />
        <span className={styles.author}>{item.author}</span>
        <span>· {formatShortTime(item.createdAt, now)}</span>
        <span className={styles.count} title={`${item.comments} 条讨论`} aria-label={`${item.comments} 条讨论`}>
          <IconMessage size={12} />
          {item.comments}
        </span>
      </div>
    </article>
  )
}
