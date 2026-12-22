import type { NotesFolder } from '@shared/types'
import { IconAlertTriangle } from '../../ui/icons'
import Btn from '../courses/Btn'
import { tildePath } from '../courses/paths'
import styles from './Notes.module.css'

interface Props {
  folder: NotesFolder
  busy: boolean
  onRetry(): void
  onPick(): void
  onReset(): void
}

/** 笔记文件夹找不到了（移走了、改了名、移动硬盘没插）：不悄悄在原来的位置另建一个空的 */
export default function NotesMissing({ folder, busy, onRetry, onPick, onReset }: Props): React.JSX.Element {
  return (
    <div className={styles.page} role="alert">
      <div className={styles.empty}>
        <IconAlertTriangle size={32} className={styles.warnIcon} />
        <span className={styles.title}>找不到笔记文件夹</span>
        <span className={styles.text}>
          「{tildePath(folder.path)}」不在了：可能移走了、改了名，或者在没接上的移动硬盘里。放回来以后点「再找一次」，或者换一个文件夹。
        </span>
        <div className={styles.row}>
          <Btn variant="primary" disabled={busy} onClick={onRetry}>
            再找一次
          </Btn>
          <Btn disabled={busy} onClick={onPick}>
            换一个文件夹…
          </Btn>
          <Btn disabled={busy} onClick={onReset}>
            {folder.isDefault ? '重新建一个' : '用回默认的文件夹'}
          </Btn>
        </div>
      </div>
    </div>
  )
}
