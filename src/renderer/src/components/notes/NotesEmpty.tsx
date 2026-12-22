import type { NotesFolder } from '@shared/types'
import Btn from '../courses/Btn'
import { tildePath } from '../courses/paths'
import { IconFilePlus } from '../workspace/icons'
import { IconNotebook } from '../../ui/icons'
import styles from './Notes.module.css'

/** 编辑区里一个标签都没有时：新建笔记；first = 还一篇都没有，说明笔记存在哪 */
export default function NotesEmpty({ folder, first, onNew }: { folder: NotesFolder; first: boolean; onNew(): void }): React.JSX.Element {
  return (
    <div className={styles.empty}>
      <IconNotebook size={36} className={styles.emptyIcon} />
      <span className={styles.title}>{first ? '写第一篇笔记' : '从左边选一篇笔记，或者新建一篇'}</span>
      <Btn variant="primary" icon={<IconFilePlus size={15} />} onClick={onNew}>
        新建笔记
      </Btn>
      <span className={styles.text}>
        笔记是普通的 Markdown 文件，只存在这台电脑的「{tildePath(folder.path)}」里，不会上传，和作业无关。
      </span>
    </div>
  )
}
