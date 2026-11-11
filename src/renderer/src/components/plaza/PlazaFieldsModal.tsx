import { useRef, useState } from 'react'
import { DatePicker, Input, Modal, Segmented, TimePicker } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { localScheduleLabel, MANUAL_NOTE_MAX, MANUAL_TITLE_MAX, WEEKDAY_NAMES, WEEKDAY_ORDER, type ManualSchedule } from '@shared/manualAssignments'
import { changedFields, manualSchedule, PLAZA_FIELD_LABELS, PLAZA_REASON_MAX, rebaseFields, type PlazaFields } from '@shared/plaza'
import { cx } from '../../ui/format'
import { IconMessage, IconPencil } from '../../ui/icons'
import { useNow } from '../../ui/useNow'
import form from '../dashboard/ManualAssignmentModal.module.css'
import Reveal from './Reveal'

interface Props {
  open: boolean
  /** objection = 提出异议（要写理由，交给发布的人或管理员处理）；edit = 发布的人或管理员直接修改 */
  mode: 'objection' | 'edit'
  /** 现在作业广场上的内容（表单里先填好它） */
  current: PlazaFields
  saving: boolean
  /** 提交；成功了父组件关掉弹窗。seen：打开弹窗时的内容（表单按它填好；提出异议时交给主进程，这期间又改过时只提自己改了的那几项） */
  onOk(fields: PlazaFields, reason: string, seen: PlazaFields): void
  onCancel(): void
  /** 关闭的动画放完了（见 useClosingModal） */
  afterClose(): void
}

type Kind = ManualSchedule['kind']

/**
 * 提出异议 / 修改：名称、截止时间（每周循环或一次性）、说明，先填好现在的；下面实时写出改了哪几项。填过东西点外面、按 Esc 不关。
 * 每周的星期几和时间是北京时间（作业广场上的都是），本机不在北京时间时下面写在这台电脑上是几点；一次性的按本机时间选
 */
export default function PlazaFieldsModal({ open, mode, current, saving, onOk, onCancel, afterClose }: Props): React.JSX.Element {
  const now = useNow()
  const s = current.schedule
  const [seen] = useState<PlazaFields>(() => ({ title: current.title, note: current.note, schedule: current.schedule }))
  const [title, setTitle] = useState(current.title)
  const [note, setNote] = useState(current.note)
  const [kind, setKind] = useState<Kind>(s.kind)
  const [weekdays, setWeekdays] = useState<number[]>(s.kind === 'weekly' ? s.weekdays : [])
  const [time, setTime] = useState<Dayjs>(dayjs(`2000-01-01T${s.kind === 'weekly' ? s.time : '21:00'}`))
  const [deadline, setDeadline] = useState<Dayjs | null>(s.kind === 'once' ? dayjs(s.deadline) : dayjs().add(1, 'day').hour(21).minute(0).second(0).millisecond(0))
  const [reason, setReason] = useState('')
  const [dirty, setDirty] = useState(false)
  const touch = <T,>(set: (v: T) => void) => (v: T): void => {
    setDirty(true)
    set(v)
  }

  const schedule: ManualSchedule | null =
    kind === 'weekly'
      ? weekdays.length
        ? { kind: 'weekly', weekdays, time: time.format('HH:mm') }
        : null
      : deadline
        ? { kind: 'once', deadline: deadline.second(0).millisecond(0).toISOString() }
        : null
  const fields: PlazaFields | null = schedule && title.trim() ? { title: title.trim(), note: note.trim(), schedule } : null
  // 在这台电脑上是星期几几点（收起的动画里照样显示上一次的）
  const local = schedule?.kind === 'weekly' ? localScheduleLabel(manualSchedule(schedule), now) : null
  const shownLocal = useRef(local)
  if (local) shownLocal.current = local
  // 提出异议：和主进程一样只算自己改了的那几项（弹窗开着时这条又改过，没动的不算）
  const changed = fields ? changedFields(current, mode === 'objection' ? rebaseFields(current, seen, fields) : fields) : []
  const ready = !!fields && changed.length > 0 && (mode === 'edit' || !!reason.trim())
  const toggleDay = (d: number): void => {
    setDirty(true)
    setWeekdays((ds) => (ds.includes(d) ? ds.filter((x) => x !== d) : [...ds, d].sort((a, b) => a - b)))
  }
  const name = mode === 'objection' ? '提出异议' : '修改作业'

  return (
    <Modal
      open={open}
      width={500}
      title={
        <span className={form.title}>
          <span className={form.icon} aria-hidden="true">
            {mode === 'objection' ? <IconMessage size={18} /> : <IconPencil size={18} />}
          </span>
          {name}
        </span>
      }
      okText={mode === 'objection' ? '提出异议' : '保存修改'}
      cancelText="取消"
      okButtonProps={{ disabled: !ready }}
      confirmLoading={saving}
      maskClosable={false}
      keyboard={!dirty}
      onCancel={onCancel}
      afterClose={afterClose}
      onOk={() => ready && fields && onOk(fields, reason.trim(), seen)}
    >
      <div className={form.form}>
        <p className={form.hint}>
          {mode === 'objection'
            ? '改成你觉得对的样子，写上理由：发布这条作业的人或管理员通过后，作业广场上的这条（和大家拉取的那份）会按它改。'
            : '直接改作业广场上的这条：拉取了它的同学下次打开作业广场或刷新时跟着改（完成记录不变）。'}
        </p>
        <label className={form.field}>
          <span className={form.label}>作业名称</span>
          <Input autoFocus value={title} maxLength={MANUAL_TITLE_MAX} onChange={(e) => touch(setTitle)(e.target.value)} />
        </label>
        <div className={form.field}>
          <span className={form.label}>截止时间</span>
          <Segmented<Kind>
            className={form.segmented}
            aria-label="截止方式"
            value={kind}
            onChange={touch(setKind)}
            options={[
              { value: 'weekly', label: '每周循环' },
              { value: 'once', label: '一次性' }
            ]}
          />
          {kind === 'weekly' ? (
            <div className={form.weekly}>
              <div role="group" aria-label="每周哪几天截止" className={form.days}>
                {WEEKDAY_ORDER.map((d) => (
                  <button key={d} type="button" aria-pressed={weekdays.includes(d)} className={cx(form.day, weekdays.includes(d) && form.dayOn)} onClick={() => toggleDay(d)}>
                    {WEEKDAY_NAMES[d].slice(1)}
                  </button>
                ))}
              </div>
              {/* 每周的是北京时间：时间后面写「北京」（换掉时钟图标，放得下一行） */}
              <TimePicker
                aria-label="每周截止的时刻（北京时间）"
                format="HH:mm"
                allowClear={false}
                value={time}
                onChange={(v) => v && touch(setTime)(v)}
                needConfirm={false}
                suffixIcon={<span className={form.zone}>北京</span>}
              />
            </div>
          ) : (
            <DatePicker aria-label="截止时间" showTime={{ format: 'HH:mm' }} format="YYYY-MM-DD HH:mm" value={deadline} onChange={touch(setDeadline)} style={{ width: '100%' }} />
          )}
          <Reveal open={kind === 'weekly' && !!local}>
            <p className={form.hint}>作业广场上每周的时间是北京时间，在这台电脑上是{shownLocal.current}。</p>
          </Reveal>
        </div>
        <label className={form.field}>
          <span className={form.label}>说明</span>
          <Input.TextArea value={note} maxLength={MANUAL_NOTE_MAX} autoSize={{ minRows: 2, maxRows: 6 }} onChange={(e) => touch(setNote)(e.target.value)} />
        </label>
        {mode === 'objection' && (
          <label className={form.field}>
            <span className={form.label}>理由</span>
            <Input.TextArea
              value={reason}
              maxLength={PLAZA_REASON_MAX}
              autoSize={{ minRows: 2, maxRows: 5 }}
              placeholder="为什么要这样改？比如：老师课上说截止改到周五了"
              onChange={(e) => touch(setReason)(e.target.value)}
            />
          </label>
        )}
        <p className={form.hint} role="status">
          {!fields
            ? kind === 'weekly' && !weekdays.length
              ? '选一天或几天。'
              : '名称不能空。'
            : changed.length
              ? `改了：${changed.map((k) => PLAZA_FIELD_LABELS[k]).join('、')}${mode === 'objection' && !reason.trim() ? '。写上理由就能提出了。' : ''}`
              : '还没有改动。'}
        </p>
      </div>
    </Modal>
  )
}
