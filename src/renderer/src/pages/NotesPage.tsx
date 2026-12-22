import { useEffect, useRef, useState } from 'react'
import { Button, Spin } from 'antd'
import type { NotesFolder } from '@shared/types'
import NotesEmpty from '../components/notes/NotesEmpty'
import NotesHeader from '../components/notes/NotesHeader'
import NotesMissing from '../components/notes/NotesMissing'
import EditorTabs from '../components/workspace/EditorTabs'
import FileTree, { CollapsedFiles } from '../components/workspace/FileTree'
import MoveConflictModal from '../components/workspace/MoveConflictModal'
import NewFileModal from '../components/workspace/NewFileModal'
import PasteMathConfirm from '../components/workspace/PasteMathConfirm'
import ResizeHandle from '../components/workspace/ResizeHandle'
import styles from '../components/workspace/WorkspaceLayout.module.css'
import own from '../components/notes/Notes.module.css'
import { findNode } from '../hooks/fileKind'
import { useNotes, useNotesFolder } from '../hooks/useNotes'
import { useOpenMotion } from '../hooks/useOpenMotion'
import { usePasteMathPrompt } from '../hooks/usePasteMathPrompt'
import { cx } from '../ui/format'

// 路由 /notes：自己的笔记（这台电脑上的一个文件夹，和课程、作业无关）
export default function NotesPage(): React.JSX.Element {
  const notes = useNotesFolder()
  const { folder } = notes
  // 这次打开页面后用过的文件夹：中途不见了（移动硬盘拔了），标签、没存的字都留着，上面盖一层说明
  const opened = useRef<string | null>(null)
  if (folder && !folder.missing) opened.current = folder.id
  if (!folder)
    return notes.error ? (
      <div className={styles.missing} role="alert">
        <span className={styles.missingTitle}>打不开笔记</span>
        <span>{notes.error}</span>
        <Button onClick={notes.reload}>重试</Button>
      </div>
    ) : (
      <Spin className={styles.loading} />
    )
  if (folder.missing && opened.current !== folder.id)
    return <NotesMissing folder={folder} busy={notes.changing} onRetry={() => void notes.retry()} onPick={() => void notes.pick()} onReset={() => void notes.reset()} />
  // 换了文件夹整体重建，标签、选择等状态不串到另一个文件夹
  return <Notes key={folder.id} folder={folder} changing={notes.changing} onRetry={() => void notes.retry()} onSaveFailed={notes.reload} onPick={notes.pick} onReset={notes.reset} />
}

/** 文件栏的宽度和收起状态、编辑区分成两栏时左边那栏占多宽（0–1），记在本机 */
interface Layout {
  leftW: number
  leftOpen: boolean
  splitRatio: number
}
const LAYOUT_KEY = 'ss.notes.layout'
const DEFAULT_LAYOUT: Layout = { leftW: 244, leftOpen: true, splitRatio: 0.5 }
/** 文件栏最宽：窗口最窄（1024）时编辑区照样放得下两栏 */
const LEFT_MAX = 380

function loadLayout(): Layout {
  try {
    return { ...DEFAULT_LAYOUT, ...(JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') as Partial<Layout>) }
  } catch {
    return DEFAULT_LAYOUT
  }
}

type ChangeFolder = ReturnType<typeof useNotesFolder>['reset']

interface NotesProps {
  folder: NotesFolder
  changing: boolean
  onRetry(): void
  /** 自动保存没成功：看看文件夹还在不在 */
  onSaveFailed(): void
  onPick: ChangeFolder
  onReset: ChangeFolder
}

function Notes({ folder, changing, onRetry, onSaveFailed, onPick, onReset }: NotesProps): React.JSX.Element {
  const notes = useNotes(folder, onSaveFailed)
  const { tree, tabs, mover, fileUndo } = notes
  const [layout, setLayout] = useState<Layout>(loadLayout)
  const left = useOpenMotion(layout.leftOpen)
  const missing = useOpenMotion(folder.missing)
  // 粘贴的 AI 回答里有公式时问要不要转换
  const pasteMath = usePasteMathPrompt()

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout))
    } catch {
      // 存不了就算了，只影响下次打开时的栏宽
    }
  }, [layout])
  const patchLayout = (p: Partial<Layout>): void => setLayout((l) => ({ ...l, ...p }))

  // 收起 / 展开时焦点在文件栏里：等换好（收起要等动画放完、窄条挂上）后把焦点放到对面的按钮上
  const leftSlot = useRef<HTMLDivElement>(null)
  const refocus = useRef(false)
  const setLeftOpen = (open: boolean): void => {
    refocus.current = !!leftSlot.current?.contains(document.activeElement)
    patchLayout({ leftOpen: open })
  }
  useEffect(() => {
    if (!refocus.current) return
    const slot = leftSlot.current
    const btn = slot?.querySelector<HTMLElement>(`button[aria-label="${layout.leftOpen ? '收起文件栏' : '展开文件栏'}"]`)
    if (!slot || !btn) return
    refocus.current = false
    // 这期间用户已经把焦点放到别处了就不动
    const now = document.activeElement
    if (!now || now === document.body || slot.contains(now)) btn.focus()
  })

  const newNote = (): void => tree.openCreate('file')
  const dialog = tree.dialog
  const pick = (): void => void onPick(tabs)
  const reset = (): void => void onReset(tabs)
  return (
    <div className={cx(styles.page, own.host)} inert={changing}>
      <NotesHeader folder={folder} onOpenFolder={notes.openFolder} onPick={pick} onReset={reset} />
      <div className={cx(styles.cols, left.moving && styles.colsMoving)} inert={folder.missing}>
        <div
          ref={leftSlot}
          className={cx(styles.slot, styles.slotLeft, !layout.leftOpen && styles.slotCollapsed, left.moving && styles.moving)}
          style={layout.leftOpen ? { width: layout.leftW } : undefined}
          data-panel="files"
          onTransitionEnd={left.onTransitionEnd}
        >
          {left.shown ? (
            <div className={styles.left} style={{ width: layout.leftW }} inert={left.moving && !layout.leftOpen}>
              <FileTree
                dir=""
                notes={folder.name}
                root={tree.root}
                loading={tree.loading}
                error={tree.error}
                selectedPath={tree.selected?.path ?? null}
                activePath={tabs.active}
                expandedKeys={tree.expanded}
                onExpand={tree.setExpanded}
                onClick={notes.openFile}
                onOpenRight={notes.openRight}
                canOpenRight={tabs.canOpenRight}
                onNewFile={newNote}
                onNewFolder={() => tree.openCreate('dir')}
                onCreateIn={(d, type) => tree.openCreate(type, d)}
                onRefresh={notes.refreshFiles}
                refreshing={tree.refreshing}
                onCollapse={() => setLeftOpen(false)}
                onRename={tree.openRename}
                onDelete={(n) => fileUndo.wait(tree.trash(n))}
                onReveal={(n) => tree.reveal(n.path)}
                onOpenExternal={(n) => tree.openExternal(n.path)}
                onDropFiles={(d, files) => fileUndo.wait(tree.importFiles(d, files))}
                onPaste={(d, files) => fileUndo.wait(tree.paste(d, files))}
                importing={tree.importing}
                multiSelected={tree.selection.paths}
                onSelectRows={tree.selectRows}
                onClearSelection={tree.clearSelection}
                onMove={(items, d) => fileUndo.wait(mover.move(items, d))}
                onDeleteMany={(paths) => fileUndo.wait(tree.trashMany(paths))}
                landing={tree.landing}
                leaving={tree.leaving}
                onUndo={() => void fileUndo.undo()}
                onRedo={() => void fileUndo.redo()}
              />
            </div>
          ) : (
            <div className={cx(styles.strip, styles.stripLeft)}>
              <CollapsedFiles onOpen={() => setLeftOpen(true)} />
            </div>
          )}
        </div>
        {left.shown && (
          <ResizeHandle label="拖动调整文件栏宽度" side="left" value={layout.leftW} min={180} max={LEFT_MAX} onChange={(w) => patchLayout({ leftW: w })} />
        )}

        <div className={styles.center}>
          <EditorTabs
            courseId={folder.id}
            dir=""
            autosave
            empty={tree.root && tabs.restored ? <NotesEmpty folder={folder} first={notes.empty} onNew={newNote} /> : false}
            tabs={tabs.tabs}
            active={tabs.active}
            actives={tabs.actives}
            focused={tabs.focused}
            onFocusGroup={tabs.focusGroup}
            onActivate={tabs.setActive}
            onClose={(p) => void tabs.close(p)}
            onCloseOthers={(p) => void tabs.closeOthers(p)}
            onMove={tabs.move}
            onMoveToGroup={tabs.moveToGroup}
            canOpenRight={tabs.canOpenRight}
            splitRatio={layout.splitRatio}
            onSplitRatio={(r) => patchLayout({ splitRatio: r })}
            onChange={tabs.change}
            onEdited={tabs.markEdited}
            onSave={() => void tabs.save()}
            onOpenExternal={tree.openExternal}
            onReveal={tree.reveal}
            onOpenFile={notes.openLinked}
            onOpenDropped={notes.openDropped}
            registerGetter={tabs.registerGetter}
            onFlush={tabs.flush}
            uploadImage={tabs.uploadImage}
            sizeOf={(p) => findNode(tree.root, p)?.size}
            positionOf={tabs.positionOf}
            onPosition={tabs.savePosition}
          />
        </div>
      </div>

      {missing.shown && (
        <div className={cx(own.over, !folder.missing && own.overOut)} inert={!folder.missing} onTransitionEnd={missing.onTransitionEnd}>
          <NotesMissing folder={folder} busy={changing} onRetry={onRetry} onPick={pick} onReset={reset} />
        </div>
      )}

      {dialog && (
        <NewFileModal
          title={dialog.mode === 'rename' ? '重命名' : dialog.mode === 'file' ? '新建笔记' : '新建文件夹'}
          hint={dialog.mode === 'rename' ? undefined : `位置：${dialog.parent || folder.name}/`}
          initialName={dialog.mode === 'rename' ? dialog.node.name : ''}
          placeholder={dialog.mode === 'file' ? '例如 线性代数' : dialog.mode === 'dir' ? '例如 数学' : undefined}
          busy={tree.dialogBusy}
          onOk={(name) => void tree.submitDialog(name)}
          onCancel={tree.closeDialog}
        />
      )}
      <MoveConflictModal ask={mover.ask} onAnswer={mover.answer} />
      <PasteMathConfirm
        open={pasteMath.open}
        request={pasteMath.request}
        remember={pasteMath.remember}
        onRemember={pasteMath.setRemember}
        onChoose={pasteMath.choose}
        onCancel={pasteMath.cancel}
      />
    </div>
  )
}
