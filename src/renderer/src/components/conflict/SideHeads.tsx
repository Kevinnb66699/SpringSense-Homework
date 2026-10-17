import { cx } from '../../ui/format'
import { IconBook, IconCheck, IconGithub, IconPencil } from '../../ui/icons'
import styles from './conflict.module.css'

export interface PickButton {
  label: string
  /** 已选这一边：实心按钮、前面打勾 */
  on?: boolean
  onClick(): void
}

interface SideProps {
  title: string
  caption: string
  button: PickButton | null
  /** 另一边已被选中时变淡 */
  dim?: boolean
  disabled?: boolean
}

interface Props {
  mine: SideProps
  incoming: SideProps
  /** 我的头像：GitHub 用户名首字母；恢复暂存时是虚线圈 + 笔 */
  mineAvatar: { kind: 'letter'; letter: string } | { kind: 'draft' }
  /** 对方的头像：课程库（书）/ 远端作业库（GitHub） */
  incomingIcon: 'book' | 'github'
}

function Pick({ b, incoming, disabled }: { b: PickButton; incoming?: boolean; disabled?: boolean }): React.JSX.Element {
  return (
    <button
      type="button"
      className={cx(styles.pick, incoming && styles.pickIncoming, b.on && styles.pickOn)}
      aria-pressed={b.on ? 'true' : 'false'}
      disabled={disabled}
      onClick={b.onClick}
    >
      {b.on && <IconCheck size={13} strokeWidth={2.8} />}
      {b.label}
    </button>
  )
}

/** 两个版本的标题栏：左「我的版本」墨蓝，右「课程库的版本」青碧，各带一个选择按钮 */
export default function SideHeads({ mine, incoming, mineAvatar, incomingIcon }: Props): React.JSX.Element {
  return (
    <div className={cx(styles.pair, styles.heads)}>
      <div className={cx(styles.side, mine.dim && styles.dim)}>
        {mineAvatar.kind === 'letter' ? (
          <span className={styles.avatar} aria-hidden="true">
            {mineAvatar.letter}
          </span>
        ) : (
          <span className={cx(styles.avatar, styles.avatarDashed)} aria-hidden="true">
            <IconPencil size={11} strokeWidth={2.4} />
          </span>
        )}
        <span className={styles.sideMain}>
          <span className={styles.sideTitle}>{mine.title}</span>
          <span className={styles.sideCaption}>{mine.caption}</span>
        </span>
        {mine.button && <Pick b={mine.button} disabled={mine.disabled} />}
      </div>
      <div className={cx(styles.side, styles.sideIncoming, incoming.dim && styles.dim)}>
        <span className={cx(styles.avatar, styles.avatarIncoming)} aria-hidden="true">
          {incomingIcon === 'book' ? <IconBook size={12} strokeWidth={2.2} /> : <IconGithub size={12} strokeWidth={2.2} />}
        </span>
        <span className={styles.sideMain}>
          <span className={styles.sideTitle}>{incoming.title}</span>
          <span className={styles.sideCaption}>{incoming.caption}</span>
        </span>
        {incoming.button && <Pick b={incoming.button} incoming disabled={incoming.disabled} />}
      </div>
    </div>
  )
}
