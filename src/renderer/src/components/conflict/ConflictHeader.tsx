import CourseTag from '../../ui/CourseTag'
import { courseCode } from '../../ui/courseColors'
import { IconChevronLeft } from './icons'
import styles from './conflict.module.css'

interface Props {
  courseId: string
  courseName?: string
  /** 拉取课程库更新 / 合并远端作业库的提交 / 放回你未提交的修改 */
  subtitle?: string
  onBack(): void
}

/** 顶栏左侧：‹ 返回 | 解决冲突 [PHY1] 拉取课程库更新 */
export default function ConflictHeader({ courseId, courseName, subtitle, onBack }: Props): React.JSX.Element {
  // 课程代号太长时会被截短：悬停看完整的代号和课程名
  const code = courseCode(courseId)
  const tagTitle = courseName && courseName !== code ? `${code} · ${courseName}` : code
  return (
    <div className={styles.head}>
      <button type="button" className={styles.back} onClick={onBack}>
        <IconChevronLeft size={18} />
        返回
      </button>
      <span className={styles.headDivider} aria-hidden="true" />
      <h1 className={styles.headTitle}>解决冲突</h1>
      {courseId && <CourseTag courseId={courseId} courseName={courseName} title={tagTitle} className={styles.headTag} />}
      {/* 窗口窄、右边按钮多时可能被截短：悬停看完整的 */}
      {subtitle && (
        <span className={styles.headSub} title={subtitle}>
          {subtitle}
        </span>
      )}
    </div>
  )
}
