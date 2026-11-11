import { useState } from 'react'
import { Input } from 'antd'
import { nextDeadline } from '@shared/manualAssignments'
import { manualSchedule, PLAZA_COMMENT_MAX, type PlazaComment, type PlazaFields, type PlazaItem, type PlazaViewer } from '@shared/plaza'
import Btn from '../courses/Btn'
import CourseTag from '../../ui/CourseTag'
import DeadlineCountdown from '../../ui/DeadlineCountdown'
import { cx, formatShortTime } from '../../ui/format'
import { IconAlertTriangle, IconCheck, IconChevronRight, IconExternal, IconKey, IconMessage, IconPencil, IconPlus, IconRefresh, IconX } from '../../ui/icons'
import { plazaLocalWhen, plazaWhen } from './PlazaItemRow'
import PlazaAvatar from './PlazaAvatar'
import PlazaThread from './PlazaThread'
import Reveal from './Reveal'
import styles from './Plaza.module.css'

export interface PlazaDetailProps {
  item: PlazaItem
  /** 讨论；还没读到为 null（正在读或读不到） */
  comments: PlazaComment[] | null
  loading: boolean
  /** 讨论读不到（之前也没读到过） */
  error: string | null
  /** 读不到、显示的是之前读到的：原因 */
  stale: string | null
  viewer: PlazaViewer
  canModerate: boolean
  pulled: boolean
  /** 自己有这门课时的课程名 */
  courseName?: string
  now: Date
  busy: { pull: boolean; comment: boolean; close: boolean; deciding(id: number): boolean; deletingComment(id: number): boolean }
  onPull(): void
  /** 发表评论；成功返回 true（清空输入框） */
  onComment(text: string): Promise<boolean>
  onObject(): void
  onEdit(): void
  onClose(): void
  /** seen：这条异议现在显示的内容（提出的人刚改过时主进程不处理） */
  onDecide(id: number, approve: boolean, seen: PlazaFields): void
  /** 讨论里的这一条能不能删、删它是不是撤回异议（见 shared/plaza.ts 的 canDeleteComment / withdrawsObjection） */
  canDeleteComment(c: PlazaComment): boolean
  withdraws(c: PlazaComment): boolean
  onDeleteComment(c: PlazaComment): void
  onRetry(): void
  onOpenGithub(): void
  onGoSettings(): void
  /** 窄的时候回到列表 */
  onBack(): void
}

/**
 * 一条作业的详情：课程、截止时间（倒计时）、名称、发布的人；说明（纯文本）；「拉取到我的看板」（已拉取的写已拉取）、
 * 「提出异议」（发布的人和管理员是「修改」「删除」）、「在 GitHub 上查看」；有待处理的异议时一行提示；讨论和发表评论（没 Token 时说怎么连接）
 */
export default function PlazaDetail(p: PlazaDetailProps): React.JSX.Element {
  const { item, viewer, now } = p
  const [draft, setDraft] = useState('')
  // 每周的按北京时间算下一期（倒计时、日期按本机时间写，本机不在北京时间时旁边写北京时间）
  const next = item.schedule.kind === 'weekly' ? nextDeadline(manualSchedule(item.schedule), now) : new Date(item.schedule.deadline)
  const local = plazaLocalWhen(item, now)
  const pending = (p.comments ?? []).filter((c) => c.objection?.status === 'pending').length
  const open = item.state === 'open'
  return (
    <article className={cx(styles.detail, styles.fadeIn)} aria-label={`${item.title}（作业广场）`}>
      <div className={styles.detailHead}>
        <Btn size="sm" variant="link" className={styles.back} icon={<IconChevronRight size={13} style={{ transform: 'rotate(180deg)' }} />} onClick={p.onBack}>
          返回列表
        </Btn>
        <CourseTag courseId={item.course} courseName={p.courseName ?? item.course} />
        <span className={styles.rowSchedule}>
          <span>{plazaWhen(item, now)}</span>
        </span>
      </div>
      <h2 className={styles.detailTitle}>{item.title}</h2>
      <div className={styles.byline}>
        <PlazaAvatar login={item.author} size={18} />
        <span>{item.author} 发布于 {formatShortTime(item.createdAt, now)}</span>
        {!open && <span>· 已经从作业广场删掉了</span>}
      </div>
      {next && <DeadlineCountdown deadline={next.toISOString()} now={now} className={styles.due} />}
      {local && <p className={styles.localWhen}>作业广场上每周的时间是北京时间，在这台电脑上是{local}。</p>}
      <p className={cx(styles.note, !item.note && styles.noteEmpty)}>{item.note || '没有说明'}</p>

      {open && (
        <div className={styles.actions}>
          {p.pulled ? (
            <Btn size="sm" icon={<IconCheck size={13} />} disabled>
              已拉取到看板
            </Btn>
          ) : (
            <Btn size="sm" variant="primary" icon={<IconPlus size={13} />} loading={p.busy.pull} onClick={p.onPull}>
              拉取到我的看板
            </Btn>
          )}
          {p.canModerate ? (
            <>
              <Btn size="sm" icon={<IconPencil size={13} />} onClick={p.onEdit}>
                修改
              </Btn>
              <Btn size="sm" variant="dangerText" icon={<IconX size={13} />} loading={p.busy.close} onClick={p.onClose}>
                删除
              </Btn>
            </>
          ) : (
            <Btn size="sm" icon={<IconMessage size={13} />} disabled={!viewer.canWrite} title={viewer.writeHint ?? '觉得哪里不对（截止时间、内容），提议改成什么'} onClick={p.onObject}>
              提出异议
            </Btn>
          )}
          <Btn size="sm" variant="link" className={styles.actionsEnd} icon={<IconExternal size={13} />} onClick={p.onOpenGithub}>
            在 GitHub 上查看
          </Btn>
        </div>
      )}

      <Reveal open={!!p.stale} innerClassName={styles.gapTop}>
        <div className={cx(styles.notice, styles.noticeWarn)} role="status">
          <span className={styles.noticeIcon}>
            <IconAlertTriangle size={15} />
          </span>
          <span>没读到最新的讨论：{p.stale}</span>
          <Btn size="sm" icon={<IconRefresh size={13} />} loading={p.loading} onClick={p.onRetry}>
            重试
          </Btn>
        </div>
      </Reveal>
      <Reveal open={pending > 0} innerClassName={styles.gapTop}>
        <div className={styles.notice} role="status">
          <span className={styles.noticeIcon}>
            <IconMessage size={15} />
          </span>
          <span>
            有 {pending} 条异议还没处理{p.canModerate ? '：看看下面的「原来 → 改为」，通过后这条作业会按它改。' : '，等发布的人或管理员处理。'}
          </span>
        </div>
      </Reveal>

      <section className={styles.section} aria-label="讨论和异议">
        <h3 className={styles.sectionTitle}>讨论{p.comments ? `（${p.comments.length}）` : ''}</h3>
        {p.comments ? (
          p.comments.length ? (
            <PlazaThread
              item={item}
              comments={p.comments}
              now={now}
              canModerate={p.canModerate}
              deciding={p.busy.deciding}
              onDecide={p.onDecide}
              canDelete={p.canDeleteComment}
              withdraws={p.withdraws}
              deleting={p.busy.deletingComment}
              onDelete={p.onDeleteComment}
            />
          ) : (
            <p className={styles.outdated}>还没有人讨论。看不懂的地方可以问，觉得截止时间、内容不对可以提出异议。</p>
          )
        ) : p.error ? (
          <div className={cx(styles.notice, styles.noticeWarn)} role="alert">
            <span>讨论读不出来：{p.error}</span>
            <Btn size="sm" icon={<IconRefresh size={13} />} loading={p.loading} onClick={p.onRetry}>
              重试
            </Btn>
          </div>
        ) : (
          <div className={styles.skeleton} aria-busy="true" aria-label="正在读讨论" />
        )}

        {open &&
          (viewer.canWrite ? (
            <form
              className={styles.composer}
              onSubmit={(e) => {
                e.preventDefault()
                void p.onComment(draft).then((ok) => ok && setDraft(''))
              }}
            >
              <Input.TextArea
                aria-label="写评论"
                value={draft}
                maxLength={PLAZA_COMMENT_MAX}
                autoSize={{ minRows: 2, maxRows: 6 }}
                placeholder="问问题、补充说明……（大家都能看到）"
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault()
                    if (draft.trim()) void p.onComment(draft).then((ok) => ok && setDraft(''))
                  }
                }}
              />
              <div className={styles.composerFoot}>
                <Btn size="sm" type="submit" icon={<IconMessage size={13} />} loading={p.busy.comment} disabled={!draft.trim()}>
                  发表评论
                </Btn>
              </div>
            </form>
          ) : (
            <div className={cx(styles.notice, styles.composerNote)} role="note">
              <span className={styles.noticeIcon}>
                <IconKey size={15} />
              </span>
              <span>{viewer.writeHint}</span>
              <Btn size="sm" onClick={p.onGoSettings}>
                去设置
              </Btn>
            </div>
          ))}
      </section>
    </article>
  )
}
