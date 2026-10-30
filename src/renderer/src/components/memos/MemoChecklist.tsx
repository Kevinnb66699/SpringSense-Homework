import type { Ref } from 'react'
import { MEMO_TITLE_MAX } from '@shared/memos'
import styles from './Memos.module.css'

interface NewLineProps {
  value: string
  inputRef: Ref<HTMLTextAreaElement>
  onChange(text: string): void
  onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>): void
  /** 离开这一行：写了字的记下来 */
  onBlur(): void
}

interface Props {
  /** 列表的无障碍名称：「备忘」/「已完成的备忘」 */
  label: string
  /** 一条条的备忘（MemoRow） */
  children: React.ReactNode
  /** 最下面一直在的空白一行：打字、回车就记下一条（「已完成」那一组没有） */
  newLine?: NewLineProps
}

/** 待办清单样子的一组备忘：一行一条，最下面一行直接打字新建 */
export default function MemoChecklist({ label, children, newLine }: Props): React.JSX.Element {
  return (
    <div className={styles.sheet}>
      <div role="list" aria-label={label} className={styles.list}>
        {children}
      </div>
      {newLine && (
        <div className={styles.newLine}>
          <span className={styles.check} aria-hidden="true" />
          <div className={styles.body}>
            <textarea
              ref={newLine.inputRef}
              className={styles.input}
              aria-label="新建备忘"
              placeholder="新建备忘…"
              rows={1}
              maxLength={MEMO_TITLE_MAX}
              value={newLine.value}
              onChange={(e) => newLine.onChange(e.target.value)}
              onKeyDown={newLine.onKeyDown}
              onBlur={newLine.onBlur}
            />
          </div>
        </div>
      )}
    </div>
  )
}
