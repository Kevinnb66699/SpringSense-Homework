import { useCallback, useEffect, useRef, useState } from 'react'
import type { FileNode } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { errorText, isUnder, joinPath, parentDir } from './fileKind'

/** 输入名称的弹窗：新建文件 / 新建文件夹（建在 parent 下）/ 重命名 */
export type NameDialog = { mode: 'file' | 'dir'; parent: string } | { mode: 'rename'; node: FileNode }

interface Options {
  onCreated?(path: string, type: 'file' | 'dir'): void
  onRenamed?(from: string, to: string): void
  onTrashed?(path: string): void
}

/** 里面有改动的文件夹（第一次打开时展开它们） */
function changedDirs(n: FileNode, out: string[] = []): string[] {
  for (const c of n.children ?? []) {
    if (c.type !== 'dir') continue
    const before = out.length
    changedDirs(c, out)
    if (out.length > before || c.children?.some((x) => !!x.gitStatus)) out.push(c.path)
  }
  return out
}

function validateName(name: string): string | null {
  if (!name) return '请输入名称'
  if (/[/\\]/.test(name)) return '名称里不能包含 / 或 \\'
  if (name === '.' || name === '..' || name === '.git') return '不能使用这个名称'
  return null
}

/** 作业文件夹的文件树：加载、选中、展开、新建/重命名/删除 */
export function useFileTree(courseId: string, dir: string, opts: Options = {}) {
  const feedback = useFeedback()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const [root, setRoot] = useState<FileNode | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<FileNode | null>(null)
  const [expanded, setExpanded] = useState<string[]>([])
  const [dialog, setDialog] = useState<NameDialog | null>(null)
  const [dialogBusy, setDialogBusy] = useState(false)
  const firstLoad = useRef(true)

  const reload = useCallback(async () => {
    try {
      const tree = await api.files.tree(courseId, dir)
      setRoot(tree)
      setError(null)
      if (firstLoad.current) {
        firstLoad.current = false
        const open = changedDirs(tree)
        if (open.length) setExpanded((keys) => [...new Set([...keys, ...open])])
      }
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }, [courseId, dir])

  useEffect(() => {
    void reload()
  }, [reload])

  /** 新建的位置：选中的文件夹 / 选中文件所在的文件夹 / 作业根目录 */
  const targetDir = (): string => {
    if (!selected) return dir
    return selected.type === 'dir' ? selected.path : parentDir(selected.path) || dir
  }

  const submitDialog = async (rawName: string): Promise<void> => {
    if (!dialog || dialogBusy) return
    const name = rawName.trim()
    const invalid = validateName(name)
    if (invalid) return feedback.warning(invalid)
    setDialogBusy(true)
    try {
      if (dialog.mode === 'rename') {
        const from = dialog.node.path
        const to = joinPath(parentDir(from), name)
        if (to !== from) {
          await api.files.rename(courseId, from, to)
          if (selected && isUnder(selected.path, from)) setSelected(null)
          optsRef.current.onRenamed?.(from, to)
        }
      } else {
        const { parent, mode } = dialog
        const path = joinPath(parent, name)
        await api.files.create(courseId, path, mode)
        if (parent !== dir) setExpanded((keys) => (keys.includes(parent) ? keys : [...keys, parent]))
        optsRef.current.onCreated?.(path, mode)
      }
      setDialog(null)
      void reload()
    } catch (err) {
      feedback.error(err)
    } finally {
      setDialogBusy(false)
    }
  }

  const trash = async (node: FileNode): Promise<void> => {
    const ok = await feedback.confirm({
      title: `把「${node.name}」移到废纸篓？`,
      content: node.type === 'dir' ? '文件夹里的所有文件会一起移到废纸篓，需要时可以从废纸篓找回。' : '需要时可以从废纸篓找回。',
      okText: '移到废纸篓',
      danger: true
    })
    if (!ok) return
    try {
      await api.files.trash(courseId, node.path)
      if (selected && isUnder(selected.path, node.path)) setSelected(null)
      optsRef.current.onTrashed?.(node.path)
      void reload()
    } catch (err) {
      feedback.error(err, '删除失败')
    }
  }

  const reveal = (path: string): void => {
    api.files.reveal(courseId, path).catch((err) => feedback.error(err))
  }

  const openExternal = (path: string): void => {
    api.files.openExternal(courseId, path).catch((err) => feedback.error(err, '无法用系统程序打开'))
  }

  return {
    root,
    loading,
    error,
    reload,
    selected,
    select: setSelected,
    expanded,
    setExpanded,
    dialog,
    dialogBusy,
    openCreate: (mode: 'file' | 'dir') => setDialog({ mode, parent: targetDir() }),
    openRename: (node: FileNode) => setDialog({ mode: 'rename', node }),
    closeDialog: () => setDialog(null),
    submitDialog,
    trash,
    reveal,
    openExternal
  }
}
