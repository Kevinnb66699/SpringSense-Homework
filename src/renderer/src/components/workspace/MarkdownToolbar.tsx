import { useEffect, useRef, useState } from 'react'
import type { MarkdownMode } from '../../hooks/useMarkdownPrefs'
import { useOpenMotion } from '../../hooks/useOpenMotion'
import { segmentChanged, useSegmentThumb } from '../../hooks/useSegmentThumb'
import { cx } from '../../ui/format'
import { IconChevronDown, IconPencil, IconTable } from '../../ui/icons'
import { IconBold, IconCode, IconHeading, IconImagePlus, IconList, IconSigma } from './icons'
import type { ListKind } from './markdownSource'
import styles from './MarkdownEditor.module.css'
import s from './MarkdownToolbar.module.css'

interface Props {
  /** 编辑器好了没有：没好时格式按钮不能点 */
  ready: boolean
  /** 标题（null = 正文） */
  onHeading(level: number | null): void
  onBold(): void
  onList(kind: ListKind): void
  onMath(): void
  onTable(): void
  /** 选图片文件插入 */
  onImage(): void
  /** 图片提示后面、最右边放的东西（「预览」、「即时渲染 | 源码 + 预览」） */
  children?: React.ReactNode
}

const HEADINGS = [
  { level: 1, label: '一级标题' },
  { level: 2, label: '二级标题' },
  { level: 3, label: '三级标题' }
]
const LISTS: { type: ListKind; label: string }[] = [
  { type: 'list', label: '无序列表' },
  { type: 'ordered-list', label: '有序列表' },
  { type: 'check', label: '任务列表' }
]

// 工具条按钮不抢编辑器的焦点和选区
const keep = (e: React.MouseEvent): void => e.preventDefault()

/**
 * Markdown 编辑器的格式工具条（只管样子，两种编辑模式共用；按了什么交给编辑器做）：标题 / 加粗 / 列表 / 公式 / 表格 / 图片。
 * 标题、列表的菜单出现时淡入、消失时淡出后再拿掉；点菜单外面或按 Esc 关闭
 */
export default function MarkdownToolbar(props: Props): React.JSX.Element {
  const { ready } = props
  const [menu, setMenu] = useState<'heading' | 'list' | null>(null)
  const headingMenu = useOpenMotion(menu === 'heading')
  const listMenu = useOpenMotion(menu === 'list')

  useEffect(() => {
    if (!menu) return
    const close = (e: Event): void => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e instanceof MouseEvent && e.target instanceof Element && e.target.closest(`.${styles.menuWrap}`)) return
      setMenu(null)
    }
    document.addEventListener('mousedown', close, true)
    document.addEventListener('keydown', close, true)
    return () => {
      document.removeEventListener('mousedown', close, true)
      document.removeEventListener('keydown', close, true)
    }
  }, [menu])

  /** 点了菜单里的一项：先关菜单再做 */
  const pick = (run: () => void): void => {
    setMenu(null)
    run()
  }

  return (
    <div role="toolbar" aria-label="格式" className={styles.toolbar}>
      <div className={styles.menuWrap}>
        <button
          type="button"
          className={styles.tool}
          aria-haspopup="menu"
          aria-expanded={menu === 'heading'}
          disabled={!ready}
          onMouseDown={keep}
          onClick={() => setMenu(menu === 'heading' ? null : 'heading')}
          aria-label="标题"
          title="标题"
        >
          <IconHeading size={15} />
          <span className={styles.label}>标题</span>
          <IconChevronDown size={12} className={styles.caret} />
        </button>
        {headingMenu.shown && (
          <div
            role="menu"
            aria-label="标题"
            className={cx(styles.menu, s.pop, menu !== 'heading' && s.popOut)}
            inert={menu !== 'heading'}
            onTransitionEnd={headingMenu.onTransitionEnd}
          >
            {HEADINGS.map((h) => (
              <button
                key={h.level}
                type="button"
                role="menuitem"
                className={cx(styles.menuItem, styles[`h${h.level}`])}
                onMouseDown={keep}
                onClick={() => pick(() => props.onHeading(h.level))}
              >
                {h.label}
                <span className={styles.menuKey}>⌥⌘{h.level}</span>
              </button>
            ))}
            <button type="button" role="menuitem" className={styles.menuItem} onMouseDown={keep} onClick={() => pick(() => props.onHeading(null))}>
              正文
            </button>
          </div>
        )}
      </div>
      <button type="button" className={styles.tool} disabled={!ready} onMouseDown={keep} onClick={props.onBold} aria-label="加粗" title="加粗（⌘B）">
        <IconBold size={14} />
        <span className={styles.label}>加粗</span>
      </button>
      <div className={styles.menuWrap}>
        <button
          type="button"
          className={styles.tool}
          aria-haspopup="menu"
          aria-expanded={menu === 'list'}
          disabled={!ready}
          onMouseDown={keep}
          onClick={() => setMenu(menu === 'list' ? null : 'list')}
          aria-label="列表"
          title="列表"
        >
          <IconList size={15} />
          <span className={styles.label}>列表</span>
          <IconChevronDown size={12} className={styles.caret} />
        </button>
        {listMenu.shown && (
          <div
            role="menu"
            aria-label="列表"
            className={cx(styles.menu, s.pop, menu !== 'list' && s.popOut)}
            inert={menu !== 'list'}
            onTransitionEnd={listMenu.onTransitionEnd}
          >
            {LISTS.map((l) => (
              <button key={l.type} type="button" role="menuitem" className={styles.menuItem} onMouseDown={keep} onClick={() => pick(() => props.onList(l.type))}>
                {l.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <span className={styles.divider} aria-hidden="true" />
      <button type="button" className={styles.tool} disabled={!ready} onMouseDown={keep} onClick={props.onMath} aria-label="公式" title="公式">
        <IconSigma size={14} />
        <span className={styles.label}>公式</span>
      </button>
      <button type="button" className={styles.tool} disabled={!ready} onMouseDown={keep} onClick={props.onTable} aria-label="表格" title="表格">
        <IconTable size={15} />
        <span className={styles.label}>表格</span>
      </button>
      <button type="button" className={styles.tool} disabled={!ready} onMouseDown={keep} onClick={props.onImage} aria-label="图片" title="插入图片">
        <IconImagePlus size={15} />
        <span className={styles.label}>图片</span>
      </button>
      <span className={styles.grow} />
      <span className={styles.hint}>粘贴或拖入的图片会存到 assets/</span>
      {props.children}
    </div>
  )
}

/** 工具条上的开关按钮（「预览」）：开着时是主色。不抢编辑器的焦点 */
export function ToolbarToggle(props: { on: boolean; label: string; title: string; icon: React.ReactNode; onClick(): void }): React.JSX.Element {
  return (
    <button
      type="button"
      className={cx(styles.tool, s.toggle, props.on && s.toolOn)}
      onMouseDown={keep}
      onClick={props.onClick}
      aria-pressed={props.on}
      aria-label={props.label}
      title={props.title}
    >
      {props.icon}
      <span className={styles.label}>{props.label}</span>
    </button>
  )
}

const MODES: { mode: MarkdownMode; label: string; title: string; Icon: typeof IconPencil }[] = [
  { mode: 'ir', label: '即时渲染', title: '即时渲染：边写边显示排好的样子', Icon: IconPencil },
  { mode: 'source', label: '源码 + 预览', title: '源码 + 预览：左边写 Markdown 原文，右边看效果', Icon: IconCode }
]

/** 「即时渲染 | 源码 + 预览」：放在两种编辑器工具条的最右边，这一栏（group）里的 Markdown 标签一起换 */
export function MarkdownModeSwitch({ group: at, mode, onChange }: { group: 0 | 1; mode: MarkdownMode; onChange(mode: MarkdownMode): void }): React.JSX.Element {
  const group = useRef<HTMLDivElement>(null)
  // 选中的底色从原来那一格滑过来（换模式时工具条整个换成新的，见 useSegmentThumb）
  const name = `markdown-mode-${at}`
  const active = MODES.findIndex((m) => m.mode === mode)
  useSegmentThumb(group, active, name)
  return (
    <div ref={group} role="group" aria-label="编辑模式" className={s.modes} data-md-switch="">
      <span className={s.modeThumb} data-seg-thumb="" aria-hidden="true" />
      {MODES.map((m, i) => (
        <button
          key={m.mode}
          type="button"
          data-seg=""
          data-md-mode={m.mode}
          className={cx(s.mode, m.mode === mode && s.modeOn)}
          aria-pressed={m.mode === mode}
          aria-label={m.label}
          title={m.title}
          onClick={() => {
            if (i !== active) segmentChanged(name, active, i)
            onChange(m.mode)
          }}
        >
          <m.Icon size={14} />
          <span className={s.modeLabel}>{m.label}</span>
        </button>
      ))}
    </div>
  )
}
