import { Select } from 'antd'
import { AUTO_REFRESH_CHOICES, DEFAULT_AUTO_REFRESH_MINUTES } from '@shared/autoRefresh'
import type { AutoRefreshWait } from '@shared/types'
import { formatShortTime } from '../../ui/format'
import { IconRefresh } from '../../ui/icons'
import HelpHint from '../guide/HelpHint'
import Section from './Section'
import { useBusy } from './useBusy'
import styles from './Settings.module.css'

interface Props {
  /** 间隔（分钟）；0 = 关闭 */
  minutes: number
  /** 下一次自动刷新的时间（ISO）；没排上（关闭、正在刷新、测试时没开）为 null */
  nextAt: string | null
  /** 到点了但先不刷新的原因；有它时代替下次的时间显示 */
  waiting?: AutoRefreshWait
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

/** 到点了但先不自动刷新时，告诉学生在等什么（设置页和顶栏都用） */
export function waitingLabel(waiting: AutoRefreshWait): string {
  if (waiting === 'offline') return '没联网，联网后再自动刷新'
  if (waiting === 'unsaved') return '编辑器里有没保存的修改，保存后再自动刷新'
  if (waiting === 'busy') return '正在同步或提交，完成后再自动刷新'
  return '打开窗口后再自动刷新'
}

/** 设置页「自动刷新」：多久自动同步一次所有课程，上次和下次的时间（推迟时显示在等什么） */
export default function AutoRefreshSection({ minutes, nextAt, waiting, lastAt, running, now, onChange }: Props): React.JSX.Element {
  const [busy, run] = useBusy()
  const last = lastAt ? `上次刷新 ${formatShortTime(lastAt, now)}` : '还没有刷新过'
  const next = waiting ? waitingLabel(waiting) : nextAt ? `下次大约 ${formatShortTime(nextAt, now)}` : null
  const status = running ? '正在刷新…' : next ? `${last} · ${next}` : last
  return (
    <Section icon={<IconRefresh size={18} />} title="自动刷新" desc="应用开着的时候，每隔一段时间自动同步所有课程、拉取新作业。打开窗口时总会先刷新一次。">
      <div className={styles.field}>
        {/* 「?」放在 <label> 外面：不然它的名字（「说明：…」）也算进下拉框的名字里 */}
        <span className={styles.label}>
          <label htmlFor="auto-refresh">多久刷新一次</label>
          <HelpHint id="autoRefresh" />
        </span>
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
