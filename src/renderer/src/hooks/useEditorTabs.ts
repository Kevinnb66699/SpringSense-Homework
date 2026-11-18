import { useEffect, useRef, useState } from 'react'
import type { FileContent, OpenTabs } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { baseName, errorText, isMarkdownPath, isUnder, previewKindOf, type TabKind } from './fileKind'
import { remapPath } from './treeMove'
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
  revision: number // 从磁盘重新载入、改名（移动）时换一个新的（见 nextRevision），编辑器据此重建
  /** 在哪一栏（见 Group）：一个文件只在一栏里打开 */
  group: Group
}

/** 编辑区分成左右两栏时标签在哪一栏：0 = 左边（不分栏时都在这里），1 = 右边 */
export type Group = 0 | 1

/** 编辑器注册的取值函数：返回编辑器里的最新内容 */
export type ValueGetter = () => string

/**
 * 编辑器注册的改字函数（AI 订正「应用」时用）：编辑器里现在的内容里 find 正好出现一次时换成 replace，和打字一样未保存、记一步撤销（⌘Z 撤回）；
 * 没有、不止一处时什么都不改，返回 false（见 shared/aiFix.ts 的 locateOnce）
 */
export type TextApplier = (find: string, replace: string) => boolean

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

// ---- 分栏 ----
// 所有标签放在一个数组里（打开、保存、重新载入都按路径找），每个标签记着在哪一栏；一栏里的顺序 = 数组里这一栏的标签的顺序

type Grouped = { path: string; group: Group }

/** 这一栏的标签（按标签栏上的顺序） */
export const tabsOf = <T extends Grouped>(list: T[], group: Group): T[] => list.filter((t) => t.group === group)

/** 左边一个标签都没有了、右边还有：右边的都挪到左边（只剩一栏）。没变时返回原来的数组 */
export function oneGroupIfLeftEmpty<T extends Grouped>(list: T[]): T[] {
  return list.some((t) => t.group === 1) && !list.some((t) => t.group === 0) ? list.map((t) => ({ ...t, group: 0 as Group })) : list
}

/**
 * 把 path 的标签放到第 group 栏的第 gap 个空隙（0 = 最前面，那一栏的标签数 = 最后面，不传也是最后面）。
 * 在同一栏里就是换顺序（按挪动前的位置数，和 moveTab 一样）；放到另一栏时改它的 group。位置没变时返回原来的数组
 */
export function placeTab<T extends Grouped>(list: T[], path: string, group: Group, gap?: number): T[] {
  const tab = list.find((t) => t.path === path)
  if (!tab) return list
  const members = tabsOf(list, group)
  if (tab.group === group) {
    // 这一栏的标签按 moveTab 换好，放回它们在数组里原来占着的位置
    const moved = moveTab(members, path, gap ?? members.length)
    if (moved === members) return list
    let i = 0
    return list.map((t) => (t.group === group ? moved[i++] : t))
  }
  const g = Math.max(0, Math.min(Math.trunc(gap ?? members.length), members.length))
  const rest = list.filter((t) => t !== tab)
  const next = members[g]
  const at = next ? rest.indexOf(next) : members.length ? rest.indexOf(members[members.length - 1]) + 1 : rest.length
  rest.splice(at, 0, { ...tab, group })
  return rest
}

/**
 * 关闭、挪走标签之后第 group 栏的当前标签：cur 还在这一栏里就不变；不然换成它在这一栏里原来那个位置上的（后面那个，没有就前面那个）；这一栏空了是 null
 */
export function nextActive<T extends Grouped>(before: T[], after: T[], group: Group, cur: string | null): string | null {
  const now = tabsOf(after, group)
  if (cur && now.some((t) => t.path === cur)) return cur
  const i = tabsOf(before, group).findIndex((t) => t.path === cur)
  return now[Math.min(Math.max(i, 0), now.length - 1)]?.path ?? null
}

/** 两栏各自的当前标签、焦点在哪一栏（最近点过、焦点在里面的那一栏；不分栏时是 0） */
export interface GroupView {
  actives: [string | null, string | null]
  focused: Group
}

/**
 * 标签列表变了之后的两栏：当前标签见 nextActive；右边空了（只剩一栏）焦点回到左边；左边空了、右边的都挪到了左边（oneGroupIfLeftEmpty）时右边的当前标签成了左边的。
 * raw：变了之后、还没 oneGroupIfLeftEmpty 的列表；show：要显示的标签（挪到另一栏的），它成为那一栏的当前标签，焦点到那一栏
 */
export function viewAfter<T extends Grouped>(before: T[], raw: T[], v: GroupView, show?: string): GroupView {
  const after = oneGroupIfLeftEmpty(raw)
  if (after !== raw) return { actives: [show && after.some((t) => t.path === show) ? show : nextActive(before, raw, 1, v.actives[1]), null], focused: 0 }
  const actives: GroupView['actives'] = [nextActive(before, after, 0, v.actives[0]), nextActive(before, after, 1, v.actives[1])]
  let focused: Group = actives[1] ? v.focused : 0
  const shown = show ? after.find((t) => t.path === show) : undefined
  if (shown) {
    actives[shown.group] = shown.path
    focused = shown.group
  }
  return { actives, focused }
}

/** 记到主进程里的样子：不分栏时和以前一样只有 paths / active；分栏时另外记两栏各自的标签和焦点（paths 是两栏合起来的，active 是焦点那一栏的） */
export function openTabsOf(list: Grouped[], v: GroupView): OpenTabs {
  const left = tabsOf(list, 0).map((t) => t.path)
  const right = tabsOf(list, 1).map((t) => t.path)
  if (!right.length) return { paths: left, active: v.actives[0] }
  return {
    paths: [...left, ...right],
    active: v.actives[v.focused],
    groups: [
      { paths: left, active: v.actives[0] },
      { paths: right, active: v.actives[1] }
    ],
    focused: v.focused
  }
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

/**
 * 多标签编辑：打开/关闭/保存（⌘S）、外部变化时从磁盘重新载入、拖动换顺序、记住打开的标签和每个文件读到哪。
 * 编辑区可以分成左右两栏（⌘\、「在右边打开」）：一个文件只在一栏里，「在右边打开」是把标签挪过去；
 * active 是焦点那一栏的当前标签（⌘S、文件树里的高亮、在编辑区里打开文件都跟着它）
 */
export function useEditorTabs(courseId: string, opts: Options = {}) {
  const feedback = useFeedback()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const memoryKey = opts.memoryKey
  const [tabs, setTabs] = useState<EditorTab[]>([])
  const [view, setView] = useState<GroupView>({ actives: [null, null], focused: 0 })
  const [restored, setRestored] = useState(!memoryKey)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const split = tabs.some((t) => t.group === 1)
  const focused: Group = split ? view.focused : 0
  const active = view.actives[focused]
  const activeRef = useRef(active)
  activeRef.current = active
  // Vditor 的 input 回调有约 800ms 延迟，保存、关闭、重新载入前直接向编辑器取最新内容
  const getters = useRef(new Map<string, ValueGetter>())
  // AI 订正改到打开着的编辑器里（见 applyEdit）
  const appliers = useRef(new Map<string, TextApplier>())
  // 每个文件的编辑计数：保存期间又有输入时，保存完成后不把它标成已保存
  const edits = useRef(new Map<string, number>())
  // 同一文件的保存依次进行
  const saves = useRef(new Map<string, Promise<boolean>>())
  // 文件树里正在移动的（见 settle）：这期间要保存它们里面的文件的，等移好了按移过去的路径存（不然会写回原来的位置，或者盖掉移过去的文件）
  const moving = useRef(new Set<{ paths: string[]; done: Promise<{ from: string; to: string }[]> }>())
  /** path 正在移动：移好了（或没移成）时给出移动了的 */
  const movingDone = (path: string): Promise<{ from: string; to: string }[]> | undefined =>
    [...moving.current].find((m) => m.paths.some((x) => isUnder(path, x)))?.done
  // 每个文件读到哪（这次运行期间）：改名跟着走，删掉了就不记
  const positions = useReadingPositions(courseId)
  // 新的 revision 不和用过的重复：替换时移过去的标签接着用被替换的那个标签的位置（编辑区按路径放），revision 一样的话会接着用那个编辑器（显示的是被替换的内容）
  const revisions = useRef(0)
  const nextRevision = (): number => ++revisions.current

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

  /**
   * 改标签列表（关闭、换顺序、挪到另一栏）：两栏的当前标签、焦点跟着换（见 viewAfter）；左边空了只剩一栏。
   * shown：挪到另一栏的标签，成为那一栏的当前标签、焦点到那一栏
   */
  const reshape = (change: (ts: EditorTab[]) => EditorTab[], shown?: string): void => {
    const before = tabsRef.current
    const raw = change(before)
    // 紧接着的操作（连着关几个标签）按改好的算
    tabsRef.current = oneGroupIfLeftEmpty(raw)
    setTabs((ts) => oneGroupIfLeftEmpty(change(ts)))
    setView((v) => viewAfter(before, raw, v, shown))
  }

  /** 切到 path 的标签：成为它那一栏的当前标签，焦点到那一栏 */
  const show = (path: string): void => {
    const g = tabsRef.current.find((t) => t.path === path)?.group ?? 0
    setView((v) => (v.actives[g] === path && v.focused === g ? v : { actives: g ? [v.actives[0], path] : [path, v.actives[1]], focused: g }))
  }

  const removeTabs = (pred: (path: string) => boolean): void => {
    reshape((ts) => ts.filter((t) => !pred(t.path)))
    for (const p of [...getters.current.keys()]) if (pred(p)) getters.current.delete(p)
    for (const p of [...appliers.current.keys()]) if (pred(p)) appliers.current.delete(p)
  }

  /** 把标签放到第 group 栏的第 gap 个空隙（不传 = 最后面）；放到另一栏时它成为那一栏的当前标签、焦点过去。右边空了就只剩一栏 */
  const moveToGroup = (path: string, group: Group, gap?: number): void => {
    const tab = tabsRef.current.find((t) => t.path === path)
    if (!tab) return
    reshape((ts) => placeTab(ts, path, group, gap), tab.group === group ? undefined : path)
  }

  /** 能不能在右边打开 path：没打开的、已经在右边的都行；在左边的要左边还有别的标签（左边不能空着） */
  const canOpenRight = (path: string): boolean => {
    const list = tabsRef.current
    const tab = list.find((t) => t.path === path)
    return !tab || tab.group === 1 || tabsOf(list, 0).length > 1
  }

  /**
   * 打开文件：已经打开了就切过去（在另一栏里的就到那一栏）；没打开的开在焦点那一栏。
   * group：开在哪一栏（文件树里「在右边打开」）：已经在另一栏里的挪过去；左边一个标签都没有时开在左边
   */
  const open = async (path: string, where: { group?: Group } = {}): Promise<void> => {
    const existing = tabsRef.current.find((t) => t.path === path)
    if (existing) {
      if (where.group !== undefined && where.group !== existing.group && (where.group === 0 || canOpenRight(path))) moveToGroup(path, where.group)
      else show(path)
      if (!existing.error) return
    }
    const preview = previewKindOf(path)
    const group: Group = (where.group ?? focused) === 1 && tabsRef.current.some((t) => t.group === 0) ? 1 : 0
    const fresh: EditorTab = { path, kind: preview, text: '', saved: '', revision: 0, group }
    // 之前打开失败的标签再次点击时重新读取（还在原来那一栏）
    setTabs((ts) => (ts.some((t) => t.path === path) ? ts.map((t) => (t.path === path ? { ...fresh, group: t.group } : t)) : [...ts, fresh]))
    if (!existing) setView((v) => ({ actives: group ? [v.actives[0], path] : [path, v.actives[1]], focused: group }))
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
    const moved = movingDone(path)
    if (moved) return moved.then((moves) => save(remapPath(path, moves)))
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
              ? { ...x, text: content, saved: content, pending: false, revision: nextRevision() }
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
      const writes = tabsRef.current.filter(dirtyNow).map((t) => {
        const value = latestValue(t)
        const write = (path: string): Promise<boolean> =>
          api.files.write(courseId, path, value).then(
            () => true,
            (err) => {
              feedback.error(err, `自动保存「${baseName(t.path)}」失败`)
              return false
            }
          )
        // 正在文件树里移动的：等移好了存到移过去的位置
        const moved = movingDone(t.path)
        return moved ? moved.then((moves) => write(remapPath(t.path, moves))) : write(t.path)
      })
      if (writes.length) trackAutosave(Promise.all(writes).then((rs) => rs.every(Boolean)))
    },
    [courseId]
  )

  // 进来时恢复这个作业上次打开的标签：按原来的顺序，内容从磁盘重新读（离开时已经保存过了）；文件已经不在了（删掉了、在别处改了名）的不再打开、也不再记它读到哪。
  // 恢复好之前已经打开了别的文件的话，记着的标签排在它们前面、当前标签不变。每个文件读到哪也一起取好，编辑器一打开就能滚回去。
  // 分过栏的照样分成两栏、焦点在原来那一栏（左边的文件都不在了就只剩一栏）
  useEffect(() => {
    if (!memoryKey) return
    let alive = true
    void (async () => {
      const [saved] = await Promise.all([api.tabs.get(memoryKey).catch(() => null), positions.load()])
      const groups = saved?.groups ?? [{ paths: saved?.paths ?? [], active: saved?.active ?? null }, { paths: [], active: null }]
      const paths = groups.flatMap((g, i) => g.paths.map((path) => ({ path, group: i as Group })))
      // 刚离开这个作业时的自动保存可能还没写完
      if (paths.length) await autosaved()
      const loaded = await Promise.all(
        paths.map(async ({ path, group }): Promise<EditorTab | null> => {
          // 图片、PDF 等照常按扩展名预览（读一下只是看看它还在不在）
          const preview = previewKindOf(path)
          const base = { path, text: '', saved: '', revision: 0, group }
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
      const keep = loaded.filter((t): t is EditorTab => !!t && !tabsRef.current.some((c) => c.path === t.path))
      if (keep.length) {
        // 当前标签不在了：换成它后面的那个（和关闭标签时一样）
        const nextIn = (g: Group): string | null => {
          const { paths: ps, active: a } = groups[g]
          const mine = tabsOf(keep, g)
          const at = ps.indexOf(a ?? '')
          return (mine.find((t) => ps.indexOf(t.path) >= at) ?? mine[mine.length - 1])?.path ?? null
        }
        const raw = [...keep, ...tabsRef.current]
        setTabs((cur) => oneGroupIfLeftEmpty([...keep.filter((t) => !cur.some((c) => c.path === t.path)), ...cur]))
        setView((v) => {
          // 恢复好之前已经打开了别的文件（开在左边）：左边的当前标签不变
          const left = v.actives[0] ?? nextIn(0)
          if (oneGroupIfLeftEmpty(raw) !== raw) return { actives: [nextIn(1), null], focused: 0 }
          const right = nextIn(1)
          return { actives: [left, right], focused: right && !v.actives[0] && saved?.focused === 1 ? 1 : 0 }
        })
      }
      setRestored(true)
    })()
    return () => {
      alive = false
    }
  }, [memoryKey, courseId])

  // 打开、关闭、改名、换顺序、换当前标签、挪到另一栏、换焦点那一栏之后记下来；恢复好之前不记（不然刚进来时的空列表会把记着的冲掉）
  const shape: GroupView = { actives: [view.actives[0], split ? view.actives[1] : null], focused }
  const order = JSON.stringify([tabs.map((t) => [t.path, t.group]), shape])
  const shapeRef = useRef(shape)
  shapeRef.current = shape
  useEffect(() => {
    if (!memoryKey || !restored) return
    api.tabs.set(memoryKey, openTabsOf(tabsRef.current, shapeRef.current)).catch((err) => console.error('[tabs] set', err))
  }, [memoryKey, restored, order])

  // ⌘\（Windows 上 Ctrl+\）：焦点在左边时把当前标签放到右边，在右边时放回左边。终端里的 Ctrl+\ 是给 shell 的（结束程序）；开着对话框时不管
  const splitRef = useRef<() => void>(() => {})
  splitRef.current = () => {
    const path = activeRef.current
    const tab = tabsRef.current.find((t) => t.path === path)
    if (!path || !tab) return
    if (tab.group === 1) moveToGroup(path, 0)
    else if (canOpenRight(path)) moveToGroup(path, 1)
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.code !== 'Backslash') return
      const target = e.target as Element | null
      if (target?.closest?.('[role="dialog"], .ant-modal-wrap') || (e.ctrlKey && !e.metaKey && target?.closest?.('.xterm'))) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) splitRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  /**
   * 编辑器里还没报告的内容（Vditor 的 input 回调有约 1 秒延迟）马上记到标签上：换成另一种 Markdown 编辑器之前调用，
   * 新的编辑器打开的是最新的内容；记着的磁盘内容不动，未保存照旧
   */
  const flush = (): void => {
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
  }

  // 关闭窗口/退出前由主进程询问并请求全部保存；重载页面时拦截。没保存的是哪些文件也报上去（AI 工具不改、不提交它们）
  useUnsavedGuard(
    tabs.some(isDirty),
    () => tabsRef.current.some(dirtyNow),
    async () => (await saveAll()).ok,
    { courseId, paths: tabs.filter(isDirty).map((t) => t.path) }
  )

  return {
    tabs,
    /** 焦点那一栏的当前标签 */
    active,
    /** 分成了左右两栏（右边有标签） */
    split,
    /** 两栏各自的当前标签（不分栏时右边是 null） */
    actives: shape.actives,
    /** 焦点在哪一栏（不分栏时是 0） */
    focused,
    /** 焦点到了这一栏（点了、焦点进去了） */
    focusGroup: (g: Group) => setView((v) => (v.focused === g || (g === 1 && !split) ? v : { ...v, focused: g })),
    /** 进来时记着的标签恢复好了（没有 memoryKey 时一直是 true） */
    restored,
    /** 切到这个标签（成为它那一栏的当前标签，焦点到那一栏） */
    setActive: show,
    open,
    close,
    /** 关闭这一栏里别的标签（没保存的一个一个问） */
    async closeOthers(path: string) {
      const tab = tabsRef.current.find((t) => t.path === path)
      if (!tab) return
      show(path)
      for (const t of tabsOf(tabsRef.current, tab.group)) if (t.path !== path) await close(t.path)
    },
    /** 拖动标签换顺序：把 path 挪到它那一栏的第 gap 个空隙（见 moveTab） */
    move: (path: string, gap: number) => reshape((ts) => placeTab(ts, path, ts.find((t) => t.path === path)?.group ?? 0, gap)),
    moveToGroup,
    canOpenRight,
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
    flush,
    /**
     * 文件树里拖动移动之前（paths = 要移动的，replacing = 会被替换掉的；删除、撤销 / 重做时 replacing = 会被拿走的）：编辑器里还没报告的内容记到标签上（标签跟着挪过去、编辑器重建后照样是未保存的最新内容，存到新的位置）；
     * 会被替换掉的文件没保存的先存好（连同这些修改一起放着，撤销时放回来，不会丢；存不好就不移动）；等这些文件正在进行的保存写完。
     * 返回移好了（或没移成）之后马上调用的（moves = 移动了的）：这期间要保存这些文件的（⌘S、提交前全部保存、离开工作区时的自动保存）等到那时候，按移过去的路径存
     */
    async settle(paths: string[], replacing: string[] = []): Promise<(moves: { from: string; to: string }[]) => void> {
      const under = (p: string, list: string[]): boolean => list.some((x) => isUnder(p, x))
      const unsaved = tabsRef.current.filter((t) => under(t.path, replacing) && dirtyNow(t))
      if (!(await Promise.all(unsaved.map((t) => save(t.path)))).every(Boolean)) throw new Error('要拿走的文件有没保存的修改，没能先存好，所以没有动它们')
      flush()
      const all = [...paths, ...replacing]
      let release!: (moves: { from: string; to: string }[]) => void
      const gate = { paths: all, done: new Promise<{ from: string; to: string }[]>((r) => (release = r)) }
      moving.current.add(gate)
      await Promise.all([...saves.current].filter(([p]) => under(p, all)).map(([, s]) => s))
      return (moves) => {
        moving.current.delete(gate)
        release(moves)
      }
    },
    save,
    saveAll,
    registerGetter(path: string, getter: ValueGetter | null) {
      if (getter) getters.current.set(path, getter)
      else getters.current.delete(path)
    },
    registerApplier(path: string, applier: TextApplier | null) {
      if (applier) appliers.current.set(path, applier)
      else appliers.current.delete(path)
    },
    /**
     * AI 订正：path 开着编辑器时改到编辑器里（和打字一样未保存，⌘Z 能撤回）。ok = 改好了；stale = 编辑器里现在的内容里找不到这段原文（或不止一处），什么都没改；
     * closed = 没有在编辑器里打开（或只是预览），改磁盘上的文件；busy = 编辑器还没准备好、又有没保存的修改（这时改磁盘上的文件会被它盖掉）
     */
    applyEdit(path: string, find: string, replace: string): 'ok' | 'stale' | 'closed' | 'busy' {
      const tab = tabsRef.current.find((t) => t.path === path)
      if (!tab || !isTextTab(tab)) return 'closed'
      const applier = appliers.current.get(path)
      if (applier) return applier(find, replace) ? 'ok' : 'stale'
      return dirtyNow(tab) ? 'busy' : 'closed'
    },
    /** 这个文件上次读到哪（这次运行期间） */
    positionOf: positions.get,
    /** 编辑器报告读到哪了 */
    savePosition: positions.set,
    /** 文件或文件夹被重命名后，更新已打开标签的路径（读到哪也跟过去） */
    renamePath(from: string, to: string) {
      positions.rename(from, to)
      const map = (p: string): string => (isUnder(p, from) ? to + p.slice(from.length) : p)
      // 新的位置上本来就开着标签（之前打开失败的、链接打开的还不存在的文件等）：关掉那个，同一个路径只有一个标签
      const landing = new Set(tabsRef.current.filter((t) => isUnder(t.path, from)).map((t) => map(t.path)))
      const stale = (p: string): boolean => !isUnder(p, from) && landing.has(p)
      if (tabsRef.current.some((t) => stale(t.path))) removeTabs(stale)
      // 紧接着的保存（移动时等着的，见 settle）按新的路径找得到标签；编辑器都重建（新的位置上原来开着的那个编辑器不接着用）
      const renamed = new Map(tabsRef.current.filter((t) => isUnder(t.path, from)).map((t) => [t.path, nextRevision()]))
      const rename = (ts: EditorTab[]): EditorTab[] => ts.map((t) => (isUnder(t.path, from) ? { ...t, path: map(t.path), revision: renamed.get(t.path) ?? nextRevision() } : t))
      tabsRef.current = rename(tabsRef.current)
      setTabs(rename)
      setView((v) => ({ ...v, actives: [v.actives[0] && map(v.actives[0]), v.actives[1] && map(v.actives[1])] }))
      for (const p of [...getters.current.keys()]) if (isUnder(p, from)) getters.current.delete(p)
      for (const p of [...appliers.current.keys()]) if (isUnder(p, from)) appliers.current.delete(p)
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
