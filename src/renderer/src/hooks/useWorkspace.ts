import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { AssignmentInfo, ConflictState, FileNode } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useAppEvent } from '../lib/useAppEvent'
import { findNode, isMarkdownPath, isUnder, parentDir } from './fileKind'
import { useActiveTime } from './useActiveTime'
import { useAiCheck } from './useAiCheck'
import { useAiFix } from './useAiFix'
import { useCommitHistory } from './useCommitHistory'
import { useDebouncedCallback } from './useDebounced'
import { isDirty, useEditorTabs, type Group } from './useEditorTabs'
import { useFileHistory } from './useFileHistory'
import { useFileTree } from './useFileTree'
import { useFileUndo } from './useFileUndo'
import { useSubmitPanel } from './useSubmitPanel'
import type { TreeDragItem } from './treeMove'
import { useTreeMove } from './useTreeMove'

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

  // 各部分互相通知刷新（回调在事件发生时才执行，此时各 hook 都已创建）
  const tabs = useEditorTabs(courseId, {
    onFilesChanged: () => {
      void tree.reload()
      void submit.reload()
    },
    memoryKey: `${courseId}/${dir}`
  })
  // 新建、重命名、复制进来没有带「撤销」的提示：之前提示里的「撤销」不再是最近的一步了，收起它（这些照样能 ⌘Z）
  const tree = useFileTree(courseId, dir, {
    onCreated: (path, type) => {
      fileUndo.dismiss()
      if (type === 'file') void tabs.open(path)
      void submit.reload()
    },
    onRenamed: (from, to) => {
      fileUndo.dismiss()
      tabs.renamePath(from, to)
      void submit.reload()
    },
    // 删除前没保存的先存好（撤销时连同修改一起回来）
    beforeTrash: (paths) => tabs.settle([], paths),
    onTrashed: (path) => {
      tabs.closeUnder(path)
      void submit.reload()
    },
    offerUndo: (text, id) => fileUndo.offer(text, id),
    // 只复制进来一个文件（如粘贴的截图）时直接打开它
    onImported: (items) => {
      fileUndo.dismiss()
      if (items.length === 1 && items[0].type === 'file') void tabs.open(items[0].path)
      void submit.reload()
    },
    // 仓库根目录的 .gitignore 变了：提交面板里出现它，被忽略的文件从改动里消失
    onIgnored: () => void submit.reload()
  })
  // 文件树里拖动移动：标签（没保存的照样没保存，存到新的位置）、读到哪、展开、选中跟着走
  const mover = useTreeMove(courseId, dir, {
    beforeMove: tabs.settle,
    onMoved: (moves, replaced) => {
      // 移动时编辑器里刚打的字先记到标签上（标签跟着挪过去、编辑器重建）；替换掉的标签先关掉（没保存的移动前已经存好，和它一起放着），
      // 再让移过去的标签跟过去：同一个路径不会有两个标签
      tabs.flush()
      for (const p of replaced) tabs.closeUnder(p)
      for (const m of moves) tabs.renamePath(m.from, m.to)
      void submit.reload()
    },
    arrive: (moves) => tree.arrive(moves),
    offerUndo: (text, id) => fileUndo.offer(text, id)
  })
  // 文件栏的撤销 / 重做（⌘Z / ⇧⌘Z、提示里的「撤销」）：标签、没保存的修改、读到哪、展开、提交面板和原来的操作时一样跟着走（拿走的标签关掉，放回来的不再打开）
  const fileUndo = useFileUndo(courseId, dir, {
    fadeOut: tree.fadeOut,
    beforeChange: tabs.settle,
    onChanged: (r) => {
      tabs.flush()
      // AI 工具改了的文件（修改）撤销 / 重做：同一个路径拿走又放回来，是换了一版内容——标签留着，从磁盘重新读（没保存的在撤销前已经存好、跟着那一版放着）
      const swapped = r.removed.filter((p) => r.restored.includes(p))
      for (const p of r.removed) if (!swapped.includes(p)) tabs.closeUnder(p)
      for (const m of r.moves) tabs.renamePath(m.from, m.to)
      if (swapped.length) void tabs.reloadFromDisk(swapped, true)
      void submit.reload()
    },
    arrive: tree.arrive
  })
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

  // 窗口重新获得焦点时刷新（文件可能在 Finder 或其它程序里被改过）
  const onFocus = (): void => {
    void tree.reload()
    void submit.reload()
    void tabs.reloadFromDisk(null, false)
  }
  const onFocusRef = useRef(onFocus)
  onFocusRef.current = onFocus
  useEffect(() => {
    const handler = (): void => onFocusRef.current()
    window.addEventListener('focus', handler)
    return () => window.removeEventListener('focus', handler)
  }, [])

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
    // 展开文件所在的文件夹（只这一条路径），在文件树里看得见是哪个文件
    const expandTo = (path: string): void => {
      const up: string[] = []
      for (let p = parentDir(path); p && p !== dir; p = parentDir(p)) up.push(p)
      if (up.length) tree.setExpanded((keys) => [...new Set([...keys, ...up])])
    }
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

  /** 点击文件树中的文件：已删除的文件打开版本历史（可从中恢复），其它在编辑区打开（group：开在哪一栏，文件树右键「在右边打开」） */
  const openFile = (node: FileNode, where?: { group?: Group }): void => {
    tree.select(node)
    if (node.type !== 'file') return
    if (node.gitStatus === 'deleted') setHistoryPath(node.path)
    else void tabs.open(node.path, where)
  }

  /**
   * 点了 Markdown 里指向仓库里文件的链接（以 / 结尾的是写成文件夹的链接）：文件夹在文件树里展开并选中；文件和在文件树里点它一样；
   * 作业文件夹外的、不存在的也打开标签（不存在时标签里会说）；作业文件夹外的文件夹文件树里没有，给个提示
   */
  const openLinked = (link: string): void => {
    const path = link.replace(/\/$/, '')
    const node = findNode(tree.root, path)
    if (node?.type === 'dir') {
      const keys: string[] = []
      for (let p = node.path; p.startsWith(`${dir}/`); p = parentDir(p)) keys.push(p)
      tree.setExpanded((cur) => [...new Set([...cur, ...keys])])
      tree.select(node)
    } else if (node) openFile(node)
    else if (link.endsWith('/') && !isUnder(path, dir)) feedback.warning('这个文件夹不在当前作业里')
    else void tabs.open(path)
  }

  /** 文件树里的文件拖到编辑区上：都在那一栏打开（最后一个是当前标签）；文件夹不打开 */
  const openDropped = (items: TreeDragItem[], group: Group): void => {
    const files = items.filter((i) => i.type === 'file')
    if (!files.length) return feedback.warning('文件夹不能在编辑区打开；拖到文件栏里的文件夹上可以把它移过去')
    for (const f of files) void tabs.open(f.path, { group })
  }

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
    tree,
    openFile,
    /** 文件树右键「在右边打开」：开在（已经开着的挪到）编辑区右边一栏 */
    openRight: (node: FileNode) => openFile(node, { group: 1 }),
    openLinked,
    openDropped,
    mover,
    fileUndo,
    tabs,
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
