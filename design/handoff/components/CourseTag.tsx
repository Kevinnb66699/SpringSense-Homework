import { courseCode, courseColorVars } from './courseColors'
import { cx } from './format'
import styles from './CourseTag.module.css'

export interface CourseTagProps {
  /** 程序里的课程 id（如 Kevinnb66699__2026-PHY1），标签上显示代号 PHY1 */
  courseId: string
  /** 课程显示名（如「物理 I」），作为悬停提示 */
  courseName?: string
  size?: 'small' | 'default'
  className?: string
}

/** 课程标签：实心方角，每门课一个固定颜色 */
export default function CourseTag({ courseId, courseName, size = 'default', className }: CourseTagProps): React.JSX.Element {
  const code = courseCode(courseId)
  return (
    <span
      className={cx(styles.tag, size === 'small' && styles.small, className)}
      style={{ background: courseColorVars(courseId).solid }}
      title={courseName && courseName !== code ? courseName : undefined}
    >
      {code}
    </span>
  )
}
