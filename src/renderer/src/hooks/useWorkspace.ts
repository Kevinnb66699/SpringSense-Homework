import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { AssignmentInfo, ConflictState } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useAppEvent } from '../lib/useAppEvent'
import { findNode, isMarkdownPath } from './fileKind'
import { useActiveTime } from './useActiveTime'
import { useAiCheck } from './useAiCheck'
import { useAiFix } from './useAiFix'
import { useCommitHistory } from './useCommitHistory'
import { useDebouncedCallback } from './useDebounced'
import { isDirty } from './useEditorTabs'
import { useFileHistory } from './useFileHistory'
import { useFolderFiles } from './useFolderFiles'
import { useSubmitPanel } from './useSubmitPanel'

const README_RE = /^readme(\.(md|markdown|txt))?$/i

/** 作业工作区的全部状态与操作；WorkspacePage 只负责把它们交给展示组件。openPath：进来后先打开这个文件（不传就打开作业 README） */
export function useWorkspace(courseId: string, dir: string, openPath?: string) {
  const navigate = useNavigate()
  const feedback = useFeedback()
  const [info, setInfo] = useState<AssignmentInfo | null>(null)
  const [infoLoading, setInfoLoading] = useState(true)
  // 课程未解决的冲突（横幅里显示冲突来源和文件数）
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const inConflict = !!conflict
  const [historyPath, setHistoryPath] = useState<string | null>(null)

  const loadInfo = useCallback(async () => {
    try {
      setInfo(await api.assignments.get(`${courseId}/${dir}`))
    } catch (err) {
      console.error('[workspace] assignments.get', err)
    } finally {
      setInfoLoading(false)
    }
  }, [courseId, dir])

  const loadConflict = useCallback(async () => {
    try {
      setConflict(await api.conflicts.get(courseId))
    } catch (err) {
      console.error('[workspace] conflicts.get', err)
    }
  }, [courseId])

  const goConflict = (): void => {
    void navigate(`/conflicts/${encodeURIComponent(courseId)}`)
  }

  // 文件栏 + 编辑区：文件变了提交面板跟着刷新（回调在事件发生时才执行，此时各 hook 都已创建）
  const folder = useFolderFiles(courseId, dir, {
    memoryKey: `${courseId}/${dir}`,
    onChanged: () => void submit.reload(),
    onOpenDeleted: setHistoryPath
  })
  const { tabs, tree, expandTo, openFile } = folder
  const submit = useSubmitPanel(courseId, dir, {
    beforeSubmit: tabs.saveAll,
    onCommitted: () => {
      void tree.reload()
      void history.reload()
      void loadInfo()
    },
    onDiscarded: (paths) => {
      void tree.reload()
      void tabs.reloadFromDisk(paths, true)
    },
    onConflict: goConflict
  })
  const history = useCommitHistory(courseId, dir, {
    onReverted: () => {
      void tree.reload()
      void submit.reload()
      void loadInfo()
      void tabs.reloadFromDisk(null, false)
    },
    onConflict: goConflict
  })
  const check = useAiCheck(`${courseId}/${dir}`, { beforeCheck: tabs.saveAll })
  // AI 一键订正：开着编辑器的文件改到编辑器里，没开着的直接改文件（之后文件树、提交面板、打开着的预览跟着刷新）
  const fix = useAiFix(`${courseId}/${dir}`, {
    courseId,
    beforeFix: tabs.saveAll,
    applyInEditor: tabs.applyEdit,
    onWritten: (path) => {
      void tree.reload()
      void submit.reload()
      return tabs.reloadFromDisk([path], false)
    },
    unsaved: (path) => tabs.tabs.some((t) => t.path === path && isDirty(t))
  })
  // 在这份作业里实际花的时间
  useActiveTime(`${courseId}/${dir}`, !!info)
  const fileHistory = useFileHistory(courseId, historyPath, {
    // 编辑器里未保存的内容先写到磁盘，恢复前随文件一起备份
    beforeRestore: (path) => tabs.save(path),
    onRestored: (path) => {
      void tree.reload()
      void submit.reload()
      void tabs.reloadFromDisk([path], true)
    }
  })

  /** byHand：点了「刷新文件列表」（按钮转圈、刷新完提示） */
  const refresh = (opts: { byHand?: boolean } = {}): void => {
    void loadInfo()
    void loadConflict()
    void (opts.byHand ? tree.refresh() : tree.reload())
    void submit.reload()
    void history.reload()
    void tabs.reloadFromDisk(null, false)
    check.refreshPreview()
  }
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  useEffect(() => {
    void loadInfo()
    void loadConflict()
  }, [loadInfo, loadConflict])

  // 保存、提交、同步课程等都会触发 assignments-changed
  useAppEvent(['assignments-changed'], useDebouncedCallback(() => refreshRef.current(), 400))
  useAppEvent(['course-status'], (e) => {
    if (e.type !== 'course-status' || e.status.course.id !== courseId || e.status.state.kind === 'busy') return
    setConflict(e.status.state.kind === 'conflict' ? e.status.state.conflict : null)
  })

  // 首次加载文件树、恢复了这个作业上次打开的标签之后，再打开 openPath（和在文件树里点它一样：已删除的打开版本历史）；
  // 没有 openPath（或找不到它）、也没有记着的标签时默认打开作业 README
  const openedDefault = useRef(false)
  const root = tree.root
  const openTab = tabs.open
  const restored = tabs.restored
  const hasTabs = tabs.tabs.length > 0
  const activePath = tabs.active
  useEffect(() => {
    if (openedDefault.current || !root || !restored) return
    openedDefault.current = true
    // openPath 只用这一次：从这条历史记录里去掉，重新加载页面、从解决冲突页面返回时不再打开它（可能已经被关掉了）
    if (openPath) void navigate(`/assignment/${encodeURIComponent(courseId)}/${encodeURIComponent(dir)}`, { replace: true })
    const target = openPath ? findNode(root, openPath) : undefined
    if (target?.type === 'file') {
      expandTo(target.path)
      openFile(target)
      return
    }
    if (hasTabs) {
      // 恢复了记着的标签：当前标签的文件也展开出来（文件树里选中的不变）
      const shown = activePath ? findNode(root, activePath) : undefined
      if (shown) expandTo(shown.path)
      return
    }
    const files = (root.children ?? []).filter((n) => n.type === 'file')
    const readme = files.find((n) => README_RE.test(n.name)) ?? files.find((n) => isMarkdownPath(n.path))
    if (readme) void openTab(readme.path)
  }, [root, openTab, restored])

  return {
    info,
    infoLoading,
    inConflict,
    conflict,
    goConflict,
    refreshFiles: () => refresh({ byHand: true }),
    reveal: () => {
      api.files.reveal(courseId, dir).catch((err) => feedback.error(err))
    },
    ...folder,
    submit,
    history,
    check,
    fix,
    fileHistory: {
      ...fileHistory,
      uncommitted: fileHistory.changed || tabs.tabs.some((t) => t.path === historyPath && isDirty(t)),
      path: historyPath,
      open: setHistoryPath,
      close: () => setHistoryPath(null)
    }
  }
}
