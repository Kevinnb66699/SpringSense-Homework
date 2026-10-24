import { Select } from 'antd'
import { AUTO_REFRESH_CHOICES, DEFAULT_AUTO_REFRESH_MINUTES } from '@shared/autoRefresh'
import { formatShortTime } from '../../ui/format'
import { IconRefresh } from '../../ui/icons'
import Section from './Section'
import { useBusy } from './useBusy'
import styles from './Settings.module.css'

interface Props {
  /** 间隔（分钟）；0 = 关闭 */
  minutes: number
  /** 下一次自动刷新的时间（ISO）；没排上（关闭、正在刷新、测试时没开）为 null */
  nextAt: string | null
  /** 上次刷新完成的时间（ISO）；从没刷新过为 null */
  lastAt: string | null
  running: boolean
  now: Date
  onChange(minutes: number): Promise<boolean>
}

/** 关闭 / 每 15 分钟 / 每 1 小时 */
export function intervalLabel(minutes: number): string {
  if (minutes === 0) return '关闭'
  return minutes % 60 === 0 ? `每 ${minutes / 60} 小时` : `每 ${minutes} 分钟`
}

/** 设置页「自动刷新」：多久自动同步一次所有课程，上次和下次的时间 */
export default function AutoRefreshSection({ minutes, nextAt, lastAt, running, now, onChange }: Props): React.JSX.Element {
  const [busy, run] = useBusy()
  const last = lastAt ? `上次刷新 ${formatShortTime(lastAt, now)}` : '还没有刷新过'
  const status = running ? '正在刷新…' : nextAt ? `${last} · 下次大约 ${formatShortTime(nextAt, now)}` : last
  return (
    <Section icon={<IconRefresh size={18} />} title="自动刷新" desc="应用开着的时候，每隔一段时间自动同步所有课程、拉取新作业。打开窗口时总会先刷新一次。">
      <div className={styles.field}>
        <label htmlFor="auto-refresh" className={styles.label}>
          多久刷新一次
        </label>
        <div className={styles.row}>
          <Select
            id="auto-refresh"
            value={minutes}
            disabled={!!busy}
            style={{ width: 180 }}
            onChange={(m: number) => void run('change', () => onChange(m))}
            options={AUTO_REFRESH_CHOICES.map((m) => ({ value: m, label: m === DEFAULT_AUTO_REFRESH_MINUTES ? `${intervalLabel(m)}（推荐）` : intervalLabel(m) }))}
          />
          <span className={styles.small} role="status">
            {status}
          </span>
        </div>
      </div>
      <span className={styles.small}>
        {minutes === 0
          ? '已关闭：只在打开窗口和点顶栏「刷新」时刷新。'
          : '电脑睡眠、没联网、编辑器里有没保存的修改，或者正在同步、提交时，会晚一点再刷新；有问题的课会显示在顶栏。'}
      </span>
    </Section>
  )
}
