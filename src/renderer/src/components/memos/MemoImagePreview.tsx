import { useRef } from 'react'
import { Modal } from 'antd'
import Btn from '../courses/Btn'
import { IconTrash } from '../courses/icons'
import styles from './Memos.module.css'

interface Props {
  /** 正在看的图片；null = 关着 */
  image: { url: string; title: string; index: number; count: number } | null
  /** Esc、点外面、× */
  onClose(): void
  onDelete(): void
}

/** 点了缩略图看大图：整张图片（按窗口缩小），下面写着是哪条备忘的第几张，可以删掉这张；点图片旁边的空白处也关上 */
export default function MemoImagePreview({ image, onClose, onDelete }: Props): React.JSX.Element {
  // 关的动画放完之前还显示刚才那张
  const last = useRef(image)
  if (image) last.current = image
  const shown = image ?? last.current
  const label = shown ? `「${shown.title}」的图片 ${shown.index + 1} / ${shown.count}` : ''
  return (
    <Modal open={!!image} onCancel={onClose} footer={null} width="min(960px, calc(100vw - 64px))" centered destroyOnHidden title={null}>
      {shown && (
        <div className={styles.preview} role="group" aria-label={label} onClick={(e) => e.target === e.currentTarget && onClose()}>
          <img className={styles.previewImg} src={shown.url} alt={label} draggable={false} />
          <div className={styles.previewFoot}>
            <span className={styles.previewLabel}>{label}</span>
            <div className={styles.grow} />
            <Btn size="sm" variant="dangerText" icon={<IconTrash size={13} />} onClick={onDelete}>
              删除这张图片
            </Btn>
          </div>
        </div>
      )}
    </Modal>
  )
}
