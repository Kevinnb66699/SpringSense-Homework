import { useMemo } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { IconCheck, IconSpinner } from '../../ui/icons'
import { conflictEditor } from './conflictEditor'
import { remainingMarkers } from './conflictMarkers'
import type { ConflictLabels } from './labels'
import styles from './conflict.module.css'

interface Props {
  draft: string
  onChange(value: string): void
  /** 上半部分是不是「我的」（合并：是；恢复暂存：不是） */
  mineFirst: boolean
  labels: ConflictLabels
  saving: boolean
  disabled: boolean
  onBack(): void
  onSave(): void
}

const SETUP = {
  lineNumbers: true,
  foldGutter: false,
  highlightActiveLine: false,
  highlightActiveLineGutter: false,
  autocompletion: false,
  highlightSelectionMatches: false,
  bracketMatching: false,
  closeBrackets: false
}

/** 手动编辑：带冲突标记的文件原文，每处冲突上方可一键选一边；标记都删掉才能保存 */
export default function ManualEditor({ draft, onChange, mineFirst, labels, saving, disabled, onBack, onSave }: Props): React.JSX.Element {
  const extensions = useMemo(
    () => [
      conflictEditor({
        mineFirst,
        lensMine: labels.lensMine,
        lensIncoming: labels.lensIncoming,
        markerMine: labels.markerMine,
        markerIncoming: labels.markerIncoming
      })
    ],
    [mineFirst, labels.lensMine, labels.lensIncoming, labels.markerMine, labels.markerIncoming]
  )
  const left = remainingMarkers(draft)
  return (
    <>
      <div className={styles.manualBar}>
        <span className={styles.manualText}>
          直接改成你想要的样子，再删掉 <code>&lt;&lt;&lt;&lt;&lt;&lt;&lt;</code> <code>=======</code> <code>&gt;&gt;&gt;&gt;&gt;&gt;&gt;</code> 这几行。
          <strong className={left ? styles.countWarn : styles.countOk} role="status">
            {left ? `还有 ${left} 处冲突。` : '冲突标记都处理完了。'}
          </strong>
        </span>
        <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={disabled} onClick={onBack}>
          返回对比
        </button>
        <button type="button" className={styles.solid} disabled={disabled || left > 0} aria-busy={saving || undefined} onClick={onSave}>
          {saving ? <IconSpinner size={14} className={styles.spin} /> : <IconCheck size={14} strokeWidth={2.6} />}
          保存并标记为已解决
        </button>
      </div>
      <div className={styles.editor}>
        <CodeMirror
          value={draft}
          height="100%"
          theme="none"
          basicSetup={SETUP}
          extensions={extensions}
          onChange={onChange}
        />
      </div>
    </>
  )
}
