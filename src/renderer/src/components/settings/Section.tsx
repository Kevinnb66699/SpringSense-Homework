import { useId } from 'react'
import { cx } from '../../ui/format'
import styles from './Settings.module.css'

export type BadgeTone = 'ok' | 'warn' | 'bad' | 'busy' | 'neutral'

const TONE: Record<BadgeTone, string> = {
  ok: styles.badgeOk,
  warn: styles.badgeWarn,
  bad: styles.badgeBad,
  busy: styles.badgeBusy,
  neutral: styles.badgeNeutral
}

interface Props {
  icon: React.ReactNode
  title: React.ReactNode
  desc: React.ReactNode
  badge?: { text: string; tone: BadgeTone }
  children: React.ReactNode
}

/** 设置页的一个分区：图标 + 标题 + 说明 + 右上角状态 */
export default function Section({ icon, title, desc, badge, children }: Props): React.JSX.Element {
  const id = useId()
  return (
    <section className={styles.section} aria-labelledby={id}>
      <div className={styles.head}>
        <span className={styles.headIcon} aria-hidden="true">
          {icon}
        </span>
        <div className={styles.headText}>
          <h2 id={id} className={styles.h2}>
            {title}
          </h2>
          <p className={styles.desc}>{desc}</p>
        </div>
        {badge && <span className={cx(styles.badge, TONE[badge.tone])}>{badge.text}</span>}
      </div>
      {children}
    </section>
  )
}
