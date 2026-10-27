import { Segmented, Switch } from 'antd'
import { courseCode, courseColorVars } from '../../ui/courseColors'
import { cx } from '../../ui/format'
import { IconPlus } from '../../ui/icons'
import styles from './DashboardFilters.module.css'

export type DashboardTab = 'ongoing' | 'history'

interface Props {
  tab: DashboardTab
  /** 各分类的数量；读取中传 null（不显示数字） */
  counts: Record<DashboardTab, number> | null
  courses: { id: string; name: string }[]
  /** 空 = 全部 */
  selected: string[]
  showHidden: boolean
  /** 当前分类、当前筛选下被隐藏的项目数 */
  hiddenCount: number
  onTabChange(tab: DashboardTab): void
  onSelectedChange(ids: string[]): void
  onShowHiddenChange(show: boolean): void
  /** 「添加作业」：手动添加一个作业（一次性或每周循环）；不传不显示 */
  onAdd?(): void
}

/** 看板顶部一行：进行中 / 历史作业（Segmented）+「添加作业」+ 课程筛选（多选）+「显示已隐藏的项目」开关 */
export default function DashboardFilters(p: Props): React.JSX.Element {
  const toggle = (id: string): void => {
    const next = p.selected.includes(id) ? p.selected.filter((x) => x !== id) : [...p.selected, id]
    // 全选了等于「全部」
    p.onSelectedChange(next.length === p.courses.length ? [] : next)
  }
  const tabLabel = (key: DashboardTab, text: string): React.ReactNode => (
    <span className={styles.segLabel}>
      {text}
      {p.counts && <span className={cx(styles.count, p.tab === key && styles.countOn)}>{p.counts[key]}</span>}
    </span>
  )
  const all = p.selected.length === 0
  return (
    <div className={styles.bar}>
      <Segmented<DashboardTab>
        aria-label="作业分类"
        className={styles.segmented}
        value={p.tab}
        onChange={p.onTabChange}
        options={[
          { value: 'ongoing', label: tabLabel('ongoing', '进行中') },
          { value: 'history', label: tabLabel('history', '历史作业') }
        ]}
      />
      <div className={styles.right}>
        {p.onAdd && (
          <button type="button" className={styles.add} onClick={p.onAdd}>
            <IconPlus size={14} />
            添加作业
          </button>
        )}
        {p.courses.length > 0 && (
          <div role="group" aria-label="按课程筛选" className={styles.chips}>
            <button type="button" aria-pressed={all} className={cx(styles.chip, styles.chipAll, all && styles.allOn)} onClick={() => p.onSelectedChange([])}>
              全部
            </button>
            {p.courses.map((c) => {
              const on = p.selected.includes(c.id)
              const color = courseColorVars(c.id)
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={on}
                  title={c.name}
                  className={styles.chip}
                  style={on ? { background: color.tint, borderColor: color.solid, color: color.text } : undefined}
                  onClick={() => toggle(c.id)}
                >
                  <span className={styles.swatch} style={{ background: color.solid }} aria-hidden="true" />
                  {courseCode(c.id)}
                </button>
              )
            })}
          </div>
        )}
        {p.courses.length > 0 && <span className={styles.divider} aria-hidden="true" />}
        <label className={styles.hiddenToggle}>
          <Switch aria-label="显示已隐藏的项目" checked={p.showHidden} onChange={p.onShowHiddenChange} />
          显示已隐藏的项目
          <span className={styles.hiddenCount}>
            {p.hiddenCount}
          </span>
        </label>
      </div>
    </div>
  )
}
