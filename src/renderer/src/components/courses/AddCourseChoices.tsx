import { IconFolder, IconGithub } from '../../ui/icons'
import Btn from './Btn'
import { IconPlus } from './icons'
import styles from './CoursesPage.module.css'

interface Props {
  /** 正在读选的文件夹 */
  scanning: boolean
  onPasteLinks(): void
  onFromFolders(): void
}

/** 还没有课程时并排的两种添加方式：粘贴作业库链接（下载到这台电脑）/ 用电脑上已有的作业库（从文件夹添加） */
export default function AddCourseChoices({ scanning, onPasteLinks, onFromFolders }: Props): React.JSX.Element {
  return (
    <div className={styles.choices}>
      <div className={styles.choice}>
        <span className={styles.choiceIcon} aria-hidden="true">
          <IconGithub size={18} />
        </span>
        <span className={styles.choiceTitle}>粘贴作业库链接</span>
        <span className={styles.choiceText}>fork 之后下载到这台电脑</span>
        <Btn variant="primary" size="lg" className={styles.addBtn} icon={<IconPlus size={16} />} onClick={onPasteLinks}>
          添加课程
        </Btn>
      </div>
      <div className={styles.choice}>
        <span className={styles.choiceIcon} aria-hidden="true">
          <IconFolder size={18} />
        </span>
        <span className={styles.choiceTitle}>电脑上已经有作业库</span>
        <span className={styles.choiceText}>选放课程的文件夹，往下找两层，从 .git 认出作业库和课程库</span>
        <Btn variant="soft" size="lg" icon={<IconFolder size={15} />} loading={scanning} onClick={onFromFolders}>
          从文件夹添加…
        </Btn>
      </div>
    </div>
  )
}
