import { InputNumber, Segmented, TimePicker } from 'antd'
import { onBeijingTime, RULE_DAYS_MAX, RULE_DAYS_MIN } from '@shared/courseDeadline'
import { WEEKDAY_NAMES, WEEKDAY_ORDER } from '@shared/manualAssignments'
import type { AssignmentInfo } from '@shared/types'
import type { DefaultDeadlineDraft, DefaultDeadlineKind } from '../../hooks/useDefaultDeadlineDraft'
import { cx, withBeijing } from '../../ui/format'
import { useNow } from '../../ui/useNow'
import Reveal from '../plaza/Reveal'
import manual from '../dashboard/ManualAssignmentModal.module.css'
import styles from './CourseModals.module.css'

interface Props {
  draft: DefaultDeadlineDraft
  /** 这门课最新发布的作业（预览用）；还没有为 null */
  newest: AssignmentInfo | null
  /** 没有课程库（课程库链接空着）：用不了默认截止时间，不能改 */
  noCourseRepo: boolean
}

/** 最新的作业不按默认的：说一下为什么（README 里写了、手动设置过）；按默认的为 null */
function ownDeadline(a: AssignmentInfo): string | null {
  if (a.deadlineSource === 'ai' || a.deadlineSource === 'regex') return '它的 README 里写了截止时间，按 README 的'
  if (a.deadlineSource === 'manual') return a.deadline ? '你给它手动设置过截止时间，按你设的' : '你设了它没有截止时间'
  return null
}

/** 编辑课程里的「默认截止时间」（状态在 useDefaultDeadlineDraft）：不设 / 发布后几天 / 发布后的下一个星期几 + 钟点，下面预览最新的作业按它是什么时候 */
export default function DefaultDeadlineField({ draft: d, newest, noCourseRepo }: Props): React.JSX.Element {
  const now = useNow()
  // 这台电脑不在北京时间：钟点后面写「北京」
  const zone = !onBeijingTime(now)
  const timePicker = (label: string): React.JSX.Element => (
    <TimePicker
      aria-label={zone ? `${label}（北京时间）` : label}
      format="HH:mm"
      allowClear={false}
      needConfirm={false}
      value={d.time}
      onChange={(v) => v && d.setTime(v)}
      suffixIcon={zone ? <span className={manual.zone}>北京</span> : undefined}
    />
  )
  const own = newest && ownDeadline(newest)
  const preview = noCourseRepo
    ? '这门课没有课程库，用不了默认截止时间：它按老师在课程库里发布作业的时间算。填上课程库链接就能设。'
    : d.kind === 'off'
      ? 'README 里没写截止时间的作业显示「未注明截止时间」。'
      : !d.rule
        ? d.kind === 'weekday'
          ? '选一个星期几。'
          : `填 ${RULE_DAYS_MIN} 到 ${RULE_DAYS_MAX} 天。`
        : !newest || !d.preview
          ? '这门课还没有作业。以后 README 里没写截止时间的作业按它算。'
          : `例：最新的「${newest.title || newest.dir}」${withBeijing(newest.publishedAt!, now)} 发布 → ${withBeijing(d.preview, now)} 截止` + (own ? `；不过${own}。` : '。')

  return (
    <div className={styles.field}>
      <span className={styles.label}>默认截止时间</span>
      {/* 展开、收起的行在没有 gap 的一列里（间距在行里面，和行一起收起，不会最后跳一下） */}
      <div className={styles.ruleBox}>
        <Segmented<DefaultDeadlineKind>
          className={manual.segmented}
          aria-label="默认截止时间"
          value={d.kind}
          disabled={noCourseRepo}
          onChange={d.setKind}
          options={[
            { value: 'off', label: '不设' },
            { value: 'days', label: '发布后几天' },
            { value: 'weekday', label: '发布后的下一个星期几' }
          ]}
        />
        <Reveal open={!noCourseRepo && d.kind === 'days'}>
          <div className={styles.ruleRow}>
            <span>发布后</span>
            {/* 不设 min / max：超出的不会被悄悄改成 1 或 60（也不会不报错），由 cleanRule 判断、提示「填 1 到 60 天」 */}
            <InputNumber
              aria-label="发布后几天"
              className={styles.days}
              precision={0}
              value={d.days}
              onChange={(v) => d.setDays(typeof v === 'number' ? v : null)}
            />
            <span>天</span>
            {timePicker('截止的钟点')}
          </div>
        </Reveal>
        <Reveal open={!noCourseRepo && d.kind === 'weekday'}>
          <div className={styles.ruleRow}>
            <span>发布后的下一个</span>
            <div role="group" aria-label="星期几" className={manual.days}>
              {WEEKDAY_ORDER.map((day) => (
                <button key={day} type="button" aria-pressed={d.weekday === day} className={cx(manual.day, d.weekday === day && manual.dayOn)} onClick={() => d.setWeekday(day)}>
                  {WEEKDAY_NAMES[day].slice(1)}
                </button>
              ))}
            </div>
            {timePicker('截止的钟点')}
          </div>
        </Reveal>
        <span className={cx(styles.hint, styles.ruleHint, !noCourseRepo && d.kind !== 'off' && !d.rule && styles.error)} role="status">
          {preview}
        </span>
        <span className={cx(styles.hint, styles.ruleHint)}>
          只用在 README 里没写截止时间的作业上（包括以前的），时间按北京时间；README 里写了的、你在卡片上手动设置过的不变。
        </span>
      </div>
    </div>
  )
}
