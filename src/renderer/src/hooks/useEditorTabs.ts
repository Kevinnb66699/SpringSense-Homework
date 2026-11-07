import { useEffect, useRef, useState } from 'react'
import type { FileContent } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { baseName, errorText, isMarkdownPath, isUnder, previewKindOf, type TabKind } from './fileKind'
import { useReadingPositions } from './useReadingPositions'
import { autosaved, trackAutosave, useUnsavedGuard } from './useUnsavedGuard'

export interface EditorTab {
  path: string
  kind: TabKind | null // null = 正在读取
  text: string // 编辑器最近一次报告的内容（文本类）
  saved: string // 磁盘上的内容（文本类）
  /** 编辑器里刚有输入、还没报告内容（Vditor 的 input 回调有约 800ms 延迟），先按未保存显示 */
  pending?: boolean
  size?: number
  error?: string
  saving?: boolean
  revision: number // 从磁盘重新载入时 +1，编辑器据此重建
}

/** 编辑器注册的取值函数：返回编辑器里的最新内容 */
export type ValueGetter = () => string

export function isTextTab(tab: EditorTab): boolean {
  return tab.kind === 'markdown' || tab.kind === 'text'
}

/** 用于显示 ●；关闭、保存、重新载入等决定以编辑器里的最新内容为准 */
export function isDirty(tab: EditorTab): boolean {
  return isTextTab(tab) && (tab.text !== tab.saved || !!tab.pending)
}

/** files.read 读到的内容放进标签 */
function contentOf(path: string, c: FileContent): Pick<EditorTab, 'kind' | 'text' | 'saved'> | Pick<EditorTab, 'kind' | 'size'> {
  return c.kind === 'text' ? { kind: isMarkdownPath(path) ? 'markdown' : 'text', text: c.content, saved: c.content } : { kind: 'binary', size: c.size }
}

/** 主进程 files.read 在文件不存在时的报错（core/files.ts） */
const GONE = '文件不存在或已被删除'

/** 把 path 的标签挪到第 gap 个空隙（0 = 最前面，list.length = 最后面；按挪动前的位置数）。位置没变时返回原来的数组 */
export function moveTab<T extends { path: string }>(list: T[], path: string, gap: number): T[] {
  const from = list.findIndex((t) => t.path === path)
  if (from < 0) return list
  const g = Math.max(0, Math.min(Math.trunc(gap), list.length))
  const to = g > from ? g - 1 : g
  if (to === from) return list
  const rest = list.filter((_, i) => i !== from)
  rest.splice(to, 0, list[from])
  return rest
}

interface Options {
  /** 保存文件、插入图片后调用（刷新文件树与改动列表） */
  onFilesChanged?(): void
  /**
   * 记住打开的标签（`${courseId}/${dir}`）：进来时恢复这个作业上次打开的标签（这次运行期间，记在主进程里），
   * 之后打开、关闭、改名、换顺序都记下来。恢复好之前 restored 为 false
   */
  memoryKey?: string
}

/** 多标签编辑：打开/关闭/保存（⌘S）、外部变化时从磁盘重新载入、拖动换顺序、记住打开的标签和每个文件读到哪 */
export function useEditorTabs(courseId: string, opts: Options = {}) {
  const feedback = useFeedback()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const memoryKey = opts.memoryKey
  const [tabs, setTabs] = useState<EditorTab[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [restored, setRestored] = useState(!memoryKey)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activeRef = useRef(active)
  activeRef.current = active
  // Vditor 的 input 回调有约 800ms 延迟，保存、关闭、重新载入前直接向编辑器取最新内容
  const getters = useRef(new Map<string, ValueGetter>())
  // 每个文件的编辑计数：保存期间又有输入时，保存完成后不把它标成已保存
  const edits = useRef(new Map<string, number>())
  // 同一文件的保存依次进行
  const saves = useRef(new Map<string, Promise<boolean>>())
  // 每个文件读到哪（这次运行期间）：改名跟着走，删掉了就不记
  const positions = useReadingPositions(courseId)

  const patch = (path: string, p: Partial<EditorTab>): void =>
    setTabs((ts) => ts.map((t) => (t.path === path ? { ...t, ...p } : t)))

  const bump = (path: string): void => {
    edits.current.set(path, (edits.current.get(path) ?? 0) + 1)
  }

  const latestValue = (tab: EditorTab): string => {
    try {
      return getters.current.get(tab.path)?.() ?? tab.text
    } catch {
      return tab.text
    }
  }

  /** 按编辑器里的最新内容判断是否有未保存的修改 */
  const dirtyNow = (tab: EditorTab): boolean => isTextTab(tab) && latestValue(tab) !== tab.saved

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
      patch(path, contentOf(path, await api.files.read(courseId, path)))
    } catch (err) {
      patch(path, { error: errorText(err) })
    }
  }

  const close = async (path: string): Promise<void> => {
    const tab = tabsRef.current.find((t) => t.path === path)
    if (!tab) return
    if (dirtyNow(tab)) {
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

  const write = async (path: string): Promise<boolean> => {
    const tab = tabsRef.current.find((t) => t.path === path)
    if (!tab || !isTextTab(tab)) return true
    const value = latestValue(tab)
    const seq = edits.current.get(path)
    if (value === tab.saved) {
      if (tab.text !== value || tab.pending) patch(path, { text: value, pending: false })
      return true
    }
    patch(path, { saving: true })
    try {
      await api.files.write(courseId, path, value)
      // 保存期间又有输入时保留新内容；同时更新 ref，紧接着的检查（如关闭窗口前）能读到
      const clean = edits.current.get(path) === seq
      const done = (t: EditorTab): EditorTab =>
        t.path === path ? { ...t, saved: value, saving: false, ...(clean ? { text: value, pending: false } : {}) } : t
      tabsRef.current = tabsRef.current.map(done)
      setTabs((ts) => ts.map(done))
      optsRef.current.onFilesChanged?.()
      return true
    } catch (err) {
      patch(path, { saving: false })
      feedback.error(err, '保存失败')
      return false
    }
  }

  /** 保存标签（默认当前标签），写入编辑器里的最新内容。返回是否成功（没有要保存的也算成功） */
  const save = (path = activeRef.current): Promise<boolean> => {
    if (!path) return Promise.resolve(true)
    const next = (saves.current.get(path) ?? Promise.resolve(true)).then(() => write(path))
    saves.current.set(path, next)
    void next.finally(() => saves.current.get(path) === next && saves.current.delete(path))
    return next
  }

  /** 保存所有有未保存修改的标签；ok = 全部成功，saved = 需要写入的文件数 */
  const saveAll = async (): Promise<{ ok: boolean; saved: number }> => {
    const dirty = tabsRef.current.filter(dirtyNow)
    const results = await Promise.all(dirty.map((t) => save(t.path)))
    return { ok: results.every(Boolean), saved: dirty.length }
  }

  /**
   * 从磁盘重新读取已打开的文本标签。paths 为空表示全部；
   * force=false 时跳过有未保存修改的标签；内容没变且无未保存修改时不重建编辑器；文件已不存在则关闭标签。
   */
  const reloadFromDisk = async (paths: string[] | null, force: boolean): Promise<void> => {
    const targets = tabsRef.current.filter(
      (t) => isTextTab(t) && (!paths || paths.some((p) => isUnder(t.path, p))) && (force || !dirtyNow(t))
    )
    await Promise.all(
      targets.map(async (t) => {
        let content: string
        try {
          const c = await api.files.read(courseId, t.path)
          if (c.kind !== 'text') return
          content = c.content
        } catch (err) {
          removeTabs((p) => p === t.path)
          if (errorText(err) === GONE) positions.forget(t.path)
          return
        }
        // 读取期间可能又有了输入：按最新内容再判断一次
        const cur = tabsRef.current.find((x) => x.path === t.path)
        if (!cur || (!force && dirtyNow(cur))) return
        if (content === cur.saved && !dirtyNow(cur)) return
        setTabs((ts) =>
          ts.map((x) =>
            x.path === t.path && (force || !isDirty(x))
              ? { ...x, text: content, saved: content, pending: false, revision: x.revision + 1 }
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
      // 终端里的 Ctrl+S 是给 shell / 里面的程序的（nano 保存、zsh 向前搜索历史）；⌘S 照样保存编辑器
      if (e.ctrlKey && !e.metaKey && e.target instanceof Element && e.target.closest('.xterm')) return
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void saveRef.current()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  // 离开工作区时自动保存未保存的标签（HashRouter 无法拦截导航）。
  // 父组件的清理先于编辑器卸载执行，此时仍能取到编辑器里的最新内容；写完之前关闭窗口会先等它写完，失败时提示
  useEffect(
    () => () => {
      const writes = tabsRef.current.filter(dirtyNow).map((t) =>
        api.files.write(courseId, t.path, latestValue(t)).then(
          () => true,
          (err) => {
            feedback.error(err, `自动保存「${baseName(t.path)}」失败`)
            return false
          }
        )
      )
      if (writes.length) trackAutosave(Promise.all(writes).then((rs) => rs.every(Boolean)))
    },
    [courseId]
  )

  // 进来时恢复这个作业上次打开的标签：按原来的顺序，内容从磁盘重新读（离开时已经保存过了）；文件已经不在了（删掉了、在别处改了名）的不再打开、也不再记它读到哪。
  // 恢复好之前已经打开了别的文件的话，记着的标签排在它们前面、当前标签不变。每个文件读到哪也一起取好，编辑器一打开就能滚回去
  useEffect(() => {
    if (!memoryKey) return
    let alive = true
    void (async () => {
      const [saved] = await Promise.all([api.tabs.get(memoryKey).catch(() => null), positions.load()])
      const paths = saved?.paths ?? []
      // 刚离开这个作业时的自动保存可能还没写完
      if (paths.length) await autosaved()
      const loaded = await Promise.all(
        paths.map(async (path): Promise<EditorTab | null> => {
          // 图片、PDF 等照常按扩展名预览（读一下只是看看它还在不在）
          const preview = previewKindOf(path)
          const base = { path, text: '', saved: '', revision: 0 }
          try {
            const c = await api.files.read(courseId, path)
            return preview ? { ...base, kind: preview } : { ...base, ...contentOf(path, c) }
          } catch (err) {
            // 别的原因读不了（课程文件夹暂时访问不了等）：照样打开，标签里说为什么（和打开失败的标签一样，在文件树里再点一下重新读）
            if (errorText(err) !== GONE) return { ...base, kind: preview, error: errorText(err) }
            positions.forget(path)
            return null
          }
        })
      )
      if (!alive) return
      const keep = loaded.filter((t): t is EditorTab => !!t)
      if (keep.length) {
        // 当前标签不在了：换成它后面的那个（和关闭标签时一样）
        const at = paths.indexOf(saved?.active ?? '')
        const next = keep.find((t) => paths.indexOf(t.path) >= at) ?? keep[keep.length - 1]
        setTabs((cur) => [...keep.filter((t) => !cur.some((c) => c.path === t.path)), ...cur])
        setActive((cur) => cur ?? next.path)
      }
      setRestored(true)
    })()
    return () => {
      alive = false
    }
  }, [memoryKey, courseId])

  // 打开、关闭、改名、换顺序、换当前标签之后记下来；恢复好之前不记（不然刚进来时的空列表会把记着的冲掉）
  const order = JSON.stringify(tabs.map((t) => t.path))
  useEffect(() => {
    if (!memoryKey || !restored) return
    api.tabs.set(memoryKey, { paths: tabsRef.current.map((t) => t.path), active }).catch((err) => console.error('[tabs] set', err))
  }, [memoryKey, restored, order, active])

  // 关闭窗口/退出前由主进程询问并请求全部保存；重载页面时拦截
  useUnsavedGuard(
    tabs.some(isDirty),
    () => tabsRef.current.some(dirtyNow),
    async () => (await saveAll()).ok
  )

  return {
    tabs,
    active,
    /** 进来时记着的标签恢复好了（没有 memoryKey 时一直是 true） */
    restored,
    setActive,
    open,
    close,
    /** 拖动标签换顺序：把 path 挪到第 gap 个空隙（见 moveTab） */
    move: (path: string, gap: number) => setTabs((ts) => moveTab(ts, path, gap)),
    change: (path: string, value: string) => {
      bump(path)
      patch(path, { text: value, pending: false })
    },
    /** 编辑器里刚有输入（内容稍后由 change 报告）：立即标记为未保存 */
    markEdited: (path: string) => {
      bump(path)
      setTabs((ts) =>
        ts.some((t) => t.path === path && !t.pending) ? ts.map((t) => (t.path === path ? { ...t, pending: true } : t)) : ts
      )
    },
    /**
     * 编辑器里还没报告的内容（Vditor 的 input 回调有约 1 秒延迟）马上记到标签上：换成另一种 Markdown 编辑器之前调用，
     * 新的编辑器打开的是最新的内容；记着的磁盘内容不动，未保存照旧
     */
    flush() {
      const now = new Map<string, string>()
      for (const t of tabsRef.current) {
        if (!isTextTab(t) || !getters.current.has(t.path)) continue
        const v = latestValue(t)
        if (v !== t.text || t.pending) now.set(t.path, v)
      }
      if (!now.size) return
      for (const [p, v] of now) if (v !== tabsRef.current.find((t) => t.path === p)?.text) bump(p)
      const apply = (t: EditorTab): EditorTab => {
        const v = now.get(t.path)
        return v === undefined ? t : { ...t, text: v, pending: false }
      }
      tabsRef.current = tabsRef.current.map(apply)
      setTabs((ts) => ts.map(apply))
    },
    save,
    saveAll,
    registerGetter(path: string, getter: ValueGetter | null) {
      if (getter) getters.current.set(path, getter)
      else getters.current.delete(path)
    },
    /** 这个文件上次读到哪（这次运行期间） */
    positionOf: positions.get,
    /** 编辑器报告读到哪了 */
    savePosition: positions.set,
    /** 文件或文件夹被重命名后，更新已打开标签的路径（读到哪也跟过去） */
    renamePath(from: string, to: string) {
      positions.rename(from, to)
      const map = (p: string): string => (isUnder(p, from) ? to + p.slice(from.length) : p)
      setTabs((ts) => ts.map((t) => ({ ...t, path: map(t.path) })))
      setActive((cur) => (cur ? map(cur) : cur))
      for (const p of [...getters.current.keys()]) if (isUnder(p, from)) getters.current.delete(p)
    },
    /** 文件或文件夹被删除后，关闭其下的标签，不再记它们读到哪 */
    closeUnder: (path: string) => {
      removeTabs((p) => isUnder(p, path))
      positions.forget(path)
    },
    reloadFromDisk,
    uploadImage
  }
}
