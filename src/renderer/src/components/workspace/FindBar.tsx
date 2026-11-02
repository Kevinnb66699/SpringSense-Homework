import type { FindReplace } from '../../hooks/useFindReplace'
import { cx } from '../../ui/format'
import { IconChevronDown, IconChevronRight, IconX } from '../../ui/icons'
import { countLabel } from './findReplace'
import IconButton from './IconButton'
import { IconArrowDown, IconArrowUp } from './icons'
import styles from './FindBar.module.css'

const REPLACE_KEY = navigator.userAgent.includes('Mac') ? '⌥⌘F' : 'Ctrl+Alt+F'

/** 点查找栏里的按钮时焦点留在原来的地方（输入框或编辑区），接着打字、按 ↵ */
const keepFocus = (e: React.MouseEvent): void => {
  if (e.target instanceof Element && e.target.closest('button')) e.preventDefault()
}

/**
 * Markdown 编辑器右上角浮着的查找栏（VS Code 的样子），状态和操作都在 useFindReplace 里：
 * 第一行查找（区分大小写、正则、计数、上一个 / 下一个、关闭），第二行替换（左边的箭头展开 / 收起）
 */
export default function FindBar({ find }: { find: FindReplace }): React.JSX.Element | null {
  if (!find.open) return null
  const none = !find.error && !find.notice && !!find.query && !find.total
  const status = find.error ?? find.notice ?? (find.query ? countLabel(find.current, find.total) : '')
  return (
    <div className={styles.anchor}>
      <div ref={find.barRef} role="search" aria-label="查找和替换" className={styles.bar} onMouseDown={keepFocus}>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={find.replaceOpen}
          aria-label="切换替换"
          title={`替换（${REPLACE_KEY}）`}
          onClick={find.toggleReplace}
        >
          {find.replaceOpen ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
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
                {status}
              </span>
              <IconButton label="上一个（⇧↵）" disabled={!find.total} onClick={find.prev}>
                <IconArrowUp size={15} />
              </IconButton>
              <IconButton label="下一个（↵）" disabled={!find.total} onClick={find.next}>
                <IconArrowDown size={15} />
              </IconButton>
              <IconButton label="关闭（Esc）" onClick={find.close}>
                <IconX size={14} />
              </IconButton>
            </div>
          </div>
          {find.replaceOpen && (
            <div className={styles.row}>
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
