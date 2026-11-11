import { Dropdown, type MenuProps } from 'antd'
import { localScheduleLabel, scheduleLabel, scheduleZone, zoneName, type ManualCard } from '@shared/manualAssignments'
import Btn from '../components/courses/Btn'
import { FeedbackTag, type CardFeedback } from './AssignmentCard'
import CourseTag from './CourseTag'
import DeadlineCountdown from './DeadlineCountdown'
import SubmissionStatusTag from './SubmissionStatusTag'
import { cx, formatDeadline, formatShortTime, urgencyOf } from './format'
import type { AssignmentInfo } from './types'
import { useNow } from './useNow'
import { IconCheck, IconFolderOpen, IconMore, IconPencil, IconPlaza, IconRefresh, IconRepeat, IconUndo, IconX } from './icons'
import styles from './AssignmentCard.module.css'
import own from './ManualAssignmentCard.module.css'

export type ManualCardAction = 'complete' | 'uncomplete' | 'edit' | 'delete' | 'open' | 'publish' | 'plaza'

export interface ManualAssignmentCardProps {
  card: ManualCard
  /** 属于的课程的名字（悬停课程标签时显示）；不属于任何课时不用 */
  courseName?: string
  /** 当前时间；看板里所有卡片传同一个值 */
  now?: Date
  /** 正在完成 / 撤销（按钮转圈） */
  busy?: boolean
  /** 有「打开」：属于某门课、课还在、仓库已经下载到本地（在作业库里的文件夹里写、提交） */
  canOpen?: boolean
  /** 正在建文件夹、打开（「打开」转圈） */
  opening?: boolean
  /** 作业库里的文件夹的提交状态（建好了才有；只在进行中的卡片上显示） */
  folder?: Pick<AssignmentInfo, 'status' | 'changedFiles' | 'lastSubmittedAt'> | null
  /** 老师在作业库里这个文件夹放的评语；没有不传 */
  feedback?: CardFeedback | null
  /** 点「新评语」/「评语」：打开评语 */
  onOpenFeedback?(card: ManualCard): void
  /**
   * 作业广场：linked = 和那里的一条连着（「…」里有「在作业广场查看」）；canPublish = 「…」里有「发布到作业广场」；
   * followedAt = 刚按作业广场上的那条改过（卡片上一行「已按作业广场更新」）。不传都没有
   */
  plaza?: { linked: boolean; canPublish: boolean; followedAt: string | null }
  onAction(action: ManualCardAction, card: ManualCard): void
}

/**
 * 手动添加的作业的一期（样子沿用作业卡片）：左上角课程标签（不属于任何课时是「我的」）和循环规则，右上角「…」菜单（编辑 / 删除）；
 * 中间是名称和说明、截止时间；底部：没完成的有「完成」按钮，完成了的显示完成时间和「撤销」，更早没完成的写「这一期没完成」。
 * 属于某门课的还有「打开」（进作业工作区）和作业库里那个文件夹的提交状态（文件夹每一期共用：历史里的不显示）；「完成」照样自己点。
 * 能打开时整张卡都能点（和课程作业的卡片一样：标题按钮的伪元素铺满卡片），和点「打开」一样。
 */
export default function ManualAssignmentCard({
  card,
  courseName,
  now: fixedNow,
  busy = false,
  canOpen = false,
  opening = false,
  folder,
  feedback,
  onOpenFeedback,
  plaza,
  onAction
}: ManualAssignmentCardProps): React.JSX.Element {
  const now = useNow(fixedNow)
  const { item, state } = card
  const open = state === 'current' || state === 'overdue'
  const urgent = state === 'current' && urgencyOf(card.deadline, now) === 'urgent'
  const act = (a: ManualCardAction): void => onAction(a, card)
  // 同一个作业的「已截止」和「这一期」两张卡片并存：名字里带上截止时间，读屏时分得清
  const when = formatDeadline(card.deadline, now)
  // 按北京时间算的每周作业（作业广场上的）：本机不在北京时间时标签写「（北京）」，悬停说这台电脑上是几点。
  // 标签太窄时截掉（省略号）：悬停的说明里写着完整的星期几和时间
  const zone = scheduleZone(item.schedule)
  const local = localScheduleLabel(item.schedule, now)
  const scheduleTip =
    item.schedule.kind === 'weekly'
      ? `每周循环${zone ? `（按${zoneName(zone)}时间）` : ''}：${scheduleLabel(item.schedule)}，这一期截止后出现下一期${local ? `。在这台电脑上是${local}` : ''}`
      : '一次性的作业'
  const menu: MenuProps = {
    items: [
      { key: 'edit', label: '编辑', icon: <IconPencil /> },
      ...(plaza?.linked ? [{ key: 'plaza', label: '在作业广场查看', icon: <IconPlaza /> }] : []),
      ...(plaza?.canPublish ? [{ key: 'publish', label: '发布到作业广场', icon: <IconPlaza /> }] : []),
      { type: 'divider' as const },
      { key: 'delete', label: '删除这个作业', icon: <IconX />, danger: true }
    ],
    onClick: ({ key, domEvent }) => {
      domEvent.stopPropagation()
      act(key as ManualCardAction)
    }
  }
  return (
    <article className={cx(styles.card, urgent && styles.urgent, state === 'missed' && own.missedCard)} aria-label={`${item.title}（手动添加的作业 · ${when} 截止）`}>
      <div className={styles.head}>
        {item.courseId ? <CourseTag courseId={item.courseId} courseName={courseName} className={own.tag} /> : <span className={own.mine}>我的</span>}
        <span className={own.schedule} title={scheduleTip}>
          {item.schedule.kind === 'weekly' && <IconRepeat size={12} className={own.scheduleIcon} />}
          <span className={own.scheduleText}>{scheduleLabel(item.schedule, now)}</span>
        </span>
        <span className={own.spacer} />
        <Dropdown menu={menu} trigger={['click']} placement="bottomRight">
          <button type="button" className={styles.more} aria-label="更多操作" onClick={(e) => e.stopPropagation()}>
            <IconMore />
          </button>
        </Dropdown>
      </div>

      <div className={styles.body}>
        {/* 名字就是标题本身（不加 aria-label）：读屏时和课程作业的卡片一样 */}
        <h3 className={styles.title}>
          {canOpen ? (
            <button type="button" className={styles.open} onClick={() => act('open')}>
              {item.title}
            </button>
          ) : (
            item.title
          )}
        </h3>
        {item.note && <p className={cx(styles.summary, styles.clamp, own.note)}>{item.note}</p>}
        {plaza?.followedAt && (
          <span className={own.followed} title={`作业广场上的这条改过（异议通过了，或者发布的人改了），${formatShortTime(plaza.followedAt, now)} 这里已经跟着改了，完成记录不变`}>
            <IconRefresh size={12} />
            已按作业广场更新
          </span>
        )}
      </div>

      <div className={styles.grow} />

      <DeadlineCountdown deadline={card.deadline} now={now} className={own.due} />

      <div className={cx(styles.foot, own.foot)}>
        {open ? (
          <Btn variant="primary" size="sm" icon={<IconCheck size={13} />} loading={busy} onClick={() => act('complete')} aria-label={`完成「${item.title}」${when} 截止的这一期`}>
            完成
          </Btn>
        ) : state === 'done' ? (
          <>
            <span className={own.done}>
              <IconCheck size={13} />
              已完成{card.doneAt ? ` · ${formatShortTime(card.doneAt, now)}` : ''}
            </span>
            {!card.legacy && (
              <Btn variant="link" size="sm" icon={<IconUndo size={13} />} loading={busy} onClick={() => act('uncomplete')} aria-label={`撤销完成「${item.title}」${when} 截止的这一期`}>
                撤销
              </Btn>
            )}
          </>
        ) : (
          <span className={own.missed}>这一期没完成</span>
        )}
        {canOpen && (
          <Btn size="sm" icon={<IconFolderOpen size={13} />} loading={opening} onClick={() => act('open')} aria-label={`打开「${item.title}」在作业库里的文件夹`}>
            打开
          </Btn>
        )}
        {feedback && onOpenFeedback && <FeedbackTag feedback={feedback} label={item.title} onClick={() => onOpenFeedback(card)} />}
        {folder && open && (
          <SubmissionStatusTag status={folder.status} changedFiles={folder.changedFiles} lastSubmittedAt={folder.lastSubmittedAt} now={now} className={own.status} />
        )}
      </div>
    </article>
  )
}
