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
  onView(f: TeacherFeedback): void
  onClose(): void
}

/** 「老师给了新的评语」：刷新后发现的新评语，一条一条列出来（课程、作业、文件名、老师、时间），每条可以「查看」。父组件在需要时才渲染它 */
export default function FeedbackPromptModal({ items, onView, onClose }: Props): React.JSX.Element {
  const now = new Date()
  return (
    <Modal
      open
      width={520}
      title={
        <span className={styles.promptTitle}>
          <span className={styles.promptIcon} aria-hidden="true">
            <IconMessage size={18} />
          </span>
          老师给了新的评语
        </span>
      }
      onCancel={onClose}
      footer={
        <Btn variant="primary" onClick={onClose}>
          知道了
        </Btn>
      }
    >
      <p className={styles.promptLead}>老师把评语直接放进了你的作业库（GitHub 上）。以后也可以点作业卡片上的「评语」再看。</p>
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
