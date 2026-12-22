import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from 'antd'
import type { ReadingPosition } from '@shared/types'
import { extOf, formatSize, type TabKind } from '../../hooks/fileKind'
import { IconExternal, IconFolder } from '../../ui/icons'
import { IconFileEmpty, IconMinus, IconPlus } from './icons'
import { whenShown } from './readingPosition'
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
  /** 不能预览时说明为什么（不给就说「这种文件不能在应用里预览」） */
  note?: string | undefined
  onOpenExternal(): void
  onReveal(): void
  onMeta?(meta: PreviewMeta): void
  /** 「用系统程序打开」按钮的文字（同学的文件是「在 GitHub 上查看」） */
  externalLabel?: string
  /** 上次看到哪（这次运行期间记着的）：图片的缩放和滚动、视频 / 音频播到第几秒。PDF 记不了（看到第几页在 Chromium 自带的阅读器里，这边拿不到） */
  position?: ReadingPosition | null
  /** 缩放、滚动图片，视频 / 音频播放、拖动进度之后报告看到哪 */
  onPosition?(p: ReadingPosition): void
}

const ZOOMS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4]

/** 图片：居中显示，可缩放；默认适应窗口（上次放大看过的照原来的比例，载入后滚回原来的地方） */
function ImageView({
  url,
  name,
  onOpenExternal,
  onMeta,
  externalLabel,
  position,
  onPosition
}: Pick<Props, 'url' | 'name' | 'onOpenExternal' | 'onMeta' | 'externalLabel' | 'position' | 'onPosition'>): React.JSX.Element {
  const saved = useRef(position?.view === 'image' ? position : null).current
  // null = 适应窗口
  const [scale, setScaleState] = useState<number | null>(saved?.zoom ?? null)
  const setScale = (s: number | null): void => {
    setScaleState(s)
    onPosition?.({ view: 'image', zoom: s })
  }
  const [fit, setFit] = useState(1)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  // 载入后（放大了的图片有了大小）滚回去；藏着（标签没切过来）的等看得见时
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!natural || !box || (!saved?.top && !saved?.left)) return
    const apply = (): void => {
      box.scrollTop = saved.top ?? 0
      box.scrollLeft = saved.left ?? 0
    }
    if (box.clientHeight) return apply()
    return whenShown(box, apply)
  }, [natural, saved])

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
      <div
        ref={boxRef}
        className={styles.checker}
        onScroll={(e) => {
          const box = e.currentTarget
          if (box.clientHeight) onPosition?.({ view: 'image', top: box.scrollTop, left: box.scrollLeft })
        }}
      >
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
export default function FilePreview({
  kind,
  url,
  name,
  size,
  note,
  onOpenExternal,
  onReveal,
  onMeta,
  externalLabel = '用系统程序打开',
  position,
  onPosition
}: Props): React.JSX.Element {
  const ext = extOf(name).toUpperCase()
  // 视频、音频：载入后跳到上次播到的地方（不自动播放）；播放、拖动进度时记下
  const resume = (el: HTMLMediaElement): void => {
    const t = position?.view === 'media' ? position.time : undefined
    if (t) el.currentTime = Number.isFinite(el.duration) ? Math.min(t, el.duration) : t
  }
  const track = (e: React.SyntheticEvent<HTMLMediaElement>): void => onPosition?.({ view: 'media', time: e.currentTarget.currentTime })
  switch (kind) {
    case 'image':
      return (
        <ImageView
          url={url}
          name={name}
          onOpenExternal={onOpenExternal}
          onMeta={onMeta}
          externalLabel={externalLabel}
          position={position}
          onPosition={onPosition}
        />
      )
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
            onLoadedMetadata={(e) => {
              onMeta?.({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight, duration: e.currentTarget.duration })
              resume(e.currentTarget)
            }}
            onTimeUpdate={track}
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
            <audio
              src={url}
              controls
              onLoadedMetadata={(e) => {
                onMeta?.({ duration: e.currentTarget.duration })
                resume(e.currentTarget)
              }}
              onTimeUpdate={track}
            />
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
            <span className={styles.fileNote}>{note ?? '这种文件不能在应用里预览'}</span>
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
