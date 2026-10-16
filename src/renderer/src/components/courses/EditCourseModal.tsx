import { useState } from 'react'
import { Flex, Input, Modal, Typography } from 'antd'
import { parseRepoUrl } from '@shared/githubUrl'
import type { Course } from '@shared/types'

interface Props {
  course: Course
  onOk(patch: { name?: string; upstreamUrl?: string | null }): Promise<void>
  onCancel(): void
}

/** 编辑课程：显示名称、课程库链接（挂载即打开） */
export default function EditCourseModal({ course, onOk, onCancel }: Props): React.JSX.Element {
  const [name, setName] = useState(course.name)
  const [upstream, setUpstream] = useState(course.upstreamUrl ?? '')
  const [saving, setSaving] = useState(false)
  const upstreamInvalid = !!upstream.trim() && !parseRepoUrl(upstream)

  const submit = async (): Promise<void> => {
    const patch: { name?: string; upstreamUrl?: string | null } = {}
    const n = name.trim() || course.repo
    if (n !== course.name) patch.name = n
    const u = upstream.trim() || null
    if (u !== course.upstreamUrl) patch.upstreamUrl = u
    if (Object.keys(patch).length === 0) return onCancel()
    setSaving(true)
    try {
      await onOk(patch)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      title="编辑课程"
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      okButtonProps={{ disabled: upstreamInvalid }}
      onOk={() => void submit()}
      onCancel={onCancel}
    >
      <Flex vertical gap={12}>
        <div>
          <Typography.Text>显示名称</Typography.Text>
          <Input value={name} placeholder={course.repo} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Typography.Text>课程库链接（老师的仓库）</Typography.Text>
          <Input
            value={upstream}
            status={upstreamInvalid ? 'error' : undefined}
            placeholder="留空表示不关联课程库"
            onChange={(e) => setUpstream(e.target.value)}
          />
          {upstreamInvalid && <Typography.Text type="danger">无法识别的仓库链接</Typography.Text>}
          <Typography.Paragraph type="secondary" style={{ margin: '4px 0 0' }}>
            修改后会立即重新获取课程库。
          </Typography.Paragraph>
        </div>
      </Flex>
    </Modal>
  )
}
