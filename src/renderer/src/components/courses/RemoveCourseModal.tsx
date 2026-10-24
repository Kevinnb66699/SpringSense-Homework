import { useRef, useState } from 'react'
import { Checkbox, ConfigProvider, Modal, theme } from 'antd'
import type { CourseStatus } from '@shared/types'
import { IconAlertTriangle } from '../../ui/icons'
import Btn from './Btn'
import { IconTrash } from './icons'
import { dangerModalStyles } from './modalStyles'
import { shortPath } from './paths'
import styles from './CourseModals.module.css'

interface Props {
  status: CourseStatus
  onOk(deleteLocal: boolean): Promise<void>
  onCancel(): void
}

/** 移除课程确认（挂载即打开）：危险操作统一样式，默认焦点在「取消」，Esc 取消，点遮罩不关 */
export default function RemoveCourseModal({ status, onOk, onCancel }: Props): React.JSX.Element {
  const [deleteLocal, setDeleteLocal] = useState(false)
  // 你自己的仓库（添加时选的已有文件夹）：只从应用里移除，不提供删除
  const own = !!status.course.reused
  const [saving, setSaving] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const { token } = theme.useToken()

  // 合并进来、还没推送的老师的提交不算：课程库里有，删了也不会丢
  const local: string[] = []
  if (status.myUnpushedCommits > 0) local.push(`${status.myUnpushedCommits} 次没推送到 GitHub 的提交`)
  if (status.dirtyFiles > 0) local.push(`${status.dirtyFiles} 个改了没提交的文件`)
  if (status.stashPending) local.push('被自动暂存、尚未恢复的修改')

  const confirm = async (): Promise<void> => {
    setSaving(true)
    try {
      await onOk(deleteLocal)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      centered
      width={460}
      closable={false}
      mask={{ closable: false }}
      styles={dangerModalStyles}
      afterOpenChange={(open) => open && cancelRef.current?.focus()}
      title={
        <>
          <span className={styles.dangerIcon} aria-hidden="true">
            <IconTrash size={18} />
          </span>
          <span className={styles.removeTitle}>移除「{status.course.name}」？</span>
        </>
      }
      onCancel={() => !saving && onCancel()}
      footer={
        <div className={styles.footer}>
          <Btn ref={cancelRef} size="lg" disabled={saving} onClick={onCancel}>
            取消
          </Btn>
          <Btn variant="danger" size="lg" loading={saving} onClick={() => void confirm()}>
            {deleteLocal ? '移除并移到废纸篓' : '移除课程'}
          </Btn>
        </div>
      }
    >
      <div className={styles.removeBody}>
        <p className={styles.text}>应用不再管理这门课：看板里不再显示它的作业，也不会再自动同步。你 GitHub 上的作业库不受影响，以后可以重新添加。</p>
        {local.length > 0 && (
          <div className={styles.warnBox} role="alert">
            <IconAlertTriangle size={14} />
            <span>
              这台电脑上还有 {local.join('、')}，老师都还看不到。
              {deleteLocal ? '移到废纸篓后，只能从废纸篓里找回。' : own ? '这些改动会留在你的文件夹里。' : '只从应用里移除的话，这些改动会留在本地副本里。'}
            </span>
          </div>
        )}
        {own ? (
          <p className={styles.text}>
            这门课用的是你自己的文件夹 <span className={styles.checkPath}>{shortPath(status.course.localPath)}</span>，移除后它原样保留，应用不会删除它。
          </p>
        ) : (
        <ConfigProvider
          theme={{
            token: {
              colorPrimary: token.colorError,
              colorPrimaryHover: token.colorErrorHover,
              colorPrimaryActive: token.colorErrorActive,
              colorPrimaryBorder: token.colorErrorBorder
            }
          }}
        >
          <Checkbox className={styles.trashCheck} checked={deleteLocal} disabled={saving} onChange={(e) => setDeleteLocal(e.target.checked)}>
            <span className={styles.check}>
              同时把本地副本移到废纸篓
              <span className={styles.checkPath}>{shortPath(status.course.localPath)}</span>
            </span>
          </Checkbox>
        </ConfigProvider>
        )}
      </div>
    </Modal>
  )
}
