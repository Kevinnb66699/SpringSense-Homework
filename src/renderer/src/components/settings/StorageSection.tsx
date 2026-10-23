import { IconFolder } from '../../ui/icons'
import Btn from '../courses/Btn'
import { IconHardDrive } from '../courses/icons'
import { tildePath } from '../courses/paths'
import Section from './Section'
import { useBusy } from './useBusy'
import styles from './Settings.module.css'

interface Props {
  reposRoot: string
  /** 用的是应用自带的位置（没改过） */
  reposRootDefault: boolean
  /** 已添加的课程数 */
  courseCount: number
  /** 不在默认存放目录里的课程数（自己选的文件夹、你已有的仓库） */
  elsewhereCount: number
  onReveal(): void
  /** 选一个新的默认存放目录；取消或失败返回 false */
  onChange(): Promise<boolean>
  onReset(): Promise<boolean>
}

export default function StorageSection({ reposRoot, reposRootDefault, courseCount, elsewhereCount, onReveal, onChange, onReset }: Props): React.JSX.Element {
  const [busy, run] = useBusy()
  return (
    <Section icon={<IconHardDrive size={18} />} title="存储位置" desc="新课程默认放在这里，每门课一个文件夹。添加课程时也可以给每门课单独选位置，或用你电脑上已有的仓库。">
      <div className={styles.pathBox}>
        <span className={styles.pathText} title={reposRoot}>
          {tildePath(reposRoot)}
        </span>
        <Btn size="sm" icon={<IconFolder size={13} />} onClick={onReveal}>
          在 Finder 中打开
        </Btn>
      </div>
      <div className={styles.row}>
        <Btn size="sm" disabled={!!busy} loading={busy === 'change'} onClick={() => void run('change', onChange)}>
          更改默认位置…
        </Btn>
        {!reposRootDefault && (
          <Btn variant="link" size="sm" disabled={!!busy} loading={busy === 'reset'} onClick={() => void run('reset', onReset)}>
            改回应用自带的位置
          </Btn>
        )}
      </div>
      <span className={styles.small} style={{ marginTop: -2 }}>
        {courseCount > 0
          ? `${courseCount} 门课程${elsewhereCount > 0 ? `，其中 ${elsewhereCount} 门放在别的位置` : ''}。改默认位置只影响之后添加的课程。`
          : '还没有课程。添加课程后，每门课会在这里多一个文件夹。'}
      </span>
    </Section>
  )
}
