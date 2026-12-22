import { useEffect, useRef } from 'react'
import type { FileNode } from '@shared/types'
import { useFeedback } from '../lib/feedback'
import { findNode, isUnder, parentDir } from './fileKind'
import type { TreeDragItem } from './treeMove'
import { useEditorTabs, type Group } from './useEditorTabs'
import { useFileTree } from './useFileTree'
import { useFileUndo } from './useFileUndo'
import { useTreeMove } from './useTreeMove'

interface Options {
  /** 记住打开的标签用的（见 useEditorTabs） */
  memoryKey: string
  /** 文件变了（保存、新建、移动、删除、撤销…）：提交面板刷新 */
  onChanged?(): void
  /** 点了文件树里已删除的文件（作业：打开版本历史） */
  onOpenDeleted?(path: string): void
  /** 「笔记」页（dir 是 ''）：笔记文件夹的名字（见 useFileTree）。停笔后自动保存 */
  notes?: string
  /** 自动保存没成功 */
  onSaveFailed?(): void
}

/**
 * 文件栏 + 编辑区（作业工作区、「笔记」页共用）：文件树、多标签编辑、拖动移动、撤销互相通知——
 * 新建了就打开，移动、改名、删除、撤销时标签（没保存的修改）、读到哪、展开、选中都跟着走
 */
export function useFolderFiles(courseId: string, dir: string, opts: Options) {
  const feedback = useFeedback()
  const { notes } = opts
  const changed = (): void => opts.onChanged?.()

  // 各部分互相通知刷新（回调在事件发生时才执行，此时各 hook 都已创建）
  const tabs = useEditorTabs(courseId, {
    onFilesChanged: (path) => {
      // 笔记停笔就存一次：文件栏里已经有它就不用重新读（没有 git 改动标记，看上去没变）
      if (notes === undefined || !findNode(tree.root, path)) void tree.reload()
      changed()
    },
    memoryKey: opts.memoryKey,
    autosave: notes !== undefined,
    onSaveFailed: () => opts.onSaveFailed?.()
  })
  // 新建、重命名、复制进来没有带「撤销」的提示：之前提示里的「撤销」不再是最近的一步了，收起它（这些照样能 ⌘Z）
  const tree = useFileTree(courseId, dir, {
    onCreated: (path, type) => {
      fileUndo.dismiss()
      if (type === 'file') void tabs.open(path)
      changed()
    },
    // 刚打的字先记到标签上；这期间的保存（自动保存、⌘S）等改好名再存到新的名字，不会把原来的又写出来
    beforeRename: (path) => tabs.settle([path]),
    onRenamed: (from, to) => {
      fileUndo.dismiss()
      tabs.renamePath(from, to)
      changed()
    },
    // 删除前没保存的先存好（撤销时连同修改一起回来）
    beforeTrash: (paths) => tabs.settle([], paths),
    onTrashed: (path) => {
      tabs.closeUnder(path)
      changed()
    },
    offerUndo: (text, id) => fileUndo.offer(text, id),
    // 只复制进来一个文件（如粘贴的截图）时直接打开它
    onImported: (items) => {
      fileUndo.dismiss()
      if (items.length === 1 && items[0].type === 'file') void tabs.open(items[0].path)
      changed()
    },
    // 仓库根目录的 .gitignore 变了：提交面板里出现它，被忽略的文件从改动里消失
    onIgnored: changed,
    notes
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
      changed()
    },
    arrive: (moves) => tree.arrive(moves),
    offerUndo: (text, id) => fileUndo.offer(text, id),
    rootName: notes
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
      changed()
    },
    arrive: tree.arrive
  })

  // 窗口重新获得焦点时刷新（文件可能在 Finder 或其它程序里被改过）
  const onFocus = (): void => {
    void tree.reload()
    changed()
    void tabs.reloadFromDisk(null, false)
  }
  const onFocusRef = useRef(onFocus)
  onFocusRef.current = onFocus
  useEffect(() => {
    const handler = (): void => onFocusRef.current()
    window.addEventListener('focus', handler)
    return () => window.removeEventListener('focus', handler)
  }, [])

  /** 展开 path 所在的文件夹（只这一条路径）；self = 它自己也展开 */
  const expandTo = (path: string, self = false): void => {
    const up: string[] = []
    for (let p = self ? path : parentDir(path); p && p !== dir; p = parentDir(p)) up.push(p)
    if (up.length) tree.setExpanded((keys) => [...new Set([...keys, ...up])])
  }

  /** 点击文件树中的文件：已删除的文件打开版本历史（可从中恢复），其它在编辑区打开（group：开在哪一栏，文件树右键「在右边打开」） */
  const openFile = (node: FileNode, where?: { group?: Group }): void => {
    tree.select(node)
    if (node.type !== 'file') return
    if (node.gitStatus === 'deleted') opts.onOpenDeleted?.(node.path)
    else void tabs.open(node.path, where)
  }

  /**
   * 点了 Markdown 里指向这里的文件的链接（以 / 结尾的是写成文件夹的链接）：文件夹在文件树里展开并选中；文件和在文件树里点它一样；
   * 作业文件夹外的、不存在的也打开标签（不存在时标签里会说）；文件树里没有的文件夹给个提示
   */
  const openLinked = (link: string): void => {
    const path = link.replace(/\/$/, '')
    const node = findNode(tree.root, path)
    if (node?.type === 'dir') {
      expandTo(node.path, true)
      tree.select(node)
    } else if (node) openFile(node)
    else if (link.endsWith('/') && !isUnder(path, dir)) feedback.warning(notes === undefined ? '这个文件夹不在当前作业里' : '笔记文件夹里没有这个文件夹')
    else void tabs.open(path)
  }

  /** 文件树里的文件拖到编辑区上：都在那一栏打开（最后一个是当前标签）；文件夹不打开 */
  const openDropped = (items: TreeDragItem[], group: Group): void => {
    const files = items.filter((i) => i.type === 'file')
    if (!files.length) return feedback.warning('文件夹不能在编辑区打开；拖到文件栏里的文件夹上可以把它移过去')
    for (const f of files) void tabs.open(f.path, { group })
  }

  return {
    tabs,
    tree,
    mover,
    fileUndo,
    expandTo,
    openFile,
    /** 文件树右键「在右边打开」：开在（已经开着的挪到）编辑区右边一栏 */
    openRight: (node: FileNode) => openFile(node, { group: 1 }),
    openLinked,
    openDropped
  }
}
