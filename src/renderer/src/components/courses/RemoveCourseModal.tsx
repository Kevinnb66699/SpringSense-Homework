import { useState } from 'react'
import { Checkbox, Flex, Modal, Typography } from 'antd'
import type { CourseStatus } from '@shared/types'

interface Props {
  status: CourseStatus
  onOk(deleteLocal: boolean): Promise<void>
  onCancel(): void
}

/** 移除课程确认（挂载即打开） */
export default function RemoveCourseModal({ status, onOk, onCancel }: Props): React.JSX.Element {
  const [deleteLocal, setDeleteLocal] = useState(false)
  const [saving, setSaving] = useState(false)
  const unsaved = status.unpushedCommits > 0 || status.dirtyFiles > 0
  return (
    <Modal
      open
      title={`移除课程「${status.course.name}」？`}
      okText="移除"
      cancelText="取消"
      okButtonProps={{ danger: true }}
      confirmLoading={saving}
      onCancel={onCancel}
      onOk={async () => {
        setSaving(true)
        try {
          await onOk(deleteLocal)
        } finally {
          setSaving(false)
        }
      }}
    >
      <Flex vertical gap={8}>
        <Typography.Text>移除后这门课的作业不再出现在看板里。GitHub 上的作业库不受影响，之后可以重新添加。</Typography.Text>
        <Checkbox checked={deleteLocal} onChange={(e) => setDeleteLocal(e.target.checked)}>
          同时把本地副本移到废纸篓
        </Checkbox>
        {deleteLocal && unsaved && (
          <Typography.Text type="danger">
            本地还有
            {[
              status.unpushedCommits > 0 ? ` ${status.unpushedCommits} 个未推送的提交` : '',
              status.dirtyFiles > 0 ? ` ${status.dirtyFiles} 个未提交的文件` : ''
            ]
              .filter(Boolean)
              .join('、')}
            ，移到废纸篓后只能从废纸篓里找回。
          </Typography.Text>
        )}
      </Flex>
    </Modal>
  )
}
