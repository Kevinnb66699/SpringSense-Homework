import { useState } from 'react'
import { Input, Modal, Typography } from 'antd'

interface Props {
  title: string
  hint?: string
  initialName: string
  placeholder?: string
  busy: boolean
  onOk(name: string): void
  onCancel(): void
}

/** 输入名称的弹窗（新建文件、新建文件夹、重命名共用）。父组件在需要时才渲染它 */
export default function NewFileModal({ title, hint, initialName, placeholder, busy, onOk, onCancel }: Props): React.JSX.Element {
  const [name, setName] = useState(initialName)
  return (
    <Modal open title={title} okText="确定" cancelText="取消" confirmLoading={busy} onOk={() => onOk(name)} onCancel={onCancel}>
      {hint && <Typography.Paragraph type="secondary">{hint}</Typography.Paragraph>}
      <Input
        autoFocus
        value={name}
        placeholder={placeholder}
        onChange={(e) => setName(e.target.value)}
        onPressEnter={() => onOk(name)}
      />
    </Modal>
  )
}
