import { useEffect, useState } from 'react'
import { baseName, imageMimeOf } from '../../hooks/fileKind'

interface Props {
  path: string
  data: Uint8Array
  className?: string
  /** 图片载入后报告原始尺寸 */
  onSize?(width: number, height: number): void
}

/** 用内存中的图片数据显示图片（历史版本 / 冲突版本） */
export default function BlobImage({ path, data, className, onSize }: Props): React.JSX.Element | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    const u = URL.createObjectURL(new Blob([new Uint8Array(data)], { type: imageMimeOf(path) }))
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [path, data])
  if (!url) return null
  return (
    <img
      src={url}
      alt={baseName(path)}
      className={className}
      style={className ? undefined : { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
      onLoad={onSize ? (e) => onSize(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight) : undefined}
    />
  )
}
