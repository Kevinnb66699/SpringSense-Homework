import { useId, useState } from 'react'
import { Checkbox, Switch } from 'antd'
import { leadLabel, REMINDER_LEAD_OPTIONS } from '@shared/reminders'
import type { MenuBarSettings, ReminderSettings } from '@shared/types'
import { cx } from '../../ui/format'
import { IconAlarm, IconCheckCircle, IconXCircle } from '../../ui/icons'
import Btn from '../courses/Btn'
import Section from './Section'
import { useBusy } from './useBusy'
import styles from './Settings.module.css'

type CheckResult = { ok: boolean; message: string }

interface Props {
  reminders: ReminderSettings
  /** 只传改了的项；失败返回 false */
  onChange(patch: Partial<ReminderSettings>): Promise<boolean>
  /** 菜单栏图标和 Dock 角标（只有 macOS 有，别的系统不传，不显示这两个开关） */
  menuBar?: MenuBarSettings
  /** 只传改了的项；失败返回 false */
  onMenuBarChange?(patch: Partial<MenuBarSettings>): Promise<boolean>
  /** 发测试提醒；抛错时返回 null */
  onTest(): Promise<CheckResult | null>
}

export default function ReminderSection({ reminders, onChange, menuBar, onMenuBarChange, onTest }: Props): React.JSX.Element {
  const [busy, run] = useBusy()
  const [test, setTest] = useState<CheckResult | null>(null)
  const leadsId = useId()
  const { enabled, leadMinutes } = reminders
  // 以后的版本可能多出别的提前量：也列出来，免得在这里改一下就被悄悄去掉
  const options = [...new Set([...REMINDER_LEAD_OPTIONS, ...leadMinutes])].sort((a, b) => b - a)
  return (
    <Section
      icon={<IconAlarm size={18} />}
      title="截止提醒"
      desc="作业快截止还没提交时，用系统通知提醒你，点通知直接打开这个作业。已提交、隐藏或归档的作业不提醒。备忘录里给备忘设的提醒不受这个开关影响。"
      badge={!enabled ? { text: '已关闭', tone: 'neutral' } : leadMinutes.length > 0 ? { text: '已开启', tone: 'ok' } : { text: '没选提前量', tone: 'warn' }}
    >
      <div className={styles.row}>
        <Switch aria-label="截止提醒" className={styles.switch} checked={enabled} disabled={!!busy} onChange={(v) => void run('enabled', () => onChange({ enabled: v }))} />
        <span>{enabled ? '已开启' : '已关闭'}</span>
      </div>
      <div className={styles.field}>
        <span className={styles.label} id={leadsId}>
          提前多久提醒
        </span>
        <Checkbox.Group
          aria-labelledby={leadsId}
          value={leadMinutes}
          disabled={!enabled || !!busy}
          options={options.map((m) => ({ value: m, label: leadLabel(m) }))}
          onChange={(v) => void run('leads', () => onChange({ leadMinutes: v as number[] }))}
        />
        {enabled && leadMinutes.length === 0 && <span className={styles.small}>一个都没选，不会提醒。</span>}
      </div>
      {menuBar && onMenuBarChange && (
        <div className={styles.field}>
          <span className={styles.label}>菜单栏和 Dock</span>
          <div className={styles.row}>
            <Switch aria-label="菜单栏图标" className={styles.switch} checked={menuBar.tray} disabled={!!busy} onChange={(v) => void run('tray', () => onMenuBarChange({ tray: v }))} />
            <span>菜单栏图标：旁边显示 24 小时内截止的作业数，点开列出最近要交的作业</span>
          </div>
          <div className={styles.row}>
            <Switch aria-label="Dock 角标" className={styles.switch} checked={menuBar.dockBadge} disabled={!!busy} onChange={(v) => void run('badge', () => onMenuBarChange({ dockBadge: v }))} />
            <span>Dock 角标：Dock 图标上显示同一个数</span>
          </div>
          <span className={styles.small}>和提醒一样只算还没交的作业（加上手动添加的作业这一期没完成的），不受上面开关的影响。关了窗口图标还在，退出应用才会去掉。</span>
        </div>
      )}
      <span className={styles.small}>
        应用没开着时错过的提醒，下次打开应用时补一条（还没到截止时间的话）。收不到通知{menuBar ? '、Dock 上没有角标' : ''}时，请在「系统设置 → 通知」里允许 SpringSense Homework。
      </span>
      <div className={styles.row}>
        <Btn
          size="sm"
          icon={<IconAlarm size={13} />}
          disabled={!!busy}
          loading={busy === 'test'}
          onClick={() => {
            setTest(null)
            void run('test', onTest).then(setTest)
          }}
        >
          发送测试提醒
        </Btn>
      </div>
      {test && (
        <p className={cx(styles.status, styles.statusSmall, test.ok ? styles.statusOk : styles.statusBad)} role={test.ok ? 'status' : 'alert'} style={{ margin: 0 }}>
          {test.ok ? <IconCheckCircle size={15} /> : <IconXCircle size={15} />}
          {test.message}
        </p>
      )}
    </Section>
  )
}
