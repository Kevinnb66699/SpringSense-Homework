import { useEffect, useRef, useState } from 'react'
import { Button, Modal } from 'antd'
import CourseTag from './CourseTag'
import { cx } from './format'
import { IconCheck, IconChevronRight, IconCloudOff, IconCopy, IconKey, IconLightbulb, IconXCircle } from './icons'
import styles from './ErrorDetailDialog.module.css'

export interface ErrorDetailDialogProps {
  open: boolean
  /** 一句话标题：「推送失败：网络超时」 */
  title: string
  /** 人话说明：发生了什么、改动有没有丢、接下来怎么做 */
  message: string
  /** 小提示（可选）：「连着校园网的话，可以换成手机热点再试。」 */
  tip?: string
  /** 出错的课程（显示课程标签） */
  courseId?: string
  courseName?: string
  /** 课程标签后面的说明：「物理 I · assignment-03 · 今天 10:21」 */
  context?: string
  /** 技术详情：执行的命令（如 $ git push origin main） */
  command?: string
  /** 技术详情：git 原始输出 */
  output?: string
  /** 技术详情最后一行：时间 · Git 版本 · 系统 */
  meta?: string
  /** 图标：network 断网类、auth 账号/Token 类、其它 error */
  kind?: 'network' | 'auth' | 'error'
  /** 打开时技术详情是否展开 */
  defaultTechOpen?: boolean
  /** 主按钮（重试推送 / 重试同步 / 去设置） */
  primary?: { label: string; loading?: boolean; onClick(): void }
  onClose(): void
}

/** 错误详情弹窗：一句话说明 + 可展开的「技术详情」（git 原始输出）+ 复制 */
export default function ErrorDetailDialog(p: ErrorDetailDialogProps): React.JSX.Element {
  const [techOpen, setTechOpen] = useState(!!p.defaultTechOpen)
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  const hasTech = !!(p.command || p.output)
  const copyText = [p.title, [p.courseName, p.context].filter(Boolean).join(' · '), '', p.command, p.output, '', p.meta]
    .filter((x) => x !== undefined)
    .join('\n')
    .trim()

  const copy = (): void => {
    void navigator.clipboard?.writeText(copyText).catch(() => {})
    setCopied(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 1600)
  }

  const Icon = p.kind === 'network' ? IconCloudOff : p.kind === 'auth' ? IconKey : IconXCircle

  return (
    <Modal open={p.open} onCancel={p.onClose} footer={null} closable={false} width={560} centered destroyOnHidden>
      <div className={styles.body}>
        <span className={styles.icon} aria-hidden="true">
          <Icon size={18} />
        </span>
        <div className={styles.main}>
          <h2 className={styles.title}>{p.title}</h2>
          {(p.courseId || p.context) && (
            <div className={styles.context}>
              {p.courseId && <CourseTag courseId={p.courseId} courseName={p.courseName} size="small" />}
              {p.context && <span>{p.context}</span>}
            </div>
          )}
          <p className={styles.message}>{p.message}</p>
          {p.tip && (
            <p className={styles.tip}>
              <IconLightbulb size={14} className={styles.tipIcon} />
              <span>{p.tip}</span>
            </p>
          )}

          {hasTech && (
            <div className={styles.tech}>
              <div className={styles.techHead}>
                <button type="button" className={styles.techToggle} aria-expanded={techOpen} onClick={() => setTechOpen(!techOpen)}>
                  <IconChevronRight size={14} className={cx(styles.chevron, techOpen && styles.chevronOpen)} />
                  技术详情
                  <span className={styles.techHint}>· git 原始输出</span>
                </button>
                <button type="button" className={cx(styles.copy, copied && styles.copied)} onClick={copy}>
                  {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
                  {copied ? '已复制' : '复制'}
                </button>
              </div>
              {techOpen && (
                <div className={styles.output}>
                  {p.command && <div className={styles.command}>{p.command}</div>}
                  {p.output?.split('\n').map((line, i) => (
                    <div key={i} className={styles.line}>
                      {line}
                    </div>
                  ))}
                  {p.meta && <div className={styles.metaLine}>{p.meta}</div>}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      <div className={styles.footer}>
        <Button onClick={p.onClose}>关闭</Button>
        {p.primary && (
          <Button type="primary" loading={p.primary.loading} onClick={p.primary.onClick}>
            {p.primary.label}
          </Button>
        )}
      </div>
    </Modal>
  )
}
