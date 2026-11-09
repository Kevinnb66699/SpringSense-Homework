import Btn from '../courses/Btn'
import { IconAlertTriangle, IconCloudOff, IconMessage, IconRefresh } from '../../ui/icons'
import styles from './Plaza.module.css'

/** 读列表时的占位 */
export function PlazaListSkeleton(): React.JSX.Element {
  return (
    <div className={styles.listPane} aria-busy="true" aria-label="正在读作业广场">
      {[0, 1, 2].map((i) => (
        <div key={i} className={styles.skeleton} />
      ))}
    </div>
  )
}

interface PlaceholderProps {
  icon: React.ReactNode
  title: string
  text: React.ReactNode
  action?: { label: string; loading?: boolean; onClick(): void }
  role?: 'status' | 'alert'
}

function Placeholder({ icon, title, text, action, role }: PlaceholderProps): React.JSX.Element {
  return (
    <div className={`${styles.placeholder} ${styles.fadeIn}`} role={role}>
      <span className={styles.placeholderIcon}>{icon}</span>
      <span className={styles.placeholderTitle}>{title}</span>
      <span className={styles.placeholderText}>{text}</span>
      {action && (
        <Btn size="sm" className={styles.placeholderBtn} icon={<IconRefresh size={13} />} loading={action.loading} onClick={action.onClick}>
          {action.label}
        </Btn>
      )}
    </div>
  )
}

/** 作业广场的仓库还不存在（管理员还没建好） */
export function PlazaClosed({ repo, loading, onRetry }: { repo: string; loading: boolean; onRetry(): void }): React.JSX.Element {
  return (
    <Placeholder
      icon={<IconCloudOff size={22} strokeWidth={1.9} />}
      title="作业广场还没开放"
      text={`管理员还没建好作业广场（GitHub 仓库 ${repo}）。开放以后，这里会列出同学们分享的作业，可以拉取到自己的看板、一起讨论。`}
      action={{ label: '再看看', loading, onClick: onRetry }}
      role="status"
    />
  )
}

/** 读不到（之前也没读到过） */
export function PlazaLoadError({ message, loading, onRetry }: { message: string; loading: boolean; onRetry(): void }): React.JSX.Element {
  return <Placeholder icon={<IconAlertTriangle size={22} strokeWidth={1.9} />} title="作业广场读不出来" text={message} action={{ label: '重试', loading, onClick: onRetry }} role="alert" />
}

/** 这个科目（或全部）还没有人发布 */
export function PlazaEmpty({ course }: { course: string | null }): React.JSX.Element {
  return (
    <Placeholder
      icon={<IconMessage size={22} strokeWidth={1.9} />}
      title={course ? `${course} 还没有人发布作业` : '作业广场上还没有作业'}
      text="在作业看板上「添加作业」时选一门课、勾选「同时发布到作业广场」，就能分享给大家；已经添加的作业也可以在卡片的「…」里发布。"
    />
  )
}

/** 右边还没选 */
export function PlazaNoSelection(): React.JSX.Element {
  return (
    <Placeholder
      icon={<IconMessage size={22} strokeWidth={1.9} />}
      title="选一条作业看看"
      text="可以拉取到自己的看板（之后它改了，你那份跟着改），看不懂的地方在讨论里问，觉得截止时间、内容不对可以提出异议。"
    />
  )
}
