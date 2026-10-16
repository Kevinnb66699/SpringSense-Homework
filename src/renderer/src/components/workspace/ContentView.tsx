import { Typography } from 'antd'
import type { FileContent } from '@shared/types'
import { formatSize, isImagePath } from '../../hooks/fileKind'
import BlobImage from './BlobImage'
import CodeEditor from './CodeEditor'

interface Props {
  path: string
  content: FileContent
  /** 二进制内容没有附带 data 时用于显示图片的地址（当前工作区文件的 hwfile URL） */
  url?: string
}

/** 只读显示某个版本的文件内容：文本用 CodeMirror，图片直接显示，其它二进制显示大小 */
export default function ContentView({ path, content, url }: Props): React.JSX.Element {
  if (content.kind === 'text') return <CodeEditor path={path} value={content.content} readOnly />
  const image = isImagePath(path)
  return (
    <div style={{ flex: 1, height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'auto' }}>
      {image && content.data ? (
        <BlobImage path={path} data={content.data} />
      ) : image && url ? (
        <img src={url} alt={path} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
      ) : (
        <Typography.Text type="secondary">二进制文件 · {formatSize(content.size)}，无法预览</Typography.Text>
      )}
    </div>
  )
}
