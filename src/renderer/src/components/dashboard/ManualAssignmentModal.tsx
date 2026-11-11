import { useEffect, useRef, useState } from 'react'
import { AutoComplete, Checkbox, DatePicker, Input, Modal, Segmented, Select, TimePicker } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import {
  MANUAL_FOLDER_BAD_CHARS,
  MANUAL_FOLDER_MAX,
  MANUAL_NOTE_MAX,
  MANUAL_TITLE_MAX,
  localScheduleLabel,
  manualFolderName,
  nextDeadline,
  scheduleZone,
  zoneName,
  WEEKDAY_NAMES,
  WEEKDAY_ORDER,
  type ManualAssignment,
  type ManualAssignmentInput,
  type ManualSchedule
} from '@shared/manualAssignments'
import { PLAZA_SUBJECT_MAX, plazaPublishNote, plazaSubject } from '@shared/plaza'
import { cx, formatDeadline } from '../../ui/format'
import { IconCalendarClock, IconPlaza } from '../../ui/icons'
import { useNow } from '../../ui/useNow'
import Btn from '../courses/Btn'
import HelpHint from '../guide/HelpHint'
import Reveal from '../plaza/Reveal'
import plaza from '../plaza/Plaza.module.css'
import styles from './ManualAssignmentModal.module.css'

interface Props {
  /** 修改哪个作业；不传 = 新建 */
  initial?: ManualAssignment
  /** 可以选的课程 */
  courses: { id: string; name: string }[]
  /**
   * 新建时可以「同时发布到作业广场」：hint = 不能发布的原因（没有 Token 等，勾选框不能点），null = 能。不传不显示。
   * 不属于任何课时要填科目名：subjects = 作业广场上已有的科目名（提示），onWantSubjects = 要填了，读一次
   */
  plaza?: { hint: string | null; subjects: string[]; onWantSubjects(): void }
  /** 修改和作业广场连着的作业时，提示里的「去作业广场」（number = 那里的哪一条）；不传不显示这个按钮 */
  onOpenPlaza?(number: number): void
  /** 保存；成功返回 true（父组件卸载弹窗）。publish：勾了「同时发布到作业广场」；subject：不属于任何课时填的科目名 */
  onOk(input: ManualAssignmentInput, opts: { publish: boolean; subject?: string }): Promise<boolean>
  onCancel(): void
}

type Kind = ManualSchedule['kind']

/** 新建一次性作业时默认的截止时间：明天 21:00 */
const tomorrowEvening = (): Dayjs => dayjs().add(1, 'day').hour(21).minute(0).second(0).millisecond(0)

/** 没选课时「同时发布到作业广场」勾不了的原因 */
/** 添加 / 修改手动作业（挂载即打开）：名称、属于哪门课（和作业库里的文件夹）、每周循环（星期几 + 时间）或一次性（一个截止时间）、说明 */
export default function ManualAssignmentModal({ initial, courses, plaza: plazaOpt, onOpenPlaza, onOk, onCancel }: Props): React.JSX.Element {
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
  // 同时发布到作业广场（新建时都有；作业广场按科目分：属于某门课的就是那门课，不属于任何课的要填一个科目名）
  const [publish, setPublish] = useState(false)
  const [subject, setSubject] = useState('')
  const canOfferPublish = !initial && !!plazaOpt
  const publishBlocked = plazaOpt?.hint ?? null
  const publishing = canOfferPublish && publish && !publishBlocked
  const needSubject = publishing && !courseId
  const cleanSubject = plazaSubject(subject)
  // 要填科目名了：读一次作业广场上已有的科目名（提示用）
  const wantSubjects = useRef(plazaOpt?.onWantSubjects)
  wantSubjects.current = plazaOpt?.onWantSubjects
  useEffect(() => {
    if (needSubject) wantSubjects.current?.()
  }, [needSubject])
  // 填过东西就不能点外面、按 Esc 关掉（不然填的都丢了）
  const [dirty, setDirty] = useState(false)
  const touch = <T,>(set: (v: T) => void) => (v: T): void => {
    setDirty(true)
    set(v)
  }
  // 原来的课已经移除了：照样显示（不改的话照原样保存）
  const removedCourse = initial?.courseId && !courses.some((c) => c.id === initial.courseId) ? initial.courseId : null

  // 按北京时间算的每周作业（从作业广场拉取的、发布过的）：这里改的也是北京时间，保存后照样按北京时间算
  const zone = s?.kind === 'weekly' ? scheduleZone(s) : null
  const schedule: ManualSchedule | null =
    kind === 'weekly'
      ? weekdays.length
        ? { kind: 'weekly', weekdays, time: time.format('HH:mm'), ...(zone ? { tz: zone } : {}) }
        : null
      : deadline
        ? { kind: 'once', deadline: deadline.second(0).millisecond(0).toISOString() }
        : null
  const next = schedule ? nextDeadline(schedule, now) : null
  // 本机不在那个时区时：在这台电脑上是星期几几点（收起的动画里照样显示上一次的）
  const local = schedule ? localScheduleLabel(schedule, now) : null
  const shownLocal = useRef(local)
  if (local) shownLocal.current = local
  // 不属于任何课又要发布：要填一个合格的科目名
  const ready = !!title.trim() && !!schedule && (!needSubject || !!cleanSubject)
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
          await onOk(
            { title: title.trim(), note, courseId: courseId || null, schedule, ...(courseId ? { folder: manualFolderName(folder) } : {}) },
            { publish: publishing, ...(needSubject && cleanSubject ? { subject: cleanSubject } : {}) }
          )
        } finally {
          setSaving(false)
        }
      }}
    >
      <div className={styles.form}>
        {initial?.plaza && (
          <div className={plaza.notice} role="note">
            <span className={plaza.noticeIcon}>
              <IconPlaza size={15} />
            </span>
            <span>这个作业和作业广场连着：这里改的只在你的看板上，作业广场上的那条改了时会被替换；要改大家的那份，去作业广场修改或提出异议。</span>
            {onOpenPlaza && (
              <Btn size="sm" onClick={() => onOpenPlaza(initial.plaza!.number)}>
                去作业广场
              </Btn>
            )}
          </div>
        )}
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
                : '不会马上建：第一次点「打开」时才在这门课的作业库里建这个文件夹（里面放一个 README.md），作业写在里面，和老师的作业一样提交；不点「打开」就不建。重名的会加 -2。'}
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
              {/* 按北京时间算的：时间后面写「北京」（换掉时钟图标，放得下一行） */}
              <TimePicker
                aria-label={zone ? `每周截止的时刻（${zoneName(zone)}时间）` : '每周截止的时刻'}
                format="HH:mm"
                allowClear={false}
                value={time}
                onChange={(v) => v && touch(setTime)(v)}
                needConfirm={false}
                suffixIcon={zone ? <span className={styles.zone}>{zoneName(zone)}</span> : undefined}
              />
            </div>
          ) : (
            <DatePicker aria-label="截止时间" showTime={{ format: 'HH:mm' }} format="YYYY-MM-DD HH:mm" value={deadline} onChange={touch(setDeadline)} style={{ width: '100%' }} />
          )}
          <Reveal open={kind === 'weekly' && !!local}>
            <p className={styles.hint}>
              这个作业按{zone ? zoneName(zone) : ''}时间算（作业广场上的时间），在这台电脑上是{shownLocal.current}。
            </p>
          </Reveal>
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
        <Reveal open={canOfferPublish}>
          <div className={styles.field}>
            <Checkbox checked={publish && !publishBlocked} disabled={!!publishBlocked} onChange={(e) => touch(setPublish)(e.target.checked)}>
              同时发布到作业广场
            </Checkbox>
            <p className={plaza.publishHint}>
              {publishBlocked ??
                `发布后同学们都能看到（作业广场是公开的 GitHub 仓库），可以拉取到自己的看板、一起讨论；内容不对的可以提出异议，你来通过或拒绝。${(publishing && schedule && plazaPublishNote(schedule, now)) || ''}`}
            </p>
          </div>
        </Reveal>
        {/* 不属于任何课又要发布：填一个科目名（作业广场按科目分） */}
        <Reveal open={needSubject}>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="ss-plaza-subject">
              科目名（发布到作业广场用）
            </label>
            <AutoComplete
              id="ss-plaza-subject"
              aria-label="科目名"
              value={subject}
              placeholder="例如：语文"
              maxLength={PLAZA_SUBJECT_MAX}
              status={subject.trim() && !cleanSubject ? 'error' : undefined}
              onChange={touch(setSubject)}
              options={(plazaOpt?.subjects ?? []).filter((s) => !subject.trim() || s.toLowerCase().includes(subject.trim().toLowerCase())).map((s) => ({ value: s }))}
            />
            <p className={styles.hint}>
              没有课程库的科目（语文、体育……）填一个科目名，同学们按科目找作业；作业广场上已经有的科目会提示出来，尽量用一样的名字。有课程库的科目在上面选那门课。
            </p>
          </div>
        </Reveal>
      </div>
    </Modal>
  )
}
