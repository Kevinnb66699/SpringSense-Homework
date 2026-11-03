import type { FindReplace } from '../../hooks/useFindReplace'
import { motionEase, motionMs } from '../../hooks/useOpenMotion'
import { cx } from '../../ui/format'
import { IconChevronRight, IconX } from '../../ui/icons'
import { countLabel } from './findReplace'
import IconButton from './IconButton'
import { IconArrowDown, IconArrowUp } from './icons'
import styles from './FindBar.module.css'

const REPLACE_KEY = navigator.userAgent.includes('Mac') ? '⌥⌘F' : 'Ctrl+Alt+F'

/** 点查找栏里的按钮时焦点留在原来的地方（输入框或编辑区），接着打字、按 ↵ */
const keepFocus = (e: React.MouseEvent): void => {
  if (e.target instanceof Element && e.target.closest('button')) e.preventDefault()
}

/** 「已替换 n 处」淡入（每次全部替换都放一次）：用 Element.animate，CSS 的 animation 在切到别的标签再切回来时会重放 */
const fadeIn = (el: HTMLElement | null): void => {
  const ms = motionMs('--ss-motion-fast')
  if (el && ms > 0) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: motionEase() })
}

/**
 * Markdown 编辑器右上角浮着的查找栏（VS Code 的样子），状态和操作都在 useFindReplace 里：
 * 第一行查找（区分大小写、正则、计数、上一个 / 下一个、关闭），第二行替换（左边的箭头展开 / 收起）。
 * 打开、关上和替换那一行展开、收起有动画（find.barMotion / replaceMotion）：关上、收起时放完才拿掉，这期间点不到（inert）
 */
export default function FindBar({ find }: { find: FindReplace }): React.JSX.Element | null {
  const { barMotion, replaceMotion } = find
  if (!barMotion.shown) return null
  const none = !find.error && !find.notice && !!find.query && !find.total
  const status = find.error ?? find.notice ?? (find.query ? countLabel(find.current, find.total) : '')
  return (
    <div className={styles.anchor}>
      <div
        ref={find.barRef}
        role="search"
        aria-label="查找和替换"
        className={cx(styles.bar, barMotion.moving && styles.barMoving, !find.open && styles.barClosing)}
        inert={!find.open}
        onMouseDown={keepFocus}
        onTransitionEnd={barMotion.onTransitionEnd}
      >
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={find.replaceOpen}
          aria-label="切换替换"
          title={`替换（${REPLACE_KEY}）`}
          onClick={find.toggleReplace}
        >
          <IconChevronRight size={14} className={styles.chevron} />
        </button>
        <div className={styles.rows}>
          <div className={styles.row}>
            <div className={cx(styles.field, find.error && styles.invalid)}>
              <input
                ref={find.findRef}
                className={styles.input}
                value={find.query}
                placeholder="查找"
                aria-label="查找"
                aria-invalid={!!find.error}
                spellCheck={false}
                onChange={(e) => find.setQuery(e.target.value)}
              />
              <button type="button" className={styles.option} aria-pressed={find.caseSensitive} aria-label="区分大小写" title="区分大小写" onClick={find.toggleCase}>
                Aa
              </button>
              <button type="button" className={styles.option} aria-pressed={find.regex} aria-label="正则表达式" title="正则表达式" onClick={find.toggleRegex}>
                .*
              </button>
            </div>
            <div className={styles.tail}>
              <span role="status" className={cx(styles.status, (find.error || none) && styles.statusBad)}>
                {!find.error && find.notice ? (
                  <span key={find.noticeId} ref={fadeIn}>
                    {find.notice}
                  </span>
                ) : (
                  status
                )}
              </span>
              <IconButton label="上一个（⇧↵）" className={styles.nav} disabled={!find.total} onClick={find.prev}>
                <IconArrowUp size={15} />
              </IconButton>
              <IconButton label="下一个（↵）" className={styles.nav} disabled={!find.total} onClick={find.next}>
                <IconArrowDown size={15} />
              </IconButton>
              <IconButton label="关闭（Esc）" className={styles.nav} onClick={find.close}>
                <IconX size={14} />
              </IconButton>
            </div>
          </div>
          {replaceMotion.shown && (
            <div
              className={cx(styles.replaceRow, replaceMotion.moving && styles.replaceMoving, !find.replaceOpen && styles.replaceClosing)}
              inert={!find.replaceOpen}
              onTransitionEnd={replaceMotion.onTransitionEnd}
            >
              <div className={styles.field}>
                <input
                  ref={find.replaceRef}
                  className={styles.input}
                  value={find.replacement}
                  placeholder="替换为"
                  aria-label="替换为"
                  spellCheck={false}
                  onChange={(e) => find.setReplacement(e.target.value)}
                />
              </div>
              <div className={styles.tail}>
                <button type="button" className={styles.action} disabled={!find.total} title="替换当前这处（↵）" onClick={find.replace}>
                  替换
                </button>
                <button type="button" className={styles.action} disabled={!find.total} onClick={find.replaceAll}>
                  全部替换
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
