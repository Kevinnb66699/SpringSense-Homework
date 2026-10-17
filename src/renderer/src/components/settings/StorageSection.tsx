import { IconFolder } from '../../ui/icons'
import Btn from '../courses/Btn'
import { IconHardDrive } from '../courses/icons'
import { tildePath } from '../courses/paths'
import Section from './Section'
import styles from './Settings.module.css'

interface Props {
  reposRoot: string
  /** 已添加的课程数 */
  courseCount: number
  onReveal(): void
}

export default function StorageSection({ reposRoot, courseCount, onReveal }: Props): React.JSX.Element {
  return (
    <Section icon={<IconHardDrive size={18} />} title="存储位置" desc="课程文件保存在这里，每门课一个文件夹。">
      <div className={styles.pathBox}>
        <span className={styles.pathText} title={reposRoot}>
          {tildePath(reposRoot)}
        </span>
        <Btn size="sm" icon={<IconFolder size={13} />} onClick={onReveal}>
          在 Finder 中打开
        </Btn>
      </div>
      <span className={styles.small} style={{ marginTop: -2 }}>
        {courseCount > 0 ? `${courseCount} 门课程，每门课一个文件夹。` : '还没有课程。添加课程后，每门课会在这里多一个文件夹。'}
      </span>
    </Section>
  )
}
