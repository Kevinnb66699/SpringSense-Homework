import { useEffect } from 'react'
import { Alert, Button, Spin } from 'antd'
import type { Memo } from '@shared/types'
import MemoChecklist from '../components/memos/MemoChecklist'
import MemoRow, { memoDomId } from '../components/memos/MemoRow'
import { NEW_LINE, useMemoChecklist } from '../hooks/useMemoChecklist'
import { IconChevronDown, IconChevronRight } from '../ui/icons'
import { useNow } from '../ui/useNow'
import styles from '../components/memos/Memos.module.css'

export default function MemosPage(): React.JSX.Element {
  const list = useMemoChecklist()
  const now = useNow()
  const { rows, done, highlight } = list

  // 点了备忘提醒：滚动到那条（在已完成里的和展开同时生效）
  useEffect(() => {
    if (highlight) document.getElementById(memoDomId(highlight.id))?.scrollIntoView({ block: 'center' })
  }, [highlight?.key])

  const row = (m: Memo): React.JSX.Element => {
    const a = list.assignmentOf(m)
    const lit = highlight?.id === m.id
    return (
      <MemoRow
        // 同一条再点一次提醒：重新挂载，再闪一下
        key={lit ? `${m.id}:${highlight?.key}` : m.id}
        memo={m}
        title={list.titleOf(m)}
        notes={list.notesOf(m)}
        now={now}
        highlighted={lit}
        detailsOpen={list.detailsId === m.id}
        inputRef={list.bindInput(m.id)}
        onTitleChange={(text) => list.editTitle(m.id, text)}
        onTitleKeyDown={(e) => list.keyDown(m.id, e)}
        onTitleBlur={() => void list.commitTitle(m.id)}
        onToggleDone={() => void list.toggleDone(m)}
        onDetailsOpenChange={(open) => list.openDetails(open ? m.id : null)}
        onDetailsClose={() => list.closeDetails(m.id)}
        onNotesChange={(text) => list.editNotes(m.id, text)}
        onRemindChange={(remindAt) => void list.setRemindAt(m, remindAt)}
        onOpenAssignment={a ? () => list.openAssignment(a) : undefined}
        onDelete={() => void list.remove(m)}
      />
    )
  }

  const empty = rows.length + done.length === 0

  return (
    <div className={styles.page}>
      {list.error && (
        <Alert
          type="error"
          showIcon
          title={`读取备忘录失败：${list.error}`}
          action={<Button size="small" onClick={() => void list.reload()}>重试</Button>}
        />
      )}
      {!list.loaded ? (
        <div className={styles.loading}>
          <Spin />
        </div>
      ) : (
        <>
          <div className={styles.count}>
            <span className={styles.countMain}>{list.openCount ? `${list.openCount} 条备忘` : empty ? '还没有备忘' : '都完成了'}</span>
            <span className={styles.countSub}>只存在这台电脑上，不会提交到作业库</span>
          </div>
          <MemoChecklist
            label="备忘"
            newLine={{
              value: list.newDraft,
              inputRef: list.bindInput(NEW_LINE),
              onChange: list.editNew,
              onKeyDown: (e) => list.keyDown(NEW_LINE, e),
              onBlur: () => void list.commitNew()
            }}
          >
            {rows.map(row)}
          </MemoChecklist>
          {empty && <p className={styles.hint}>直接打字，按回车记下一条，比如「周五前问助教实验数据」。点一条右边的 ⓘ 可以写备注、设个时间到点提醒你。</p>}
          {done.length > 0 && (
            <>
              <button type="button" className={styles.doneToggle} aria-expanded={list.showDone} onClick={list.toggleShowDone}>
                {list.showDone ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
                已完成（{done.length}）
              </button>
              {list.showDone && <MemoChecklist label="已完成的备忘">{done.map(row)}</MemoChecklist>}
            </>
          )}
        </>
      )}
    </div>
  )
}
