import { useEffect, useState } from 'react'
import type { FileContent } from '@shared/types'
import { isImagePath } from '../../ui/gitStatus'
import { IconFolderInput, IconTrash } from './icons'
import styles from './conflict.module.css'

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp'
}

const extOf = (path: string): string => (path.includes('.') ? path.slice(path.lastIndexOf('.') + 1).toLowerCase() : '')

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** 一个版本的图片 / 二进制文件：棋盘格底上显示图片，下面一行「PNG · 1200 × 900 · 214 KB」 */
export function BinaryFigure({ path, content, label }: { path: string; content: FileContent & { kind: 'binary' }; label: string }): React.JSX.Element {
  const [url, setUrl] = useState<string | null>(null)
  const [dims, setDims] = useState<string | null>(null)
  const image = isImagePath(path) && !!content.data
  useEffect(() => {
    setDims(null)
    if (!image || !content.data) return setUrl(null)
    const u = URL.createObjectURL(new Blob([new Uint8Array(content.data)], { type: MIME[extOf(path)] ?? 'application/octet-stream' }))
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [path, content, image])
  const ext = extOf(path).toUpperCase()
  return (
    <figure className={styles.figure}>
      <div className={styles.checker}>
        {url ? (
          <img
            src={url}
            alt={label}
            onLoad={(e) => setDims(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)}
          />
        ) : (
          <span className={styles.binaryNote}>{isImagePath(path) ? '图片太大，无法在这里预览' : '二进制文件，无法预览'}</span>
        )}
      </div>
      <figcaption className={styles.caption}>{[ext || null, dims, formatSize(content.size)].filter(Boolean).join(' · ')}</figcaption>
    </figure>
  )
}

/** 一边没有这个文件（被删除 / 文件夹被移动） */
export function GonePane({ title, text, moved }: { title: string; text: string; moved?: boolean }): React.JSX.Element {
  return (
    <div className={styles.gone}>
      <span className={styles.goneIcon} aria-hidden="true">
        {moved ? <IconFolderInput size={22} /> : <IconTrash size={22} />}
      </span>
      <span className={styles.goneTitle}>{title}</span>
      <span className={styles.goneText}>{text}</span>
    </div>
  )
}
