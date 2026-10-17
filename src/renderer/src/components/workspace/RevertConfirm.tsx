import { Button, Modal } from 'antd'
import type { CommitInfo } from '@shared/types'
import { REVERT_CONFIRM_TEXT } from '../../hooks/useCommitHistory'
import { formatShortTime } from '../../lib/time'
import { IconUndo } from '../../ui/icons'
import styles from './RevertConfirm.module.css'

interface Props {
  /** 要撤回的提交；null = 关闭 */
  commit: CommitInfo | null
  onConfirm(commit: CommitInfo): void
  onCancel(): void
}

/** 撤回提交前的确认（危险操作样式）：默认焦点在「取消」，Esc 取消，点遮罩不关 */
export default function RevertConfirm({ commit, onConfirm, onCancel }: Props): React.JSX.Element {
  return (
    <Modal
      open={!!commit}
      width={440}
      centered
      closable={false}
      footer={null}
      mask={{ closable: false }}
      onCancel={onCancel}
      destroyOnHidden
      classNames={{ container: styles.container }}
      aria-labelledby="ss-revert-title"
    >
      {commit && (
        <>
          <div className={styles.head}>
            <span className={styles.icon} aria-hidden="true">
              <IconUndo size={18} strokeWidth={2.2} />
            </span>
            <div className={styles.main}>
              <h2 id="ss-revert-title" className={styles.title}>
                撤回这次提交？
              </h2>
              <div className={styles.commit}>
                <div className={styles.subject}>{commit.subject}</div>
                <div className={styles.meta}>
                  {formatShortTime(commit.date)} · {commit.files.length} 个文件 · <span className={styles.mono}>{commit.shortSha}</span>
                </div>
              </div>
              <p className={styles.text}>{REVERT_CONFIRM_TEXT}</p>
            </div>
          </div>
          <div className={styles.actions}>
            <Button autoFocus onClick={onCancel}>
              取消
            </Button>
            <Button type="primary" danger onClick={() => onConfirm(commit)}>
              撤回此次提交
            </Button>
          </div>
        </>
      )}
    </Modal>
  )
}
