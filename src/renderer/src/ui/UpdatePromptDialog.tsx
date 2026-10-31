import { Modal } from 'antd'
import Btn from '../components/courses/Btn'
import { IconExternal, IconRefresh, IconSparkles } from './icons'
import styles from './UpdatePromptDialog.module.css'

export interface UpdatePromptDialogProps {
  open: boolean
  /** ready：新版本已下载好，重启即可使用；installer：这个版本需要下载新的安装包 */
  kind: 'ready' | 'installer'
  version: string
  /** 这次更新的说明（发版时写的） */
  notes: string | null
  /** 重启以更新 / 下载新安装包 */
  onPrimary(): void
  onLater(): void
}

/** 新版本下载好了的弹窗：版本号、这次更新的内容、「稍后」「重启以更新」（需要新安装包时是「下载新安装包」） */
export default function UpdatePromptDialog(p: UpdatePromptDialogProps): React.JSX.Element {
  const ready = p.kind === 'ready'
  const title = ready ? `新版本 ${p.version} 已下载好` : `新版本 ${p.version} 需要重新安装`
  return (
    <Modal open={p.open} onCancel={p.onLater} footer={null} width={520} centered destroyOnHidden title={null} aria-label={title}>
      <div className={styles.body}>
        <span className={styles.icon} aria-hidden="true">
          <IconSparkles size={18} />
        </span>
        <div className={styles.main}>
          <h2 className={styles.title}>{title}</h2>
          {p.notes && (
            <div className={styles.notes}>
              <span className={styles.label}>这次更新</span>
              <p className={styles.notesText}>{p.notes}</p>
            </div>
          )}
          <p className={styles.hint}>
            {ready
              ? '重启后生效。编辑器里有没保存的修改时，会先问你要不要保存。'
              : '这个版本改动了应用的底层组件，没法在线更新。请下载新的安装包，覆盖安装即可，课程和设置都会保留。'}
          </p>
          <div className={styles.actions}>
            <Btn onClick={p.onLater}>稍后</Btn>
            {ready ? (
              <Btn variant="primary" icon={<IconRefresh size={14} />} onClick={p.onPrimary}>
                重启以更新
              </Btn>
            ) : (
              <Btn variant="primary" onClick={p.onPrimary}>
                下载新安装包
                <IconExternal size={12} />
              </Btn>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}
