import { Modal } from 'antd'
import type { TeacherFeedback } from '@shared/types'
import { baseName } from '../../hooks/fileKind'
import CourseTag from '../../ui/CourseTag'
import { formatShortTime } from '../../ui/format'
import { IconCheck, IconMessage } from '../../ui/icons'
import Btn from '../courses/Btn'
import styles from './Feedback.module.css'

export interface FeedbackPromptItem {
  feedback: TeacherFeedback
  /** 作业标题；不是作业文件夹时为 null（显示文件夹名） */
  title: string | null
}

interface Props {
  items: FeedbackPromptItem[]
  /** all：看板上点「老师的评语」打开的全部评语（不是刷新后弹出的新评语） */
  all?: boolean
  onView(f: TeacherFeedback): void
  onClose(): void
  /** false：正在放关闭的动画（父组件用 useClosingModal 留着它） */
  open?: boolean
  /** 关闭的动画放完了 */
  afterClose?(): void
}

/**
 * 「老师给了新的评语」：刷新后发现的新评语，一条一条列出来（课程、作业、文件名、老师、时间），每条可以「查看」。
 * all 时是「老师的评语」：同样的列表列出全部评语。父组件在需要时才渲染它（关的时候留到关闭的动画放完，见 useClosingModal）
 */
export default function FeedbackPromptModal({ items, all = false, onView, onClose, open = true, afterClose }: Props): React.JSX.Element {
  const now = new Date()
  return (
    <Modal
      open={open}
      afterClose={afterClose}
      width={520}
      title={
        <span className={styles.promptTitle}>
          <span className={styles.promptIcon} aria-hidden="true">
            <IconMessage size={18} />
          </span>
          {all ? '老师的评语' : '老师给了新的评语'}
        </span>
      }
      onCancel={onClose}
      footer={
        <Btn variant="primary" onClick={onClose}>
          {all ? '关闭' : '知道了'}
        </Btn>
      }
    >
      <p className={styles.promptLead}>
        {all
          ? '老师直接放进你作业库里的评语，新的在前。'
          : '老师把评语直接放进了你的作业库。以后在作业看板上点「老师的评语」，或者点作业卡片上的「评语」，都能再看。'}
      </p>
      <ul className={styles.promptList}>
        {items.map(({ feedback: f, title }) => (
          <li key={`${f.courseId}\0${f.path}\0${f.blob}`} className={styles.promptItem}>
            <CourseTag courseId={f.courseId} courseName={f.courseName} size="small" />
            <div className={styles.promptText}>
              <span className={styles.promptName} title={f.dir || undefined}>
                {title ?? (f.dir || '仓库根目录')}
                <span className={styles.promptFile}>{baseName(f.path)}</span>
              </span>
              <span className={styles.promptMeta}>
                {f.author} · {formatShortTime(f.date, now)}
              </span>
            </div>
            {f.seen && (
              <span className={styles.promptSeen}>
                <IconCheck size={12} />
                已查看
              </span>
            )}
            <Btn size="sm" variant={f.seen ? 'default' : 'soft'} onClick={() => onView(f)} aria-label={`查看 ${f.courseName} ${f.path} 的评语`}>
              查看
            </Btn>
          </li>
        ))}
      </ul>
    </Modal>
  )
}
