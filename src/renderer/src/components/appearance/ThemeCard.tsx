import { useEffect, useRef } from 'react'
import type { ThemeSwatches } from '@shared/themes'
import { useOpenMotion } from '../../hooks/useOpenMotion'
import { cx } from '../../ui/format'
import PlazaAvatar from '../plaza/PlazaAvatar'
import styles from './Themes.module.css'

/** 👍（Lucide 的 thumbs-up）：点过时实心（CSS 里 fill） */
export function IconThumbsUp({ size = 14 }: { size?: number }): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M7 10v12" />
      <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
    </svg>
  )
}

/** 主题的小预览：缩小的窗口（导航栏、页面、一张卡片上两行字和一个强调色的按钮）；没写的颜色用现在的 */
export function ThemePreviewBox({ swatches }: { swatches: ThemeSwatches }): React.JSX.Element {
  const vars = {
    '--tp-paper': swatches.paper ?? undefined,
    '--tp-surface': swatches.surface ?? undefined,
    '--tp-primary': swatches.primary ?? undefined,
    '--tp-text': swatches.text ?? undefined,
    '--tp-rail': swatches.rail ?? undefined
  } as React.CSSProperties
  return (
    <div className={styles.preview} style={vars} aria-hidden="true" data-theme-preview="">
      <span className={styles.pvRail}>
        <i />
        <i />
        <i />
      </span>
      <span className={styles.pvMain}>
        <span className={styles.pvCard}>
          <span className={styles.pvLine} />
          <span className={cx(styles.pvLine, styles.pvShort)} />
          <span className={styles.pvBtn} />
        </span>
      </span>
    </div>
  )
}

interface Props {
  name: string
  /** 作者的 GitHub 用户名 */
  author: string
  description: string
  swatches: ThemeSwatches
  /** 作者后面的一小段（如「更新于 11月10日 18:00」） */
  when?: string
  /** 名称后面的小标签（如「使用中」） */
  badge?: string
  /** 不能套用的原因 */
  warning?: string | null
  /** 正在用着这个主题：卡片描边是强调色 */
  active?: boolean
  /** 读屏的名字：「主题：名称」 */
  label: string
  children: React.ReactNode
}

/** 一个主题的卡片：预览、名称、介绍（纯文本，最多两行）、作者和时间、不能套用的原因、按钮（children） */
export default function ThemeCard({ name, author, description, swatches, when, badge, warning, active, label, children }: Props): React.JSX.Element {
  return (
    <article className={cx(styles.card, active && styles.cardOn)} aria-label={label}>
      <ThemePreviewBox swatches={swatches} />
      <div className={styles.titleRow}>
        <h4 className={styles.name} title={name}>
          {name}
        </h4>
        <Badge text={badge} />
      </div>
      <p className={cx(styles.desc, !description && styles.descEmpty)}>{description || '（没有介绍）'}</p>
      <div className={styles.meta}>
        <PlazaAvatar login={author} size={18} />
        <span className={styles.author}>{author}</span>
        {when && <span className={styles.when}>· {when}</span>}
      </div>
      {warning && (
        <p className={styles.warn} role="note">
          {warning}
        </p>
      )}
      <div className={styles.actions}>{children}</div>
    </article>
  )
}

/** 名称后面的小标签：出现时淡入，没了时淡出、缩小一点，放完再拿掉（字留着上一次的）。减少动态效果时直接出现、没了 */
function Badge({ text }: { text?: string }): React.JSX.Element | null {
  const m = useOpenMotion(!!text)
  const last = useRef(text)
  if (text) last.current = text
  if (!m.shown) return null
  return (
    <span className={cx(styles.badge, !text && styles.badgeOut)} data-closing={!text || undefined} onTransitionEnd={m.onTransitionEnd}>
      {last.current}
    </span>
  )
}

/** 卡片出现时淡入；leaving 时淡出、缩小一点，放完了 onExited（列表据此拿掉它）。减少动态效果时直接没了 */
export function CardMotion({ leaving, onExited, children }: { leaving: boolean; onExited(): void; children: React.ReactNode }): React.JSX.Element | null {
  const m = useOpenMotion(!leaving)
  useEffect(() => {
    if (!m.shown) onExited()
  }, [m.shown])
  if (!m.shown) return null
  return (
    <div className={cx(styles.cardWrap, leaving && styles.cardOut)} data-leaving={leaving || undefined} onTransitionEnd={m.onTransitionEnd}>
      {children}
    </div>
  )
}
