import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { baseName, errorText, isMarkdownPath, isUnder, previewKindOf, type TabKind } from './fileKind'

export interface EditorTab {
  path: string
  kind: TabKind | null // null = 正在读取
  text: string // 编辑器中的内容（文本类）
  saved: string // 磁盘上的内容（文本类）
  size?: number
  error?: string
  saving?: boolean
  revision: number // 从磁盘重新载入时 +1，编辑器据此重建
}

/** 编辑器注册的取值函数：返回编辑器里的最新内容；返回 undefined 表示与打开时相同 */
export type ValueGetter = () => string | undefined

export function isTextTab(tab: EditorTab): boolean {
  return tab.kind === 'markdown' || tab.kind === 'text'
}

export function isDirty(tab: EditorTab): boolean {
  return isTextTab(tab) && tab.text !== tab.saved
}

interface Options {
  /** 保存文件、插入图片后调用（刷新文件树与改动列表） */
  onFilesChanged?(): void
}

/** 多标签编辑：打开/关闭/保存（⌘S）、外部变化时从磁盘重新载入 */
export function useEditorTabs(courseId: string, opts: Options = {}) {
  const feedback = useFeedback()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const [tabs, setTabs] = useState<EditorTab[]>([])
  const [active, setActive] = useState<string | null>(null)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activeRef = useRef(active)
  activeRef.current = active
  // Vditor 的 input 回调有约 800ms 延迟，保存时直接向编辑器取最新内容
  const getters = useRef(new Map<string, ValueGetter>())

  const patch = (path: string, p: Partial<EditorTab>): void =>
    setTabs((ts) => ts.map((t) => (t.path === path ? { ...t, ...p } : t)))

  const latestValue = (tab: EditorTab): string => {
    try {
      return getters.current.get(tab.path)?.() ?? tab.text
    } catch {
      return tab.text
    }
  }

  const removeTabs = (pred: (path: string) => boolean): void => {
    const before = tabsRef.current
    const rest = before.filter((t) => !pred(t.path))
    setTabs((ts) => ts.filter((t) => !pred(t.path)))
    setActive((cur) => {
      if (cur && !pred(cur)) return cur
      const i = before.findIndex((t) => t.path === cur)
      return rest[Math.min(Math.max(i, 0), rest.length - 1)]?.path ?? null
    })
    for (const p of [...getters.current.keys()]) if (pred(p)) getters.current.delete(p)
  }

  const open = async (path: string): Promise<void> => {
    setActive(path)
    const existing = tabsRef.current.find((t) => t.path === path)
    if (existing && !existing.error) return
    const preview = previewKindOf(path)
    const fresh: EditorTab = { path, kind: preview, text: '', saved: '', revision: 0 }
    // 之前打开失败的标签再次点击时重新读取
    setTabs((ts) => (ts.some((t) => t.path === path) ? ts.map((t) => (t.path === path ? fresh : t)) : [...ts, fresh]))
    if (preview) return
    try {
      const c = await api.files.read(courseId, path)
      patch(
        path,
        c.kind === 'text'
          ? { kind: isMarkdownPath(path) ? 'markdown' : 'text', text: c.content, saved: c.content }
          : { kind: 'binary', size: c.size }
      )
    } catch (err) {
      patch(path, { error: errorText(err) })
    }
  }

  const close = async (path: string): Promise<void> => {
    const tab = tabsRef.current.find((t) => t.path === path)
    if (!tab) return
    if (isDirty(tab)) {
      const ok = await feedback.confirm({
        title: `「${baseName(path)}」还没有保存`,
        content: '关闭后这些修改会丢失。',
        okText: '不保存，直接关闭',
        danger: true
      })
      if (!ok) return
    }
    removeTabs((p) => p === path)
  }

  const save = async (path = activeRef.current): Promise<void> => {
    const tab = tabsRef.current.find((t) => t.path === path)
    if (!tab || !isTextTab(tab) || tab.saving) return
    const value = latestValue(tab)
    if (value === tab.saved) {
      if (tab.text !== value) patch(tab.path, { text: value })
      return
    }
    patch(tab.path, { saving: true })
    try {
      await api.files.write(courseId, tab.path, value)
      // 保存期间又有输入时保留新内容
      setTabs((ts) =>
        ts.map((t) => (t.path === tab.path ? { ...t, saved: value, text: t.text === tab.text ? value : t.text, saving: false } : t))
      )
      optsRef.current.onFilesChanged?.()
    } catch (err) {
      patch(tab.path, { saving: false })
      feedback.error(err, '保存失败')
    }
  }

  /**
   * 从磁盘重新读取已打开的文本标签。paths 为空表示全部；
   * force=false 时跳过有未保存修改的标签；内容没变且无未保存修改时不重建编辑器；文件已不存在则关闭标签。
   */
  const reloadFromDisk = async (paths: string[] | null, force: boolean): Promise<void> => {
    const targets = tabsRef.current.filter(
      (t) => isTextTab(t) && (!paths || paths.some((p) => isUnder(t.path, p))) && (force || !isDirty(t))
    )
    await Promise.all(
      targets.map(async (t) => {
        let content: string
        try {
          const c = await api.files.read(courseId, t.path)
          if (c.kind !== 'text') return
          content = c.content
        } catch {
          removeTabs((p) => p === t.path)
          return
        }
        if (content === t.saved && !isDirty(t)) return
        setTabs((ts) =>
          ts.map((x) =>
            x.path === t.path && (force || !isDirty(x))
              ? { ...x, text: content, saved: content, revision: x.revision + 1 }
              : x
          )
        )
      })
    )
  }

  /** 粘贴/拖入的图片存到作业文件夹的 assets/，返回相对 md 的路径；失败返回 null */
  const uploadImage = async (mdPath: string, file: File): Promise<string | null> => {
    try {
      const data = new Uint8Array(await file.arrayBuffer())
      const r = await api.files.saveImage(courseId, mdPath, file.name || 'image.png', data)
      optsRef.current.onFilesChanged?.()
      return r.relativePath
    } catch (err) {
      feedback.error(err, '图片保存失败')
      return null
    }
  }

  // ⌘S / Ctrl+S 保存当前标签（捕获阶段，避免被编辑器吞掉）
  const saveRef = useRef(save)
  saveRef.current = save
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void saveRef.current()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  // 离开工作区时自动保存未保存的标签（HashRouter 无法拦截导航）
  const latestRef = useRef(latestValue)
  latestRef.current = latestValue
  useEffect(
    () => () => {
      for (const t of tabsRef.current) {
        if (!isDirty(t)) continue
        api.files.write(courseId, t.path, latestRef.current(t)).catch((err) => console.error('[autosave]', t.path, err))
      }
    },
    [courseId]
  )

  return {
    tabs,
    active,
    setActive,
    open,
    close,
    change: (path: string, value: string) => patch(path, { text: value }),
    save,
    registerGetter(path: string, getter: ValueGetter | null) {
      if (getter) getters.current.set(path, getter)
      else getters.current.delete(path)
    },
    /** 文件或文件夹被重命名后，更新已打开标签的路径 */
    renamePath(from: string, to: string) {
      const map = (p: string): string => (isUnder(p, from) ? to + p.slice(from.length) : p)
      setTabs((ts) => ts.map((t) => ({ ...t, path: map(t.path) })))
      setActive((cur) => (cur ? map(cur) : cur))
      for (const p of [...getters.current.keys()]) if (isUnder(p, from)) getters.current.delete(p)
    },
    /** 文件或文件夹被删除后，关闭其下的标签 */
    closeUnder: (path: string) => removeTabs((p) => isUnder(p, path)),
    reloadFromDisk,
    uploadImage
  }
}
