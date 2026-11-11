import { changedFields, PLAZA_FIELD_LABELS, type PlazaComment, type PlazaFields, type PlazaItem } from '@shared/plaza'
import { useLeavingRows } from '../../hooks/useLeavingRows'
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
  /** 这一条现在的账号能不能删（自己发的、自己还没处理的异议；管理员都能），见 shared/plaza.ts 的 canDeleteComment */
  canDelete(c: PlazaComment): boolean
  /** 自己提的、还没处理的异议：按钮叫「撤回」 */
  withdraws(c: PlazaComment): boolean
  /** 这一条正在删 */
  deleting(id: number): boolean
  onDelete(c: PlazaComment): void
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

const commentId = (c: PlazaComment): number => c.id

/**
 * 讨论：从早到晚。普通评论（头像、名字、时间、文字，纯文本）；异议是一张小卡片（「原来 → 改为」、理由、待处理 / 已通过 / 没通过，
 * 发布的人或管理员在待处理的下面有「通过」「拒绝」；处理之后又被改过的显示当时处理的内容，不显示理由）；处理结果是一行小字。新出来的淡入。
 * 能删的（自己发的、管理员）旁边有「删除」（自己还没处理的异议是「撤回」）；删掉的收起、淡出后再拿掉。
 * 一条都没有时写「还没有人讨论」：删掉最后一条时等它收起再展开这句（一直挂着这个组件，不会一下子换掉）
 */
export default function PlazaThread({ item, comments, now, canModerate, deciding, onDecide, canDelete, withdraws, deleting, onDelete }: Props): React.JSX.Element {
  const byId = new Map(comments.map((c) => [c.id, c]))
  const { rows, leave } = useLeavingRows(comments, commentId)
  // 「删除」/「撤回」：正在收起的那一条上照样显示（点不了），跟着整条一起淡出
  const del = (c: PlazaComment, leaving: boolean, label: string): React.ReactNode =>
    canDelete(c) && (
      <Btn
        variant="link"
        size="sm"
        className={styles.entryDelete}
        loading={deleting(c.id)}
        disabled={leaving}
        onClick={() => onDelete(c)}
        aria-label={`${withdraws(c) ? '撤回' : '删除'}${label}`}
      >
        {withdraws(c) ? '撤回' : '删除'}
      </Btn>
    )
  return (
    <>
      <ol className={styles.thread} aria-label="讨论">
        {rows.map(({ item: c, leaving }) => {
          if (c.kind === 'decision' && c.decision) {
            const target = byId.get(c.decision.objection)
            return (
              <li key={c.id} className={styles.threadRow}>
                <Reveal open={!leaving} onExited={() => leave(c.id)} innerClassName={styles.threadGap}>
                  <div className={cx(styles.decision, styles.fadeIn, c.decision.approve && styles.decisionApproved)}>
                    {c.decision.approve ? <IconCheck size={12} /> : <IconX size={12} />}
                    <span>
                      {c.author} {c.decision.approve ? '通过了' : '拒绝了'}
                      {target ? ` ${target.author} 的异议` : '一条已删掉的异议'} · {formatShortTime(c.createdAt, now)}
                    </span>
                    {del(c, leaving, ` ${c.author} 的处理结果`)}
                  </div>
                </Reveal>
              </li>
            )
          }
          const o = c.objection
          return (
            <li key={c.id} className={styles.threadRow} aria-label={o ? `${c.author} 的异议` : `${c.author} 的评论`}>
              <Reveal open={!leaving} onExited={() => leave(c.id)} innerClassName={styles.threadGap}>
                <div className={cx(styles.entry, styles.fadeIn)}>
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
                      {del(c, leaving, ` ${c.author} 的${o ? '异议' : '评论'}`)}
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
                </div>
              </Reveal>
            </li>
          )
        })}
      </ol>
      <Reveal open={!rows.length}>
        <p className={styles.threadEmpty}>还没有人讨论。看不懂的地方可以问，觉得截止时间、内容不对可以提出异议。</p>
      </Reveal>
    </>
  )
}
