import { useCallback, useEffect, useRef, useState } from 'react'
import type { NotesFolder } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { errorText, findNode } from './fileKind'
import { useFolderFiles } from './useFolderFiles'
import { hasDrafts, takeDrafts } from './useUnsavedGuard'

/** 打开着的标签：换文件夹之前存好 / 不要了 */
interface OpenNotes {
  saveAll(): Promise<{ ok: boolean }>
  discard(): void
}

/** 笔记放在哪个文件夹、换一个文件夹（逻辑部分，NotesPage 用） */
export function useNotesFolder() {
  const feedback = useFeedback()
  const [folder, setFolder] = useState<NotesFolder | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** 正在换文件夹：这期间页面不能编辑（这时打的字没有地方存） */
  const [changing, setChanging] = useState(false)

  /** 换过几次文件夹：换之前发出的查询晚回来的不要 */
  const changes = useRef(0)
  const load = useCallback(async (): Promise<NotesFolder | null> => {
    const at = changes.current
    try {
      const next = await api.notes.folder()
      if (at !== changes.current) return null
      setFolder((f) => (f && f.id === next.id && f.missing === next.missing ? f : next))
      setError(null)
      return next
    } catch (err) {
      setError(errorText(err))
      return null
    }
  }, [])
  // 窗口回到前台时再看看文件夹还在不在（移走了、移动硬盘拔了 / 插上了）
  useEffect(() => {
    void load()
    const onFocus = (): void => void load()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [load])

  /** path：null = 用回默认的文件夹（默认的不见了：重新建一个）。换之前把没保存的存好，存不好（文件夹不见了、磁盘满了，已经提示过了）就问一下 */
  const change = async (path: string | null, open?: OpenNotes): Promise<void> => {
    if (!folder) return
    setChanging(true)
    try {
      // 重新建默认的：还是原来的位置，没存上的接着存进去，不用问
      const again = path === null && folder.isDefault
      // 没打开着标签时（进来文件夹就不在）：上次离开时没能存好的
      const unsaved = !again && (open ? !(await open.saveAll()).ok : hasDrafts(folder.id))
      if (unsaved) {
        const ok = await feedback.confirm({
          title: '有笔记没能存好',
          content: '现在换文件夹，这些没存的修改会丢失。',
          okText: '不保存，直接换',
          danger: true
        })
        if (!ok) return
      }
      const next = await api.notes.setFolder(path)
      changes.current++
      if (unsaved && next.id !== folder.id) {
        open?.discard()
        takeDrafts(folder.id)
      }
      setFolder(next)
      if (next.id !== folder.id) feedback.success(`笔记文件夹换成了「${next.name}」${folder.missing ? '' : `，原来的笔记还在「${folder.name}」里`}`)
    } catch (err) {
      feedback.error(err, '没能换笔记文件夹')
    } finally {
      setChanging(false)
    }
  }

  return {
    folder,
    error,
    changing,
    reload: () => void load(),
    /** 「再找一次」：还是没有就说一声（不然点了像没反应） */
    retry: async (): Promise<void> => {
      if ((await load())?.missing) feedback.warning('还是找不到这个文件夹')
    },
    /** 选一个文件夹来放笔记（可以是已经有笔记的） */
    pick: async (open?: OpenNotes): Promise<void> => {
      try {
        const path = await api.app.pickFolder({ title: '选择放笔记的文件夹（可以选已经有笔记的文件夹）', defaultPath: folder?.missing ? undefined : folder?.path })
        if (path) await change(path, open)
      } catch (err) {
        feedback.error(err)
      }
    },
    /** 用回默认的文件夹（默认的不见了：重新建一个） */
    reset: (open?: OpenNotes) => change(null, open)
  }
}

/** 「笔记」页的文件栏和编辑区：和作业工作区一样（见 useFolderFiles），没有提交、AI 检查、历史；停笔后自动保存 */
export function useNotes(folder: NotesFolder, onSaveFailed: () => void) {
  const files = useFolderFiles(folder.id, '', { memoryKey: folder.id, notes: folder.name, onSaveFailed })
  const { tree, tabs, expandTo } = files

  // 恢复了上次打开的标签：当前标签的文件在文件栏里展开出来
  const settled = useRef(false)
  const { root } = tree
  const { restored, active } = tabs
  useEffect(() => {
    if (settled.current || !root || !restored) return
    settled.current = true
    if (active && findNode(root, active)) expandTo(active)
  }, [root, restored])

  // 文件夹不见了又回来了：没存上的接着存，再看看别的有没有变
  const { missing } = folder
  const wasMissing = useRef(missing)
  useEffect(() => {
    if (wasMissing.current && !missing) {
      void tree.reload()
      void tabs.saveAll().then(() => tabs.reloadFromDisk(null, false))
    }
    wasMissing.current = missing
  }, [missing])

  // 没存上的不会自己再试（磁盘满了；移动硬盘断开一下又接上了）：窗口回到前台、文件夹在的时候再存一次
  const retryFailed = useRef(async (): Promise<void> => {})
  retryFailed.current = async () => {
    if (!tabs.tabs.some((t) => t.failed)) return
    const now = await api.notes.folder().catch(() => null)
    if (now?.id === folder.id && !now.missing) await tabs.saveAll()
  }
  useEffect(() => {
    const onFocus = (): void => void retryFailed.current()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  return {
    ...files,
    /** 一篇笔记、一个文件夹都还没有 */
    empty: !!root && !root.children?.length,
    refreshFiles: () => {
      void tree.refresh()
      void tabs.reloadFromDisk(null, false)
    },
    /** 在 Finder 中打开笔记文件夹 */
    openFolder: () => tree.openExternal('')
  }
}
