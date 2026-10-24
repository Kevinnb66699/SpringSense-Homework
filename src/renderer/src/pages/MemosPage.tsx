import { useEffect } from 'react'
import { Alert, Button, Spin } from 'antd'
import type { Memo } from '@shared/types'
import Btn from '../components/courses/Btn'
import { IconPlus } from '../components/courses/icons'
import MemoCard, { memoDomId } from '../components/memos/MemoCard'
import MemoEditModal from '../components/memos/MemoEditModal'
import { useMemoBoard } from '../hooks/useMemoBoard'
import { IconChevronDown, IconChevronRight, IconNote } from '../ui/icons'
import { useNow } from '../ui/useNow'
import styles from '../components/memos/Memos.module.css'

export default function MemosPage(): React.JSX.Element {
  const board = useMemoBoard()
  const now = useNow()
  const { active, done, highlight } = board

  // 点了备忘提醒：滚动到那条（在已完成里的和展开同时生效）
  useEffect(() => {
    if (highlight) document.getElementById(memoDomId(highlight.id))?.scrollIntoView({ block: 'center' })
  }, [highlight?.key])

  const card = (m: Memo): React.JSX.Element => {
    const a = board.assignmentOf(m)
    const lit = highlight?.id === m.id
    return (
      <MemoCard
        // 同一条再点一次提醒：重新挂载，描边再闪一下
        key={lit ? `${m.id}:${highlight?.key}` : m.id}
        memo={m}
        now={now}
        highlighted={lit}
        onOpenAssignment={a ? () => board.openAssignment(a) : undefined}
        onToggleDone={() => void board.toggleDone(m)}
        onEdit={() => board.startEdit(m)}
        onDelete={() => void board.remove(m)}
      />
    )
  }

  const newButton = (
    <Btn variant="primary" size="lg" className={styles.newBtn} icon={<IconPlus size={16} />} onClick={board.startCreate}>
      新建备忘
    </Btn>
  )

  return (
    <div className={styles.page}>
      {board.error && (
        <Alert
          type="error"
          showIcon
          title={`读取备忘录失败：${board.error}`}
          action={<Button size="small" onClick={() => void board.reload()}>重试</Button>}
        />
      )}
      {!board.loaded ? (
        <div className={styles.loading}>
          <Spin />
        </div>
      ) : active.length + done.length === 0 ? (
        <div className={styles.empty}>
          <span className={styles.emptyArt} aria-hidden="true">
            <IconNote size={28} />
          </span>
          <span className={styles.emptyTitle}>还没有备忘</span>
          <span className={styles.emptyText}>记下要做的事，比如「周五前问助教实验数据」，可以设个时间到点提醒你。备忘只存在这台电脑上。</span>
          {newButton}
        </div>
      ) : (
        <>
          <div className={styles.bar}>
            <div className={styles.count}>
              <span className={styles.countMain}>{active.length} 条备忘</span>
              <span className={styles.countSub}>{done.length ? `另有 ${done.length} 条已完成 · ` : ''}只存在这台电脑上，不会提交到作业库</span>
            </div>
            {newButton}
          </div>
          {active.length ? <div className={styles.list}>{active.map(card)}</div> : <p className={styles.allDone}>都完成了，没有要做的事。</p>}
          {done.length > 0 && (
            <>
              <button type="button" className={styles.doneToggle} aria-expanded={board.showDone} onClick={board.toggleShowDone}>
                {board.showDone ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
                已完成（{done.length}）
              </button>
              {board.showDone && <div className={styles.list}>{done.map(card)}</div>}
            </>
          )}
        </>
      )}
      {board.editing && <MemoEditModal memo={board.editing === 'new' ? null : board.editing} now={now} onOk={board.save} onCancel={board.closeEditor} />}
    </div>
  )
}
