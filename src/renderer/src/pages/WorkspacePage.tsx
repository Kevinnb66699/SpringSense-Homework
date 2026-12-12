import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { Button, Spin } from 'antd'
import { MANUAL_NO_AI_CHECK } from '@shared/manualAssignments'
import type { ChangedFile, CommitInfo } from '@shared/types'
import AiCheckPanel from '../components/workspace/AiCheckPanel'
import AiFixSection from '../components/workspace/AiFixSection'
import EditorTabs from '../components/workspace/EditorTabs'
import { isMod } from '../components/workspace/editorKeys'
import FileHistoryModal from '../components/workspace/FileHistoryModal'
import FileTree, { CollapsedFiles } from '../components/workspace/FileTree'
import MoveConflictModal from '../components/workspace/MoveConflictModal'
import NewFileModal from '../components/workspace/NewFileModal'
import ResizeHandle from '../components/workspace/ResizeHandle'
import PasteMathConfirm from '../components/workspace/PasteMathConfirm'
import RevertConfirm from '../components/workspace/RevertConfirm'
import SidePanel, { CollapsedSide, type SideTab } from '../components/workspace/SidePanel'
import TerminalPanel from '../components/workspace/TerminalPanel'
import WorkspaceHeader, { ConflictBanner } from '../components/workspace/WorkspaceHeader'
import { findNode } from '../hooks/fileKind'
import { useAssignmentWeb } from '../hooks/useAssignmentWeb'
import { useOpenMotion } from '../hooks/useOpenMotion'
import { usePasteMathPrompt } from '../hooks/usePasteMathPrompt'
import { terminalSupported, useTerminal } from '../hooks/useTerminal'
import { useWorkspace } from '../hooks/useWorkspace'
import { ApiError } from '../lib/api'
import { openErrorDetail, useFeedback } from '../lib/feedback'
import { useCourses } from '../store/courses'
import { useSettings } from '../store/settings'
import HistoryTimeline from '../ui/HistoryTimeline'
import SubmitPanel, { type SubmitPhase } from '../ui/SubmitPanel'
import { cx } from '../ui/format'
import styles from '../components/workspace/WorkspaceLayout.module.css'

// 路由 /assignment/:courseId/:dir（react-router 已对参数做过 URL 解码）；state.openPath：进来后打开这个文件（课程卡片上点了某个改动的文件）
export default function WorkspacePage(): React.JSX.Element {
  const { courseId = '', dir = '' } = useParams()
  const openPath = (useLocation().state as { openPath?: string } | null)?.openPath
  // 换作业时整体重建，标签、选择等状态不串到另一个作业
  return <Workspace key={`${courseId}/${dir}`} courseId={courseId} dir={dir} openPath={openPath} />
}

/** 三栏的宽度和收起状态、终端面板的高度、编辑区分成两栏时左边那栏占多宽（0–1），记在本机（换作业、重启后保持） */
interface Layout {
  leftW: number
  rightW: number
  leftOpen: boolean
  rightOpen: boolean
  termH: number
  splitRatio: number
}
const LAYOUT_KEY = 'ss.workspace.layout'
const DEFAULT_LAYOUT: Layout = { leftW: 244, rightW: 340, leftOpen: true, rightOpen: true, termH: 240, splitRatio: 0.5 }

/** 编辑区分成两栏时至少要这么宽（每栏 280，中间 1px 的线）：不够时先收起右栏，还不够再收起文件栏 */
const SPLIT_MIN_WIDTH = 561
/** 收起后的窄条宽（40 + 边线 1），拖动条也没了 */
const STRIP_W = 41
/** 「编辑区太窄，收起了右栏」只提示一次（记在本机） */
const SPLIT_TIP_KEY = 'ss.workspace.splitTip'

/** 打开过终端面板的作业（这次运行期间）：回到这个作业时面板还开着。不记在本机：每个作业都开着的话，打开一个作业就会多一个在后台跑的 shell */
const terminalOpenFor = new Set<string>()

function loadLayout(): Layout {
  try {
    return { ...DEFAULT_LAYOUT, ...(JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') as Partial<Layout>) }
  } catch {
    return DEFAULT_LAYOUT
  }
}

const REVERTS_RE = /This reverts commit ([0-9a-f]{7,40})/

/** 收起 / 展开文件栏、右栏时焦点在那一栏里：换成窄条 / 栏之后焦点放到这个按钮上（[收起后, 展开后]） */
const PANEL_BUTTONS = { left: ['展开文件栏', '收起文件栏'], right: ['展开右栏', '收起右栏'] } as const

/** 焦点在哪（编辑器里还有光标位置） */
interface FocusSpot {
  el: HTMLElement
  range: Range | null
}
function focusSpot(): FocusSpot | null {
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || el === document.body) return null
  const sel = window.getSelection()
  return { el, range: sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null }
}
/** 焦点放回去：编辑器（contenteditable）光标也放回原来的位置。元素已经不在了返回 false */
function restoreFocus(spot: FocusSpot | null): boolean {
  if (!spot?.el.isConnected) return false
  spot.el.focus({ preventScroll: true })
  if (spot.range && spot.el.isContentEditable && spot.el.contains(spot.range.startContainer)) {
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(spot.range)
  }
  return document.activeElement === spot.el
}

function Workspace({ courseId, dir, openPath }: { courseId: string; dir: string; openPath?: string }): React.JSX.Element {
  const navigate = useNavigate()
  const ws = useWorkspace(courseId, dir, openPath)
  const { tree, tabs, submit, history, fileHistory, check, fix } = ws
  const feedback = useFeedback()
  const status = useCourses((s) => s.statuses.find((x) => x.course.id === courseId))
  const login = useSettings((s) => s.view?.github.login ?? null)
  const web = useAssignmentWeb(courseId, dir)
  const [side, setSide] = useState<SideTab>('submit')
  const [layout, setLayout] = useState<Layout>(loadLayout)
  // 左右栏、终端面板的展开 / 收起动画
  const left = useOpenMotion(layout.leftOpen)
  const right = useOpenMotion(layout.rightOpen)
  const termKey = `${courseId}/${dir}`
  const canTerminal = terminalSupported()
  // 左右栏动画中途终端不跟着重排，放完再排一次
  const term = useTerminal(termKey, left.moving || right.moving)
  const [termOpen, setTermOpen] = useState(() => canTerminal && terminalOpenFor.has(termKey))
  const termMotion = useOpenMotion(termOpen)
  const termSlot = useRef<HTMLDivElement>(null)
  /** 打开终端前焦点在哪：在终端里收起时放回去（⌘J 打开、再 ⌘J 收起后接着在编辑器里打字） */
  const termReturn = useRef<FocusSpot | null>(null)
  const toggleTerminal = (): void => {
    const next = !termOpen
    if (next) terminalOpenFor.add(termKey)
    else terminalOpenFor.delete(termKey)
    setTermOpen(next)
    if (next) {
      termReturn.current = focusSpot()
      // 打开后光标放进终端（xterm 在面板挂上时才创建）
      setTimeout(() => term.focus(), 50)
    } else if (termSlot.current?.contains(document.activeElement)) {
      // 焦点在终端里：放回打开前的地方，那里没了就放到顶栏的「终端」按钮上（不然面板拿掉后掉到 body）
      if (!restoreFocus(termReturn.current)) document.querySelector<HTMLElement>('button[aria-label="终端"][aria-pressed]')?.focus()
    }
  }
  // 终端面板的高度不超过窗口能放下的（窗口变小、换到小屏幕时，编辑区不会被挤没）
  const [winH, setWinH] = useState(() => window.innerHeight)
  useEffect(() => {
    const onResize = (): void => setWinH(window.innerHeight)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const termMax = Math.max(160, winH - 240)
  const termH = Math.min(layout.termH, termMax)
  const toggleRef = useRef(toggleTerminal)
  toggleRef.current = toggleTerminal
  // ⌘J（Windows 上 Ctrl+J）、⌃`（和 VS Code 一样）开关终端，终端外面 ⌃J 也行。在捕获阶段最先处理，焦点在哪都一样：
  // 不再往下传给编辑器（Vditor 的 ⌘J 是任务列表，已经去掉了）、终端。
  // 终端里的 ⌃J 是给 shell / 里面的程序的（换行、fzf 和 vim 往下…），和终端里的 Ctrl+S 一样不拦；开着对话框时不管（不然终端在对话框后面开关、焦点被抢走）。
  // 焦点在 PDF 预览（iframe）里时按键到不了这里，先点一下别处
  useEffect(() => {
    if (!canTerminal) return
    const onKey = (e: KeyboardEvent): void => {
      const ctrlOnly = e.ctrlKey && !e.metaKey
      const target = e.target instanceof Element ? e.target : null
      const ctrlJ = ctrlOnly && !target?.closest('.xterm')
      const hit = !e.altKey && !e.shiftKey && (e.code === 'KeyJ' ? isMod(e) || ctrlJ : e.code === 'Backquote' && ctrlOnly)
      if (!hit || target?.closest('[role="dialog"], .ant-modal-wrap')) return
      e.preventDefault()
      e.stopPropagation()
      // 按住不放时只开关一次
      if (!e.repeat) toggleRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [canTerminal])
  const [revertTarget, setRevertTarget] = useState<CommitInfo | null>(null)
  // 粘贴的 AI 回答里有公式时问要不要转换（两种编辑模式、表格格子里粘贴都用这一个弹窗）
  const pasteMath = usePasteMathPrompt()
  // 提交中显示的文件（点「提交并推送」时的勾选）
  const [runningFiles, setRunningFiles] = useState<ChangedFile[] | null>(null)
  const back = (): void => void navigate('/')

  // 打开「AI 检查」时读一遍会发送的内容（你自己添加的作业不能 AI 检查，不读）
  const loadCheckPreview = check.loadPreview
  const noCheck = !!ws.info?.manualId
  useEffect(() => {
    if (side === 'check' && !noCheck) void loadCheckPreview()
  }, [side, loadCheckPreview, noCheck])

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout))
    } catch {
      // 存不了就算了，只影响下次打开时的栏宽
    }
  }, [layout])
  const patchLayout = (p: Partial<Layout>): void => setLayout((l) => ({ ...l, ...p }))
  const leftSlot = useRef<HTMLDivElement>(null)
  const rightSlot = useRef<HTMLDivElement>(null)
  /** 收起 / 展开时焦点在那一栏里：等换好（收起要等动画放完、窄条挂上）后把焦点放到对面的按钮上 */
  const panelFocus = useRef<'left' | 'right' | null>(null)
  const setPanelOpen = (side: 'left' | 'right', open: boolean): void => {
    if ((side === 'left' ? leftSlot : rightSlot).current?.contains(document.activeElement)) panelFocus.current = side
    patchLayout(side === 'left' ? { leftOpen: open } : { rightOpen: open })
  }
  useEffect(() => {
    const side = panelFocus.current
    if (!side) return
    const slot = (side === 'left' ? leftSlot : rightSlot).current
    const label = PANEL_BUTTONS[side][Number(side === 'left' ? layout.leftOpen : layout.rightOpen)]
    const btn = slot?.querySelector<HTMLElement>(`button[aria-label="${label}"]`)
    if (!slot || !btn) return
    panelFocus.current = null
    // 这期间用户已经把焦点放到别处了就不动
    const now = document.activeElement
    if (!now || now === document.body || slot.contains(now)) btn.focus()
  })

  // 编辑区分成两栏时放不下（比如 1024 宽的窗口、两边的栏都开着时编辑区只有三百多 px）：先收起右栏（提交 / AI 检查），还不够再收起文件栏，
  // 有动画；第一次时提示一下。只在刚分栏时（不算进来时恢复的分栏）
  const editorRef = useRef<HTMLDivElement>(null)
  const wasSplit = useRef<boolean | null>(null)
  useEffect(() => {
    if (!tabs.restored) return
    const before = wasSplit.current
    wasSplit.current = tabs.split
    const width = editorRef.current?.clientWidth
    if (before !== false || !tabs.split || width === undefined || width >= SPLIT_MIN_WIDTH) return
    const closeRight = layout.rightOpen
    const closeLeft = layout.leftOpen && width + (closeRight ? layout.rightW - STRIP_W : 0) < SPLIT_MIN_WIDTH
    if (!closeRight && !closeLeft) return
    if (closeRight) setPanelOpen('right', false)
    if (closeLeft) setPanelOpen('left', false)
    try {
      if (localStorage.getItem(SPLIT_TIP_KEY)) return
      localStorage.setItem(SPLIT_TIP_KEY, '1')
    } catch {
      // 记不下来就每次都提示
    }
    feedback.warning(`编辑区太窄，放不下两栏：先把${closeRight && closeLeft ? '右栏和文件栏' : closeRight ? '右栏' : '文件栏'}收起来了，点窄条可以再展开`)
  }, [tabs.split, tabs.restored])

  const result = submit.result
  const lastPushError = submit.lastPushError?.message ?? null

  if (!ws.info) {
    return ws.infoLoading ? (
      <Spin className={styles.loading} />
    ) : (
      <div className={styles.missing}>
        <span className={styles.missingTitle}>找不到这个作业</span>
        <span>课程可能已被移除，或这个文件夹已不在课程库中。</span>
        <Button onClick={back}>返回看板</Button>
      </div>
    )
  }
  const info = ws.info

  // ---- 提交面板 ----
  const files = submit.items.map((i) => i.file)
  const selected = submit.items.filter((i) => i.checked).map((i) => i.file.path)
  const changeCount = submit.items.filter((i) => i.file.inAssignment).length
  const phase: SubmitPhase = submit.submitting
    ? 'running'
    : result && !result.conflict && (result.committed || result.pushed || result.pushError)
      ? result.pushed
        ? 'success'
        : 'failed'
      : 'idle'
  // 我的提交还没推送（合并进来、还没推送的老师的提交不算，它们会在下次推送时一起上传）
  // 这个作业自己有没推送的提交；这门课别处的没推送的提交也显示提示（「重试推送」会一起上传），只是不说是这个作业的
  const hereUnpushed = info.status === 'unpushed'
  const courseUnpushed = status?.myUnpushedCommits ?? 0
  const mine = history.commits.filter((c) => c.isMine && !c.isMerge)
  const latestMine = mine[0]
  // 推送成功后「在 GitHub 上查看」这个作业文件夹；sha 打开这次提交（只重试推送时没有新提交）
  const folderUrl = web.folderUrl
  const commitUrl = web.commitUrl(result?.commit)
  // 「查看详情」：推送失败的原因 + git 原始输出（技术详情）+ 重试推送
  const pushErr = submit.lastPushError
  const showPushDetail = pushErr
    ? () =>
        openErrorDetail(new ApiError(`${pushErr.message}。改动已经提交在这台电脑上，不会丢，但老师还看不到；处理好之后点「重试推送」就行。`, pushErr.detail), `推送失败：${pushErr.message}`, {
          courseId,
          courseName: info.courseName,
          context: `${info.courseName} · ${dir}`,
          retry: { label: '重试推送', onClick: submit.push }
        })
    : undefined

  const submitPanel = (
    <SubmitPanel
      dir={dir}
      files={files}
      selected={selected}
      outsideCount={submit.outsideCount}
      showOutside={submit.showOutside}
      message={submit.message}
      messageHint={ws.inConflict ? '解决冲突后才能提交' : submit.messageAuto && selected.length ? '已根据改动自动填写，可以修改' : undefined}
      repoLabel={status ? `${status.course.owner}/${status.course.repo}` : undefined}
      loading={submit.loading}
      error={submit.error}
      inConflict={ws.inConflict}
      unpushedCount={hereUnpushed || courseUnpushed > 0 ? Math.max(courseUnpushed, 1) : 0}
      unpushedElsewhere={!hereUnpushed}
      lastPushError={lastPushError}
      phase={phase}
      step={submit.step}
      resultSha={result?.commit?.slice(0, 7) ?? null}
      pushError={result?.pushError ?? null}
      pushing={submit.pushing}
      runningFiles={runningFiles ?? undefined}
      emptyText={hereUnpushed || phase === 'failed' ? '改动已经提交了，但还只在这台电脑上；推送成功后老师才能看到' : undefined}
      lastCommit={!hereUnpushed && latestMine ? { date: latestMine.date, pushed: latestMine.pushed } : null}
      onToggle={submit.toggle}
      onToggleAll={submit.toggleAll}
      onShowOutsideChange={submit.setShowOutside}
      onMessageChange={submit.setMessage}
      onSubmit={() => {
        setRunningFiles(submit.items.filter((i) => i.checked).map((i) => i.file))
        void submit.submit()
      }}
      onPush={() => void submit.push()}
      onDiscard={(f) => void submit.discard(f, { confirmed: true })}
      onDismissResult={submit.clearResult}
      onShowDetail={showPushDetail}
      onOpenWeb={folderUrl ? () => web.open(folderUrl) : undefined}
      onOpenCommit={commitUrl ? () => web.open(commitUrl) : undefined}
      onAiCheck={
        noCheck
          ? undefined
          : () => {
              setSide('check')
              void check.quickStart()
            }
      }
    />
  )

  const fixError = fix.error
  const fixSection = (
    <AiFixSection
      dir={dir}
      canStart={fix.canStart}
      needsConsent={fix.needsConsent}
      provider={fix.provider}
      running={fix.running}
      error={fixError?.message ?? null}
      onShowErrorDetail={
        fixError?.detail
          ? () => openErrorDetail(fixError, 'AI 一键订正没有完成', { courseId, courseName: info.courseName, context: `${info.courseName} · ${dir}` })
          : undefined
      }
      result={fix.result}
      groups={fix.groups}
      counts={fix.counts}
      onStart={(consent) => void fix.start(consent)}
      onCancel={fix.cancel}
      onEdit={fix.edit}
      onApply={(id) => void fix.apply(id)}
      onSkip={fix.skip}
      onOpenFile={(path) => void tabs.open(path)}
    />
  )
  const checkError = check.error
  const checkPanel = (
    <AiCheckPanel
      dir={dir}
      preview={check.preview}
      list={check.list}
      previewLoading={check.previewLoading}
      previewError={check.previewError}
      running={check.running}
      result={check.result}
      error={checkError?.message ?? null}
      onStart={(consent) => void check.start(consent)}
      onCancel={check.cancel}
      onFileChecked={(path, include) => void check.setFile(path, include)}
      onFolderChecked={(prefix, include) => void check.setFolder(prefix, include)}
      onOpenFile={(path) => void tabs.open(path)}
      onConfigureAi={() => void navigate('/settings')}
      unavailable={noCheck ? MANUAL_NO_AI_CHECK : undefined}
      fix={fixSection}
      busy={fix.running}
      onShowErrorDetail={
        checkError?.detail
          ? () => openErrorDetail(checkError, 'AI 检查没有完成', { courseId, courseName: info.courseName, context: `${info.courseName} · ${dir}` })
          : undefined
      }
    />
  )

  const revertedShas = history.commits.flatMap((c) => {
    const m = REVERTS_RE.exec(c.body)
    if (!m) return []
    const target = history.commits.find((x) => x.sha.startsWith(m[1]))
    return target ? [target.sha] : []
  })
  const historyPanel = (
    <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
      <HistoryTimeline
        commits={history.commits}
        courseId={courseId}
        myInitial={(login ?? '我').slice(0, 1).toUpperCase()}
        uncommittedCount={changeCount}
        onGoSubmit={() => setSide('submit')}
        revertedShas={revertedShas}
        reverting={history.reverting}
        loading={history.loading}
        error={history.error}
        onRevert={setRevertTarget}
      />
    </div>
  )

  const dialog = tree.dialog
  return (
    <div className={styles.page}>
      <WorkspaceHeader
        info={info}
        onBack={back}
        onReveal={ws.reveal}
        terminal={canTerminal ? { open: termOpen, onToggle: toggleTerminal } : undefined}
      />
      {ws.conflict && <ConflictBanner conflict={ws.conflict} courseId={courseId} onGoConflict={ws.goConflict} />}
      <div className={cx(styles.cols, (left.moving || right.moving || termMotion.moving) && styles.colsMoving)}>
        <div
          ref={leftSlot}
          className={cx(styles.slot, styles.slotLeft, !layout.leftOpen && styles.slotCollapsed, left.moving && styles.moving)}
          style={layout.leftOpen ? { width: layout.leftW } : undefined}
          data-panel="files"
          onTransitionEnd={left.onTransitionEnd}
        >
          {/* 正在收起的栏点不到、Tab 不进去（马上就拿掉了） */}
          {left.shown ? (
            <div className={styles.left} style={{ width: layout.leftW }} inert={left.moving && !layout.leftOpen}>
              <FileTree
                dir={dir}
                root={tree.root}
                loading={tree.loading}
                error={tree.error}
                selectedPath={tree.selected?.path ?? null}
                activePath={tabs.active}
                expandedKeys={tree.expanded}
                onExpand={tree.setExpanded}
                onClick={ws.openFile}
                onOpenRight={ws.openRight}
                canOpenRight={tabs.canOpenRight}
                onNewFile={() => tree.openCreate('file')}
                onNewFolder={() => tree.openCreate('dir')}
                onCreateIn={(d, type) => tree.openCreate(type, d)}
                onRefresh={ws.refreshFiles}
                refreshing={tree.refreshing}
                onCollapse={() => setPanelOpen('left', false)}
                onRename={tree.openRename}
                onDelete={(n) => ws.fileUndo.wait(tree.trash(n))}
                onHistory={(n) => fileHistory.open(n.path)}
                onReveal={(n) => tree.reveal(n.path)}
                onOpenExternal={(n) => tree.openExternal(n.path)}
                onIgnore={(n) => void tree.ignore(n)}
                onDropFiles={(d, files) => ws.fileUndo.wait(tree.importFiles(d, files))}
                onPaste={(d, files) => ws.fileUndo.wait(tree.paste(d, files))}
                importing={tree.importing}
                multiSelected={tree.selection.paths}
                onSelectRows={tree.selectRows}
                onClearSelection={tree.clearSelection}
                onMove={(items, d) => ws.fileUndo.wait(ws.mover.move(items, d))}
                onDeleteMany={(paths) => ws.fileUndo.wait(tree.trashMany(paths))}
                landing={tree.landing}
                leaving={tree.leaving}
                onUndo={() => void ws.fileUndo.undo()}
                onRedo={() => void ws.fileUndo.redo()}
              />
            </div>
          ) : (
            <div className={cx(styles.strip, styles.stripLeft)}>
              <CollapsedFiles onOpen={() => setPanelOpen('left', true)} />
            </div>
          )}
        </div>
        {left.shown && (
          <ResizeHandle label="拖动调整文件栏宽度" side="left" value={layout.leftW} min={180} max={420} onChange={(w) => patchLayout({ leftW: w })} />
        )}

        <div className={styles.center}>
          <div className={styles.centerStack}>
            <div ref={editorRef} className={styles.editorArea}>
              <EditorTabs
                courseId={courseId}
                dir={dir}
                info={info}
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
                onOpenFile={ws.openLinked}
                onOpenDropped={ws.openDropped}
                registerGetter={tabs.registerGetter}
                registerApplier={tabs.registerApplier}
                onFlush={tabs.flush}
                uploadImage={tabs.uploadImage}
                sizeOf={(p) => findNode(tree.root, p)?.size}
                positionOf={tabs.positionOf}
                onPosition={tabs.savePosition}
              />
            </div>
            {termMotion.shown && (
              <ResizeHandle label="拖动调整终端高度" side="top" value={termH} min={120} max={termMax} onChange={(h) => patchLayout({ termH: h })} />
            )}
            {canTerminal && (
              <div
                ref={termSlot}
                className={cx(styles.termSlot, termMotion.moving && styles.moving)}
                style={{ height: termOpen ? termH : 0 }}
                inert={termMotion.moving && !termOpen}
                data-panel="terminal"
                onTransitionEnd={termMotion.onTransitionEnd}
              >
                {termMotion.shown && <TerminalPanel term={term} height={termH} onHide={toggleTerminal} />}
              </div>
            )}
          </div>
        </div>

        {right.shown && (
          <ResizeHandle label="拖动调整右栏宽度" side="right" value={layout.rightW} min={280} max={480} onChange={(w) => patchLayout({ rightW: w })} />
        )}
        <div
          ref={rightSlot}
          className={cx(styles.slot, !layout.rightOpen && styles.slotCollapsed, right.moving && styles.moving)}
          style={layout.rightOpen ? { width: layout.rightW } : undefined}
          data-panel="side"
          onTransitionEnd={right.onTransitionEnd}
        >
          {right.shown ? (
            <div className={styles.right} style={{ width: layout.rightW }} inert={right.moving && !layout.rightOpen}>
              <SidePanel tab={side} onTab={setSide} changeCount={changeCount} onCollapse={() => setPanelOpen('right', false)}>
                {side === 'submit' ? submitPanel : side === 'check' ? checkPanel : historyPanel}
              </SidePanel>
            </div>
          ) : (
            <div className={cx(styles.strip, styles.stripRight)}>
              <CollapsedSide changeCount={changeCount} onOpen={() => setPanelOpen('right', true)} />
            </div>
          )}
        </div>
      </div>

      {dialog && (
        <NewFileModal
          title={dialog.mode === 'rename' ? '重命名' : dialog.mode === 'file' ? '新建文件' : '新建文件夹'}
          hint={dialog.mode === 'rename' ? undefined : `位置：${dialog.parent}/`}
          initialName={dialog.mode === 'rename' ? dialog.node.name : ''}
          placeholder={dialog.mode === 'file' ? '例如 我的答案.md' : dialog.mode === 'dir' ? '例如 assets' : undefined}
          busy={tree.dialogBusy}
          onOk={(name) => void tree.submitDialog(name)}
          onCancel={tree.closeDialog}
        />
      )}
      <MoveConflictModal ask={ws.mover.ask} onAnswer={ws.mover.answer} />
      {fileHistory.path && (
        <FileHistoryModal
          courseId={courseId}
          dir={dir}
          path={fileHistory.path}
          commits={fileHistory.commits}
          loading={fileHistory.loading}
          selected={fileHistory.selected}
          onSelect={fileHistory.select}
          current={fileHistory.current}
          uncommitted={fileHistory.uncommitted}
          version={fileHistory.version}
          restoring={fileHistory.restoring}
          onRestore={fileHistory.restore}
          onClose={fileHistory.close}
          onOpenFile={(p) => {
            fileHistory.close()
            ws.openLinked(p)
          }}
        />
      )}
      <PasteMathConfirm
        open={pasteMath.open}
        request={pasteMath.request}
        remember={pasteMath.remember}
        onRemember={pasteMath.setRemember}
        onChoose={pasteMath.choose}
        onCancel={pasteMath.cancel}
      />
      <RevertConfirm
        commit={revertTarget}
        onCancel={() => setRevertTarget(null)}
        onConfirm={(c) => {
          setRevertTarget(null)
          void history.revert(c, { confirmed: true })
        }}
      />
    </div>
  )
}
