import { useId } from 'react'
import { createPortal } from 'react-dom'
import { Button } from 'antd'
import { useTour } from '../../hooks/useTour'
import { cx } from '../../ui/format'
import styles from './GuideTour.module.css'

/**
 * 第一次打开时的引导（样子；逻辑在 hooks/useTour）：整个窗口盖上一层半透明，亮出这一步的目标，旁边一张卡片：
 * 「第 n 步，共 m 步」、标题、说明、跳过 / 上一步 / 下一步（最后一步「完成」）。框和卡片换一步时滑过去，开、关时淡入淡出。
 * 按钮和应用里别的弹窗（添加作业、修改截止时间……）的一样，用 antd 的 Button。
 * 挂在 body 上（开着壁纸时内容区有 backdrop-filter，里面的 fixed 不是相对窗口）
 */
export default function GuideTour(): React.JSX.Element | null {
  const t = useTour()
  const titleId = useId()
  const bodyId = useId()
  if (!t.shown || !t.step) return null
  const g = t.geometry
  const spot = g?.spot
  return createPortal(
    <div
      className={cx(styles.root, !t.open && styles.leaving, !t.placed && styles.still)}
      data-guide-tour=""
      onTransitionEnd={t.onTransitionEnd}
    >
      <div
        className={cx(styles.spot, !spot && styles.spotNone)}
        data-tour-spot=""
        aria-hidden="true"
        style={
          spot
            ? { transform: `translate(${spot.left}px, ${spot.top}px)`, width: spot.width, height: spot.height }
            : { transform: `translate(${window.innerWidth / 2}px, ${window.innerHeight / 2}px)`, width: 0, height: 0 }
        }
      />
      <div
        ref={t.cardRef}
        className={cx(styles.card, !g && styles.unplaced)}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        data-side={g?.card.side}
        style={g ? { transform: `translate(${g.card.left}px, ${g.card.top}px)` } : undefined}
      >
        {/* 换一步时内容淡入（key 换了重新挂上） */}
        <div key={t.step.id} className={styles.content} aria-live="polite">
          <span className={styles.count}>
            第 {t.progress.pos} 步，共 {t.progress.total} 步
          </span>
          <h2 id={titleId} className={styles.title}>
            {t.step.title}
          </h2>
          <p id={bodyId} className={styles.body}>
            {t.step.body}
          </p>
        </div>
        {/* 按钮一直在（第一步时「上一步」不能点），换一步时不跳来跳去 */}
        <div className={styles.actions}>
          <Button type="text" className={styles.skip} onClick={t.close}>
            跳过
          </Button>
          <span className={styles.grow} />
          <Button disabled={t.progress.isFirst} onClick={t.prev}>
            上一步
          </Button>
          <Button type="primary" onClick={t.next}>
            {t.progress.isLast ? '完成' : '下一步'}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  )
}
