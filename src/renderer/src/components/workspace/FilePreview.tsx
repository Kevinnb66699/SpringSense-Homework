import { useEffect, useRef, useState } from 'react'
import { Button } from 'antd'
import { extOf, formatSize, type TabKind } from '../../hooks/fileKind'
import { IconExternal, IconFolder } from '../../ui/icons'
import { IconFileEmpty, IconMinus, IconPlus } from './icons'
import styles from './FilePreview.module.css'

/** 预览时才知道的信息（状态栏用） */
export interface PreviewMeta {
  width?: number
  height?: number
  /** 秒 */
  duration?: number
}

interface Props {
  kind: Exclude<TabKind, 'markdown' | 'text'>
  /** hwfile:// 地址 */
  url: string
  name: string
  size?: number
  onOpenExternal(): void
  onReveal(): void
  onMeta?(meta: PreviewMeta): void
  /** 「用系统程序打开」按钮的文字（同学的文件是「在 GitHub 上查看」） */
  externalLabel?: string
}

const ZOOMS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4]

/** 图片：居中显示，可缩放；默认适应窗口 */
function ImageView({ url, name, onOpenExternal, onMeta, externalLabel }: Pick<Props, 'url' | 'name' | 'onOpenExternal' | 'onMeta' | 'externalLabel'>): React.JSX.Element {
  // null = 适应窗口
  const [scale, setScale] = useState<number | null>(null)
  const [fit, setFit] = useState(1)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const imgRef = useRef<HTMLImageElement>(null)

  // 适应窗口时实际的缩放比例
  useEffect(() => {
    const img = imgRef.current
    if (!img || scale !== null || !natural) return
    const measure = (): void => setFit(img.clientWidth / natural.w || 1)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(img)
    return () => ro.disconnect()
  }, [scale, natural])

  const current = scale ?? fit
  const zoom = (dir: 1 | -1): void => {
    const next = dir > 0 ? ZOOMS.find((z) => z > current + 0.001) : [...ZOOMS].reverse().find((z) => z < current - 0.001)
    if (next) setScale(next)
  }

  return (
    <>
      <div className={styles.bar}>
        <span className={styles.barName} title={name}>
          {name}
        </span>
        <button type="button" className={styles.icon} aria-label="缩小" title="缩小" onClick={() => zoom(-1)} disabled={!natural}>
          <IconMinus size={14} />
        </button>
        <span className={styles.pct}>{Math.round(current * 100)}%</span>
        <button type="button" className={styles.icon} aria-label="放大" title="放大" onClick={() => zoom(1)} disabled={!natural}>
          <IconPlus size={14} />
        </button>
        <button type="button" className={styles.text} onClick={() => setScale(null)} aria-pressed={scale === null}>
          适应窗口
        </button>
        <span className={styles.divider} aria-hidden="true" />
        <button type="button" className={styles.text} onClick={onOpenExternal}>
          <IconExternal size={14} />
          {externalLabel}
        </button>
      </div>
      <div className={styles.checker}>
        <img
          ref={imgRef}
          src={url}
          alt={name}
          className={scale === null ? styles.fit : styles.zoomed}
          style={scale !== null && natural ? { width: natural.w * scale, height: natural.h * scale } : undefined}
          onLoad={(e) => {
            const img = e.currentTarget
            setNatural({ w: img.naturalWidth, h: img.naturalHeight })
            onMeta?.({ width: img.naturalWidth, height: img.naturalHeight })
          }}
        />
      </div>
    </>
  )
}

/** 图片 / PDF / 视频 / 音频预览；其它文件显示信息和打开方式 */
export default function FilePreview({ kind, url, name, size, onOpenExternal, onReveal, onMeta, externalLabel = '用系统程序打开' }: Props): React.JSX.Element {
  const ext = extOf(name).toUpperCase()
  switch (kind) {
    case 'image':
      return <ImageView url={url} name={name} onOpenExternal={onOpenExternal} onMeta={onMeta} externalLabel={externalLabel} />
    case 'pdf':
      return (
        <>
          <div className={styles.bar}>
            <span className={styles.barName} title={name}>
              {name}
            </span>
            <button type="button" className={styles.text} onClick={onOpenExternal}>
              <IconExternal size={14} />
              {externalLabel}
            </button>
          </div>
          <iframe src={url} title={name} className={styles.pdf} />
        </>
      )
    case 'video':
      return (
        <div className={styles.video}>
          <video
            src={url}
            controls
            onLoadedMetadata={(e) => onMeta?.({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight, duration: e.currentTarget.duration })}
          />
        </div>
      )
    case 'audio':
      return (
        <div className={styles.center}>
          <div className={styles.card}>
            <span className={styles.fileIcon}>
              <IconFileEmpty size={56} />
              <span className={styles.badge}>{ext || '音频'}</span>
            </span>
            <span className={styles.fileName}>{name}</span>
            <audio src={url} controls onLoadedMetadata={(e) => onMeta?.({ duration: e.currentTarget.duration })} />
          </div>
        </div>
      )
    case 'binary':
      return (
        <div className={styles.center}>
          <div className={styles.card}>
            <span className={styles.fileIcon}>
              <IconFileEmpty size={56} />
              {ext && <span className={styles.badge}>{ext}</span>}
            </span>
            <span className={styles.fileName}>{name}</span>
            <span className={styles.fileMeta}>
              {typeName(ext)}
              {size !== undefined ? ` · ${formatSize(size)}` : ''}
            </span>
            <span className={styles.fileNote}>这种文件不能在应用里预览</span>
            <div className={styles.actions}>
              <Button type="primary" icon={<IconExternal size={14} />} onClick={onOpenExternal}>
                用系统程序打开
              </Button>
              <Button icon={<IconFolder size={14} />} onClick={onReveal}>
                在 Finder 中显示
              </Button>
            </div>
          </div>
        </div>
      )
  }
}

// 常见文件的中文类型名（其它显示「XLSX 文件」）
const TYPE_NAMES: Record<string, string> = {
  XLSX: 'Excel 表格',
  XLS: 'Excel 表格',
  DOCX: 'Word 文档',
  DOC: 'Word 文档',
  PPTX: 'PowerPoint 演示文稿',
  PPT: 'PowerPoint 演示文稿',
  KEY: 'Keynote 演示文稿',
  NUMBERS: 'Numbers 表格',
  PAGES: 'Pages 文稿',
  ZIP: '压缩包',
  RAR: '压缩包',
  '7Z': '压缩包'
}

function typeName(ext: string): string {
  return ext ? (TYPE_NAMES[ext] ?? `${ext} 文件`) : '文件'
}
