import { Tag, Typography } from 'antd'
import { CheckCircleFilled } from '@ant-design/icons'
import type { ConflictFile } from '@shared/types'

interface Props {
  files: ConflictFile[]
  selected: string | null
  onSelect(path: string): void
}

/** 冲突文件列表：路径 + 待处理 / 已解决 ✓ */
export default function ConflictFileList({ files, selected, onSelect }: Props): React.JSX.Element {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {files.map((f) => (
        <div
          key={f.path}
          onClick={() => onSelect(f.path)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 12px',
            borderRadius: 6,
            cursor: 'pointer',
            background: f.path === selected ? '#e6f4ff' : undefined
          }}
        >
          <Typography.Text ellipsis={{ tooltip: f.path }} style={{ flex: 1, minWidth: 0 }}>
            {f.path}
          </Typography.Text>
          {f.resolved ? (
            <Tag color="success" icon={<CheckCircleFilled />} style={{ marginInlineEnd: 0 }}>
              已解决
            </Tag>
          ) : (
            <Tag color="warning" style={{ marginInlineEnd: 0 }}>
              待处理
            </Tag>
          )}
        </div>
      ))}
    </div>
  )
}
