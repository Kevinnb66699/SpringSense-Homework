import { changedFields, PLAZA_FIELD_LABELS, type PlazaComment, type PlazaFields, type PlazaItem } from '@shared/plaza'
import Btn from '../courses/Btn'
import { cx, formatShortTime } from '../../ui/format'
import { IconCheck, IconX } from '../../ui/icons'
import { plazaWhen } from './PlazaItemRow'
import PlazaAvatar from './PlazaAvatar'
import Reveal from './Reveal'
import styles from './Plaza.module.css'

interface Props {
  item: PlazaItem
  comments: PlazaComment[]
  now: Date
  /** 能通过 / 拒绝异议（发布的人或管理员） */
  canModerate: boolean
  /** 这条异议正在通过 / 拒绝 */
  deciding(id: number): boolean
  /** seen：这条异议现在显示的内容（提出的人刚改过时主进程不处理） */
  onDecide(id: number, approve: boolean, seen: PlazaFields): void
}

const STATUS = { pending: '待处理', approved: '已通过', rejected: '没通过' } as const

/** 一项内容的显示：截止时间按本机时间写，空的说明写「（空）」 */
function show(k: keyof PlazaFields, f: PlazaFields, now: Date): string {
  if (k === 'schedule') return plazaWhen(f, now)
  return f[k] || '（空）'
}

/** 异议的「原来 → 改为」：逐项，原来的划掉；一样时写 same（如「已经按它改好了」） */
export function PlazaDiff({ from, to, now, same = '和现在的一样' }: { from: PlazaFields; to: PlazaFields; now: Date; same?: string }): React.JSX.Element {
  const keys = changedFields(from, to)
  return (
    <dl className={styles.diff}>
      {keys.map((k) => (
        <div key={k} style={{ display: 'contents' }}>
          <dt>{PLAZA_FIELD_LABELS[k]}</dt>
          <dd>
            <span className={styles.from} aria-label={`原来：${show(k, from, now)}`}>
              {show(k, from, now)}
            </span>
            <span className={styles.to} aria-label={`改为：${show(k, to, now)}`}>
              → {show(k, to, now)}
            </span>
          </dd>
        </div>
      ))}
      {!keys.length && (
        <>
          <dt>内容</dt>
          <dd>{same}</dd>
        </>
      )}
    </dl>
  )
}

/**
 * 讨论：从早到晚。普通评论（头像、名字、时间、文字，纯文本）；异议是一张小卡片（「原来 → 改为」、理由、待处理 / 已通过 / 没通过，
 * 发布的人或管理员在待处理的下面有「通过」「拒绝」；处理之后又被改过的显示当时处理的内容，不显示理由）；处理结果是一行小字。新出来的淡入
 */
export default function PlazaThread({ item, comments, now, canModerate, deciding, onDecide }: Props): React.JSX.Element {
  const byId = new Map(comments.map((c) => [c.id, c]))
  return (
    <ol className={styles.thread} aria-label="讨论">
      {comments.map((c) => {
        if (c.kind === 'decision' && c.decision) {
          const target = byId.get(c.decision.objection)
          return (
            <li key={c.id} className={cx(styles.decision, styles.fadeIn, c.decision.approve && styles.decisionApproved)}>
              {c.decision.approve ? <IconCheck size={12} /> : <IconX size={12} />}
              {c.author} {c.decision.approve ? '通过了' : '拒绝了'}
              {target ? ` ${target.author} 的异议` : '一条异议'} · {formatShortTime(c.createdAt, now)}
            </li>
          )
        }
        const o = c.objection
        return (
          <li key={c.id} className={cx(styles.entry, styles.fadeIn)} aria-label={o ? `${c.author} 的异议` : `${c.author} 的评论`}>
            <PlazaAvatar login={c.author} size={22} />
            <div className={styles.entryBody}>
              <div className={styles.entryMeta}>
                <span className={styles.entryAuthor}>{c.author}</span>
                {c.author.toLowerCase() === item.author.toLowerCase() && <span>（发布的人）</span>}
                {o && <span>提出异议</span>}
                <span>· {formatShortTime(c.createdAt, now)}</span>
                {o && (
                  <span className={cx(styles.status, o.status === 'approved' && styles.statusApproved, o.status === 'rejected' && styles.statusRejected)}>
                    {STATUS[o.status]}
                    {o.decidedBy && o.status !== 'pending' ? ` · ${o.decidedBy}` : ''}
                  </span>
                )}
              </div>
              {o ? (
                <div className={cx(styles.objection, o.status === 'approved' && styles.objectionApproved, o.status === 'rejected' && styles.objectionRejected)}>
                  <PlazaDiff from={item} to={o.fields} now={now} same={o.status === 'approved' ? '已经按它改好了' : '和现在的内容一样'} />
                  {o.edited ? (
                    <p className={styles.outdated}>处理之后提出的人在 GitHub 上又改过这条异议，上面是当时处理的内容。</p>
                  ) : (
                    <p className={styles.reason}>理由：{o.reason}</p>
                  )}
                  {o.status === 'pending' && o.base && o.base !== item.updatedAt && <p className={styles.outdated}>提出之后这条作业又改过，上面按现在的内容对比。</p>}
                  <Reveal open={canModerate && o.status === 'pending'}>
                    <div className={styles.decide}>
                      <Btn size="sm" variant="success" icon={<IconCheck size={13} />} loading={deciding(c.id)} onClick={() => onDecide(c.id, true, o.fields)} aria-label={`通过 ${c.author} 的异议`}>
                        通过
                      </Btn>
                      <Btn size="sm" icon={<IconX size={13} />} disabled={deciding(c.id)} onClick={() => onDecide(c.id, false, o.fields)} aria-label={`拒绝 ${c.author} 的异议`}>
                        拒绝
                      </Btn>
                    </div>
                  </Reveal>
                </div>
              ) : (
                <p className={styles.entryText}>{c.text}</p>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
