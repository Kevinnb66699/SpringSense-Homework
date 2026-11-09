import Btn from '../courses/Btn'
import { courseCode, courseColorVars } from '../../ui/courseColors'
import { cx } from '../../ui/format'
import { IconExternal, IconRefresh } from '../../ui/icons'
import chips from '../dashboard/DashboardFilters.module.css'
import styles from './Plaza.module.css'

interface Props {
  /** 自己的课（课程代号 + 课程名）：按它们筛选；别的课的作业只在「全部」里 */
  courses: { key: string; name: string }[]
  /** 选中的课程代号；null = 全部 */
  selected: string | null
  /** 每门课（和「全部」）有几条 */
  counts: { all: number; byKey: Record<string, number> } | null
  refreshing: boolean
  onSelect(key: string | null): void
  onRefresh(): void
  /** 在 GitHub 上看整个作业广场；还没读到时不传 */
  onOpenRepo?(): void
}

/** 顶部一行：按科目筛选（全部 + 自己的课，一次选一个，样子同看板的课程筛选）+ 刷新、在 GitHub 上看 */
export default function PlazaToolbar({ courses, selected, counts, refreshing, onSelect, onRefresh, onOpenRepo }: Props): React.JSX.Element {
  const label = (text: string, n: number | undefined): string => (n === undefined ? text : `${text} ${n}`)
  return (
    <div className={styles.bar}>
      <div role="group" aria-label="按科目筛选" className={chips.chips}>
        <button type="button" aria-pressed={selected === null} className={cx(chips.chip, chips.chipAll, selected === null && chips.allOn)} onClick={() => onSelect(null)}>
          {label('全部', counts?.all)}
        </button>
        {courses.map((c) => {
          const on = selected === c.key
          const color = courseColorVars(c.key)
          return (
            <button
              key={c.key}
              type="button"
              aria-pressed={on}
              title={c.name}
              className={chips.chip}
              style={on ? { background: color.tint, borderColor: color.solid, color: color.text } : undefined}
              onClick={() => onSelect(c.key)}
            >
              <span className={chips.swatch} style={{ background: color.solid }} aria-hidden="true" />
              {label(courseCode(c.key), counts?.byKey[c.key.toLowerCase()] ?? (counts ? 0 : undefined))}
            </button>
          )
        })}
      </div>
      <div className={styles.barRight}>
        {onOpenRepo && (
          <Btn size="sm" variant="link" icon={<IconExternal size={13} />} onClick={onOpenRepo}>
            在 GitHub 上看
          </Btn>
        )}
        <Btn size="sm" icon={<IconRefresh size={13} />} loading={refreshing} onClick={onRefresh}>
          刷新广场
        </Btn>
      </div>
    </div>
  )
}
