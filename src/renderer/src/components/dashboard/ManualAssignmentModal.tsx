import { useState } from 'react'
import { DatePicker, Input, Modal, Segmented, Select, TimePicker } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import {
  MANUAL_FOLDER_BAD_CHARS,
  MANUAL_FOLDER_MAX,
  MANUAL_NOTE_MAX,
  MANUAL_TITLE_MAX,
  manualFolderName,
  nextDeadline,
  WEEKDAY_NAMES,
  WEEKDAY_ORDER,
  type ManualAssignment,
  type ManualAssignmentInput,
  type ManualSchedule
} from '@shared/manualAssignments'
import { cx, formatDeadline } from '../../ui/format'
import { IconCalendarClock } from '../../ui/icons'
import { useNow } from '../../ui/useNow'
import HelpHint from '../guide/HelpHint'
import styles from './ManualAssignmentModal.module.css'

interface Props {
  /** 修改哪个作业；不传 = 新建 */
  initial?: ManualAssignment
  /** 可以选的课程 */
  courses: { id: string; name: string }[]
  /** 保存；成功返回 true（父组件卸载弹窗） */
  onOk(input: ManualAssignmentInput): Promise<boolean>
  onCancel(): void
}

type Kind = ManualSchedule['kind']

/** 新建一次性作业时默认的截止时间：明天 21:00 */
const tomorrowEvening = (): Dayjs => dayjs().add(1, 'day').hour(21).minute(0).second(0).millisecond(0)

/** 添加 / 修改手动作业（挂载即打开）：名称、属于哪门课（和作业库里的文件夹）、每周循环（星期几 + 时间）或一次性（一个截止时间）、说明 */
export default function ManualAssignmentModal({ initial, courses, onOk, onCancel }: Props): React.JSX.Element {
  const now = useNow()
  const s = initial?.schedule
  const [title, setTitle] = useState(initial?.title ?? '')
  const [courseId, setCourseId] = useState<string>(initial?.courseId ?? '')
  // 作业库里的文件夹：还没建、自己改过名字才有（null = 跟着作业名称走；建好了的换了课也跟着作业名称走，不带原来那门课里加的 -2）；建好了的不能改名
  const saved = initial?.folder
  const [folderDraft, setFolderDraft] = useState<string | null>(saved && !saved.created && saved.dir !== manualFolderName(initial?.title ?? '') ? saved.dir : null)
  const created = saved?.created && saved.courseId === courseId ? saved : null
  // 换了课（包括不属于任何课了）：原来建好的文件夹不算这个作业的了
  const leftBehind = saved?.created && saved.courseId !== courseId ? saved : null
  const folder = created ? created.dir : (folderDraft ?? manualFolderName(title))
  const [note, setNote] = useState(initial?.note ?? '')
  const [kind, setKind] = useState<Kind>(s?.kind ?? 'weekly')
  const [weekdays, setWeekdays] = useState<number[]>(s?.kind === 'weekly' ? s.weekdays : [])
  const [time, setTime] = useState<Dayjs>(dayjs(`2000-01-01T${s?.kind === 'weekly' ? s.time : '21:00'}`))
  const [deadline, setDeadline] = useState<Dayjs | null>(s?.kind === 'once' ? dayjs(s.deadline) : tomorrowEvening())
  const [saving, setSaving] = useState(false)
  // 填过东西就不能点外面、按 Esc 关掉（不然填的都丢了）
  const [dirty, setDirty] = useState(false)
  const touch = <T,>(set: (v: T) => void) => (v: T): void => {
    setDirty(true)
    set(v)
  }
  // 原来的课已经移除了：照样显示（不改的话照原样保存）
  const removedCourse = initial?.courseId && !courses.some((c) => c.id === initial.courseId) ? initial.courseId : null

  const schedule: ManualSchedule | null =
    kind === 'weekly'
      ? weekdays.length
        ? { kind: 'weekly', weekdays, time: time.format('HH:mm') }
        : null
      : deadline
        ? { kind: 'once', deadline: deadline.second(0).millisecond(0).toISOString() }
        : null
  const next = schedule ? nextDeadline(schedule, now) : null
  const ready = !!title.trim() && !!schedule
  const toggleDay = (d: number): void => {
    setDirty(true)
    setWeekdays((ds) => (ds.includes(d) ? ds.filter((x) => x !== d) : [...ds, d].sort((a, b) => a - b)))
  }

  return (
    <Modal
      open
      width={480}
      title={
        <span className={styles.title}>
          <span className={styles.icon} aria-hidden="true">
            <IconCalendarClock size={18} />
          </span>
          {initial ? '编辑作业' : '添加作业'}
        </span>
      }
      okText={initial ? '保存' : '添加'}
      cancelText="取消"
      okButtonProps={{ disabled: !ready }}
      confirmLoading={saving}
      maskClosable={false}
      keyboard={!dirty}
      onCancel={onCancel}
      onOk={async () => {
        if (!ready || !schedule) return
        setSaving(true)
        try {
          await onOk({ title: title.trim(), note, courseId: courseId || null, schedule, ...(courseId ? { folder: manualFolderName(folder) } : {}) })
        } finally {
          setSaving(false)
        }
      }}
    >
      <div className={styles.form}>
        <label className={styles.field}>
          <span className={styles.label}>作业名称</span>
          <Input autoFocus value={title} maxLength={MANUAL_TITLE_MAX} placeholder="例如：每周物理练习" onChange={(e) => touch(setTitle)(e.target.value)} />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>属于哪门课</span>
          <Select
            aria-label="属于哪门课"
            value={courseId}
            onChange={touch(setCourseId)}
            options={[
              { value: '', label: '不属于任何课' },
              ...courses.map((c) => ({ value: c.id, label: c.name })),
              ...(removedCourse ? [{ value: removedCourse, label: '已移除的课程' }] : [])
            ]}
          />
          {leftBehind && <span className={styles.hint}>原来的文件夹「{leftBehind.dir}」留在原来那门课的作业库里，不会删。</span>}
        </label>
        {courseId && (
          <div className={styles.field}>
            <label className={styles.label} htmlFor="ss-manual-folder">
              作业库里的文件夹
            </label>
            <Input
              id="ss-manual-folder"
              value={folder}
              readOnly={!!created}
              maxLength={MANUAL_FOLDER_MAX}
              placeholder={manualFolderName(title) || '我的作业'}
              onChange={(e) => touch(setFolderDraft)(e.target.value.replace(MANUAL_FOLDER_BAD_CHARS, ''))}
            />
            <p className={styles.hint}>
              {created
                ? '已经建在这门课的作业库里了，名字不能再改。'
                : '第一次点「打开」时在这门课的作业库里建这个文件夹（里面放一个 README.md），作业写在里面，和老师的作业一样提交；重名的会加 -2。'}
            </p>
          </div>
        )}
        <div className={styles.field}>
          <span className={styles.label}>
            截止时间
            <HelpHint id="weekly" />
          </span>
          <Segmented<Kind>
            className={styles.segmented}
            aria-label="截止方式"
            value={kind}
            onChange={touch(setKind)}
            options={[
              { value: 'weekly', label: '每周循环' },
              { value: 'once', label: '一次性' }
            ]}
          />
          {kind === 'weekly' ? (
            <div className={styles.weekly}>
              <div role="group" aria-label="每周哪几天截止" className={styles.days}>
                {WEEKDAY_ORDER.map((d) => (
                  <button key={d} type="button" aria-pressed={weekdays.includes(d)} className={cx(styles.day, weekdays.includes(d) && styles.dayOn)} onClick={() => toggleDay(d)}>
                    {WEEKDAY_NAMES[d].slice(1)}
                  </button>
                ))}
              </div>
              <TimePicker aria-label="每周截止的时刻" format="HH:mm" allowClear={false} value={time} onChange={(v) => v && touch(setTime)(v)} needConfirm={false} />
            </div>
          ) : (
            <DatePicker aria-label="截止时间" showTime={{ format: 'HH:mm' }} format="YYYY-MM-DD HH:mm" value={deadline} onChange={touch(setDeadline)} style={{ width: '100%' }} />
          )}
          <p className={styles.hint} role="status">
            {kind === 'weekly' && !weekdays.length
              ? '选一天或几天：每一天都是一期，这一期的截止时间一过就出现下一期。'
              : kind === 'once' && !deadline
                ? '选一个截止时间。'
                : next
                  ? `${kind === 'weekly' ? '下一期' : ''}截止：${formatDeadline(next.toISOString(), now)}${kind === 'weekly' ? '。点了「完成」这一期就收起，截止时间一过出现下一期。' : ''}`
                  : `这个截止时间已经过了，${initial ? '保存' : '添加'}后显示为已截止。`}
          </p>
        </div>
        <label className={styles.field}>
          <span className={styles.label}>说明（可选）</span>
          <Input.TextArea value={note} maxLength={MANUAL_NOTE_MAX} autoSize={{ minRows: 2, maxRows: 6 }} placeholder="要做什么、交到哪里…" onChange={(e) => touch(setNote)(e.target.value)} />
        </label>
      </div>
    </Modal>
  )
}
