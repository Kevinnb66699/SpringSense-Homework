import { Button, Result } from 'antd'
import { FileOutlined } from '@ant-design/icons'
import { formatSize, type TabKind } from '../../hooks/fileKind'

interface Props {
  kind: Exclude<TabKind, 'markdown' | 'text'>
  /** hwfile:// 地址 */
  url: string
  name: string
  size?: number
  onOpenExternal(): void
}

const center: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  overflow: 'auto',
  padding: 16
}

/** 图片 / PDF / 视频 / 音频预览；其它二进制文件显示信息和"用系统程序打开" */
export default function FilePreview({ kind, url, name, size, onOpenExternal }: Props): React.JSX.Element {
  switch (kind) {
    case 'image':
      return (
        <div style={center}>
          <img src={url} alt={name} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
        </div>
      )
    case 'pdf':
      return <iframe src={url} title={name} style={{ flex: 1, width: '100%', height: '100%', border: 0 }} />
    case 'video':
      return (
        <div style={center}>
          <video src={url} controls style={{ maxWidth: '100%', maxHeight: '100%' }} />
        </div>
      )
    case 'audio':
      return (
        <div style={center}>
          <audio src={url} controls />
        </div>
      )
    case 'binary':
      return (
        <div style={center}>
          <Result
            icon={<FileOutlined />}
            title={name}
            subTitle={size !== undefined ? `二进制文件 · ${formatSize(size)}，无法在应用内预览` : '无法在应用内预览'}
            extra={<Button onClick={onOpenExternal}>用系统程序打开</Button>}
          />
        </div>
      )
  }
}
