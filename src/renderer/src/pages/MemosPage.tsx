import { useEffect, useRef } from 'react'
import { Alert, Button, Spin, Switch } from 'antd'
import type { Memo } from '@shared/types'
import MemoChecklist from '../components/memos/MemoChecklist'
import MemoImagePreview from '../components/memos/MemoImagePreview'
import MemoRow, { memoDomId } from '../components/memos/MemoRow'
import MemoSortDialog from '../components/memos/MemoSortDialog'
import { NEW_LINE, useMemoChecklist } from '../hooks/useMemoChecklist'
import { useReorderMotion } from '../hooks/useReorderMotion'
import { IconChevronDown, IconChevronRight } from '../ui/icons'
import { useNow } from '../ui/useNow'
import HelpHint from '../components/guide/HelpHint'
import styles from '../components/memos/Memos.module.css'

export default function MemosPage(): React.JSX.Element {
  const pageRef = useRef<HTMLDivElement>(null)
  const motion = useReorderMotion(pageRef)
  const list = useMemoChecklist({ beforeReorder: motion.capture })
  const now = useNow()
  const { rows, tail, done, highlight, preview } = list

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
        images={list.imagesOf(m)}
        dropping={list.dropId === m.id}
        dropHandlers={list.dropHandlers(m.id)}
        inputRef={list.bindInput(m.id)}
        checkRef={list.bindCheck(m.id)}
        onTitleChange={(text) => list.editTitle(m.id, text)}
        onTitleKeyDown={(e) => list.keyDown(m.id, e)}
        onTitleBlur={() => void list.commitTitle(m.id)}
        onTitlePaste={(e) => list.pasteTitle(m.id, e)}
        onToggleDone={() => void list.toggleDone(m)}
        onOpenImage={(name) => list.openImage(m.id, name)}
        onAddImage={() => void list.pickImages(m.id)}
        onDetailsOpenChange={(open) => list.openDetails(open ? m.id : null)}
        onDetailsClose={() => list.closeDetails(m.id)}
        onNotesChange={(text) => list.editNotes(m.id, text)}
        onRemindChange={(remindAt) => void list.setRemindAt(m, remindAt)}
        onOpenAssignment={a ? () => list.openAssignment(a) : undefined}
        onDelete={() => void list.remove(m)}
      />
    )
  }

  const empty = rows.length + tail.length + done.length === 0

  return (
    <div ref={pageRef} className={styles.page}>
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
            <label className={styles.sortSwitch} htmlFor="memo-auto-sort">
              <Switch id="memo-auto-sort" size="small" checked={list.autoSort} onChange={(on) => void list.setAutoSort(on)} />
              完成的自动排到最下面
            </label>
            <HelpHint id="memoSort" placement="bottom" />
          </div>
          <MemoChecklist
            label="备忘"
            newLine={{
              value: list.newDraft,
              inputRef: list.bindInput(NEW_LINE),
              onChange: list.editNew,
              onKeyDown: (e) => list.keyDown(NEW_LINE, e),
              onBlur: () => void list.commitNew(),
              onPaste: list.pasteNew,
              dropHandlers: list.dropNewHandlers
            }}
            after={tail.length ? { label: '已完成的备忘', children: tail.map(row) } : undefined}
          >
            {rows.map(row)}
          </MemoChecklist>
          {empty && (
            <p className={styles.hint}>
              直接打字，按回车记下一条，比如「周五前问助教实验数据」。点一条右边的 ⓘ 可以写备注、设个时间到点提醒你；图片可以直接粘贴到标题里，或者拖到那一条上。
            </p>
          )}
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
      <MemoSortDialog open={list.sortAskOpen} onChoose={list.chooseSort} onDismiss={() => list.chooseSort(null)} afterClose={list.sortAskGone} />
      <MemoImagePreview
        image={preview && { url: preview.url, title: preview.memo.title, index: preview.index, count: preview.count }}
        onClose={list.closeImage}
        onDelete={() => preview && void list.deleteImage(preview.memo.id, preview.name)}
      />
    </div>
  )
}
