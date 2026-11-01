import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toMemoImageUrl } from '@shared/fileUrl'
import { MEMO_IMAGE_MAX_BYTES, MEMO_IMAGES_MAX, memoImageLabel, memoImagesFull, memoImageTooBig } from '@shared/memos'
import type { AssignmentInfo, Memo } from '@shared/types'
import { api, pathForFile } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useAssignments } from '../store/assignments'
import { useMemos } from '../store/memos'
import { trackAutosave, useUnsavedGuard } from './useUnsavedGuard'

/** 停笔多久自动保存（毫秒） */
const SAVE_DELAY = 600
/** 「撤销」删除的提示停留几秒 */
const UNDO_SECONDS = 6
/** 最下面新建的那一行在上下移动时的位置（其余是备忘的 id） */
export const NEW_LINE = 'new'

type Field = 'title' | 'content'
/** 正在改、还没存好或者还在写的字（标题、备注），按备忘的 id；存好以后（离开这一行、关上弹层）去掉，显示存好的 */
type Drafts = Record<Field, Record<string, string>>

/** 输入框里交给列表处理的按键：回车、空的一行按删除、到上一行 / 下一行 */
export type MemoKey = 'enter' | 'erase' | 'up' | 'down'

/** 光标在第一行 / 最后一行：只有一行时都算；标题折成几行时，在最前面才算第一行、在最后面才算最后一行 */
function caretAt(el: HTMLTextAreaElement, edge: 'first' | 'last'): boolean {
  if (el.selectionStart !== el.selectionEnd) return false
  const lineHeight = parseFloat(getComputedStyle(el).lineHeight)
  if (!(el.scrollHeight >= lineHeight * 1.5)) return true
  return edge === 'first' ? el.selectionStart === 0 : el.selectionStart === el.value.length
}

/**
 * 按键归类：回车 = 记下这一条 / 到下一行；空的一行按删除 = 删掉这一行；第一行按上、最后一行按下 = 到上一行 / 下一行。
 * 输入法正在选字时（回车是确认候选词，删除是删拼音）一概不管，不然每打一个中文词都会记下一条。
 * 按住删除键不放（自动重复）删到空了就停下：要再按一下才删这一行，不然会接着删到上面几行去
 */
export function memoKey(e: React.KeyboardEvent<HTMLTextAreaElement>): MemoKey | null {
  if (e.nativeEvent.isComposing || e.keyCode === 229) return null
  const el = e.currentTarget
  if (e.key === 'Enter') return 'enter'
  if (e.key === 'Backspace') return el.value || e.repeat ? null : 'erase'
  if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return null
  if (e.key === 'ArrowUp') return caretAt(el, 'first') ? 'up' : null
  if (e.key === 'ArrowDown') return caretAt(el, 'last') ? 'down' : null
  return null
}

const created = (m: Memo): number => Date.parse(m.createdAt) || 0
const oneLine = (text: string): string => text.replace(/[\r\n]+/g, ' ')
const hasFiles = (e: React.DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files')
/** 看起来是图片的文件（按类型或扩展名；HEIC 也算，加的时候说清楚为什么不行） */
const looksLikeImage = (f: File): boolean => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|heic|heif)$/i.test(f.name)
/** 这一下是用键盘做的：焦点所在的元素有 :focus-visible（鼠标点的没有） */
const byKeyboard = (): boolean => !!(document.activeElement as HTMLElement | null)?.matches?.(':focus-visible')

/**
 * 粘贴进标题的是不是图片：剪贴板里有图片文件，并且不是「复制文字时顺带的一张图」（在 Excel、Word 里复制文字时会附带一张图，那时照常粘贴文字）。
 * Finder 里复制的图片文件有本地路径；截图、网页上「拷贝图像」没有文字。Finder 里复制的不是图片的文件（PDF、文档、文件夹）照常粘贴（粘贴成文件名）。
 * 是图片返回这些文件（和图片一起复制的别的文件也在里面，加的时候说一句为什么没加上），不是返回 null（照常粘贴）
 */
export function pastedImages(data: DataTransfer | null): File[] | null {
  const files = Array.from(data?.files ?? [])
  if (!files.some(looksLikeImage)) return null
  if (files.some((f) => pathForFile(f)) || !data!.getData('text/plain').trim()) return files
  return null
}

/**
 * 备忘录页（像待办清单一样直接打字）的数据和操作：
 * - 最下面一直有一行空的，打字、回车就记下一条，接着写下一条；很快地连着回车也按打字的先后存
 * - 点一条的字就地改，停笔一会儿、离开这一行时自动保存；改成空的离开时（或者再按删除），没有备注、提醒、作业、图片就删掉，有的话恢复原来的标题
 * - 打勾不弹提示，没保存成功再改回来。不自动排序（默认）：这次勾掉的留在原地，离开页面再回来才收进「已完成」（默认收起）；
 *   自动排序：勾掉的马上挪到最下面（新建的那一行下面），照样看得到，最近完成的在前。第一次打勾时问用哪种（选过就不再问，页面顶上的开关可以改）
 * - 每条的 ⓘ 弹层里写备注（同样自动保存）、设提醒时间、添加图片、打开搬自作业备忘的那个作业、删除
 * - 图片：在标题里粘贴、拖到这一行上、点「添加图片」选文件；点缩略图看大图，大图里可以删（可以撤销）
 * - 删除不用确认，提示里可以「撤销」（同一条放回原处，图片也在）；回车、删除、上下键在行之间移动光标
 * - 地址带 ?memo=<id>（点了备忘提醒）时定位到这条备忘（在已完成里的先展开），highlight.key 每次打开都不同，页面据此滚动过去
 * - 离开页面、关闭窗口前把还没存的都存好（useUnsavedGuard）
 * beforeReorder：行要换位置之前调用（页面据此做挪动的动画，见 useReorderMotion）；id = 挪的是哪一条（打勾、取消勾的那条），不传 = 好几条一起挪
 */
export function useMemoChecklist(opts: { beforeReorder?: (id?: string) => void } = {}) {
  const navigate = useNavigate()
  const location = useLocation()
  const fb = useFeedback()
  const { items, loaded, error, load, upsert, drop, autoSort, setAutoSort } = useMemos()
  const assignments = useAssignments((s) => s.items)
  const [showDone, setShowDone] = useState(false)
  const [highlight, setHighlight] = useState<{ id: string; key: string } | null>(null)
  /** 这次打开页面时勾掉的 */
  const [justDone, setJustDone] = useState<ReadonlySet<string>>(() => new Set())
  const [newDraft, setNewDraft] = useState('')
  const [drafts, setDrafts] = useState<Drafts>({ title: {}, content: {} })
  /** 打开了 ⓘ 弹层的那条 */
  const [detailsId, setDetailsId] = useState<string | null>(null)
  /**
   * 问「要不要自动排序」的弹窗：id = 勾了哪条引出来的（关上之后光标回到它的勾上），open = 还开着（关的动画放完才去掉），
   * reveal = 那一下是用键盘打的勾（挪了地方要滚动到看得见）
   */
  const [sortAsk, setSortAsk] = useState<{ id: string; open: boolean; reveal: boolean } | null>(null)
  /** 正在看大图的那张 */
  const [preview, setPreview] = useState<{ id: string; name: string } | null>(null)
  /** 正拖着文件经过的那一行 */
  const [dropId, setDropId] = useState<string | null>(null)

  // 异步保存和卸载时要读最新的：state 要等下一次渲染才变，这里同步记一份
  const draftsRef = useRef<Drafts>(drafts)
  const detailsRef = useRef<string | null>(null)
  const newRef = useRef('')
  /** 每份草稿已经存进去（或者正在存）的字：和草稿不一样 = 还没保存 */
  const saved = useRef(new Map<string, string>())
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  /** 新建的一条接一条排队存 */
  const queue = useRef<Promise<void>>(Promise.resolve())
  /** 排着队、还没存好的新建，按打字的先后 */
  const pending = useRef<{ title: string }[]>([])
  /** 上一次列表里各条的先后（备忘的 id） */
  const shown = useRef<string[]>([])
  /** 每一行的输入框（id = 备忘的 id 或 NEW_LINE）：上下移动、删掉一行之后把光标放过去 */
  const inputs = useRef(new Map<string, HTMLTextAreaElement>())
  const binders = useRef(new Map<string, (el: HTMLTextAreaElement | null) => void>())
  /** 每一行的勾：自动排序时打了勾的那一行挪了地方（重新挂上），光标跟过去 */
  const checks = useRef(new Map<string, HTMLButtonElement>())
  const checkBinders = useRef(new Map<string, (el: HTMLButtonElement | null) => void>())
  /** 挪了地方的那一行：渲染完把光标放回它的勾上（焦点没在别处时）；reveal = 用键盘打的勾 */
  const refocus = useRef<{ id: string; reveal: boolean } | null>(null)
  /** 拖着文件进出子元素时先收到子元素的 dragenter，再收到外面的 dragleave：计数到 0 才算拖出去了 */
  const dragDepth = useRef(0)
  const optsRef = useRef(opts)
  optsRef.current = opts

  const target = new URLSearchParams(location.search).get('memo')
  useEffect(() => {
    if (!target || !loaded) return
    const memo = useMemos.getState().items.find((m) => m.id === target)
    if (!memo) return
    if (memo.done) setShowDone(true)
    setHighlight({ id: target, key: location.key })
  }, [target, location.key, loaded])

  // 打开页面就能直接打字（不滚动过去）；点了备忘提醒进来的除外，要看的是那一条
  useEffect(() => {
    if (loaded && !target) inputs.current.get(NEW_LINE)?.focus({ preventScroll: true })
  }, [loaded])

  /**
   * 光标放到挪了地方的那一行的勾上（不滚动）；焦点在别处（弹窗里、别的输入框）时不抢。返回这一行挂上了没有。
   * 用键盘打的勾（reveal）：挪的动画放完滚动到看得见（长的列表里挪到下面去了，看不到光标在哪）；鼠标点的不滚，页面不从鼠标下面挪走
   */
  const focusMoved = (id: string, reveal: boolean): boolean => {
    const el = checks.current.get(id)
    if (!el) return false
    const active = document.activeElement
    if (active && active !== document.body) return true
    el.focus({ preventScroll: true })
    if (reveal) {
      // 动画放着的时候量到的还是原来的位置
      const moving = el.closest?.<HTMLElement>('[data-motion-key]')?.getAnimations?.() ?? []
      void Promise.allSettled(moving.map((a) => a.finished)).then(() => {
        if (document.activeElement === el) el.scrollIntoView({ block: 'nearest' })
      })
    }
    return true
  }

  // 挪了地方的那一行（自动排序时打勾、取消勾）重新挂上了：光标回到它的勾上
  useEffect(() => {
    const r = refocus.current
    if (r && focusMoved(r.id, r.reveal)) refocus.current = null
  })

  const auto = autoSort === true
  // 新建时间一样的（一起搬过来的作业备忘）照上一次显示的先后：store 里完成了的排在后面，勾掉的那条不能因此挪下去
  const before = new Map(shown.current.map((id, i) => [id, i]))
  const at = (m: Memo): number => before.get(m.id) ?? before.size
  const rows = items.filter((m) => !m.done || (!auto && justDone.has(m.id))).sort((a, b) => created(a) - created(b) || at(a) - at(b))
  shown.current = rows.map((m) => m.id)
  // 自动排序：已完成的都在最下面（store 里已经按最近完成的在前排好了）；不自动排序：这次勾掉的留在原地，别的收进「已完成」
  const tail = auto ? items.filter((m) => m.done) : []
  const done = auto ? [] : items.filter((m) => m.done && !justDone.has(m.id))
  const find = (id: string): Memo | undefined => useMemos.getState().items.find((m) => m.id === id)
  const keyOf = (field: Field, id: string): string => `${field}:${id}`

  const setNew = (text: string): void => {
    newRef.current = text
    setNewDraft(text)
  }

  const showDetails = (id: string | null): void => {
    detailsRef.current = id
    setDetailsId(id)
  }

  /** 改草稿；undefined = 去掉草稿，显示存好的 */
  const setDraft = (field: Field, id: string, value: string | undefined): void => {
    const next = { ...draftsRef.current, [field]: { ...draftsRef.current[field] } }
    if (value === undefined) {
      delete next[field][id]
      saved.current.delete(keyOf(field, id))
    } else next[field][id] = value
    draftsRef.current = next
    setDrafts(next)
  }

  const stopTimer = (field: Field, id: string): void => {
    clearTimeout(timers.current.get(keyOf(field, id)))
    timers.current.delete(keyOf(field, id))
  }

  /** 这份草稿还没保存、也存得了（空着的标题存不了：离开这一行时删掉这条或者恢复） */
  const unsaved = (field: Field, id: string): boolean => {
    const value = draftsRef.current[field][id]
    return value !== undefined && value !== saved.current.get(keyOf(field, id)) && (field === 'content' || !!value.trim())
  }

  /** 把草稿存进去（停笔一会儿、离开这一行、关上弹层、离开页面时）；返回是否存好了 */
  const write = async (field: Field, id: string): Promise<boolean> => {
    stopTimer(field, id)
    if (!unsaved(field, id)) return true
    const k = keyOf(field, id)
    const value = draftsRef.current[field][id]!
    const before = saved.current.get(k)
    saved.current.set(k, value)
    try {
      upsert(await api.memos.update(id, field === 'title' ? { title: value } : { content: value }))
      return true
    } catch (err) {
      if (before !== undefined && saved.current.get(k) === value) saved.current.set(k, before)
      fb.error(err, '备忘没能保存')
      return false
    }
  }

  const edit = (field: Field, id: string, value: string): void => {
    if (draftsRef.current[field][id] === undefined) saved.current.set(keyOf(field, id), find(id)?.[field] ?? '')
    setDraft(field, id, value)
    stopTimer(field, id)
    timers.current.set(keyOf(field, id), setTimeout(() => void write(field, id), SAVE_DELAY))
  }

  /** 改完了（离开这一行、关上弹层）：马上存，存好了去掉草稿（之间又改了的留着） */
  const commit = async (field: Field, id: string): Promise<void> => {
    const value = draftsRef.current[field][id]
    if (value === undefined) return
    if ((await write(field, id)) && draftsRef.current[field][id] === value) setDraft(field, id, undefined)
  }

  /**
   * 删掉之后「撤销」：主进程把删掉的那一条原样放回去（同一个 id、原来的位置，图片、提醒时间和提醒过没有、作业都在），
   * 带上删的时候正在写的标题和备注。这次勾掉的还是这次勾掉的（justDone 里还是这个 id）
   */
  const restore = async (m: Memo, title: string, content: string): Promise<void> => {
    try {
      upsert(await api.memos.restore(m.id, { title, content }))
    } catch (err) {
      fb.error(err, '没能撤销删除')
    }
  }

  /** 删掉一条，不用确认：先从列表里拿掉，没删成再放回来；提示里可以「撤销」 */
  const remove = async (m: Memo): Promise<void> => {
    // 撤销时用正在写的字（标题空着的用原来的）
    const title = draftsRef.current.title[m.id]?.trim() || m.title
    const content = draftsRef.current.content[m.id] ?? m.content
    for (const field of ['title', 'content'] as const) {
      stopTimer(field, m.id)
      if (draftsRef.current[field][m.id] !== undefined) setDraft(field, m.id, undefined)
    }
    if (detailsRef.current === m.id) showDetails(null)
    drop(m.id)
    try {
      await api.memos.delete(m.id)
    } catch (err) {
      upsert(m)
      fb.error(err, '删除备忘失败')
      return
    }
    fb.success('已删除备忘', { duration: UNDO_SECONDS, action: { label: '撤销', onClick: () => void restore(m, title, content) } })
  }

  /**
   * 记下最下面一行写的（回车、离开这一行时）：输入框马上清空接着写下一条。
   * 没存成功：这条和后面排着队的都不存了，按打字的先后放回去（接在之间又写的字前面）
   */
  const commitNew = (): Promise<void> => {
    const title = newRef.current.trim()
    if (!title) return queue.current
    setNew('')
    const job = { title }
    pending.current.push(job)
    queue.current = queue.current.then(async () => {
      // 前面的没存成功，这条已经跟着放回去了
      if (pending.current[0] !== job) return
      try {
        upsert(await api.memos.create({ title, content: '', remindAt: null }))
        pending.current.shift()
      } catch (err) {
        const back = pending.current.map((j) => j.title)
        pending.current = []
        setNew([...back, newRef.current].filter(Boolean).join(' '))
        fb.error(err, '没能记下这条备忘')
      }
    })
    return queue.current
  }

  /** 标题空着也不删的：有备注、提醒时间、图片，或者搬自作业备忘（不能一不小心删掉，要删在 ⓘ 里删） */
  const keepsEmpty = (m: Memo): boolean => !!m.content || !!m.remindAt || !!m.assignmentKey || !!m.images?.length

  /** 离开这一行：标题改成空的，没有备注、提醒、作业就删掉这条，有的话恢复原来的标题；否则马上存 */
  const commitTitle = async (id: string): Promise<void> => {
    const value = draftsRef.current.title[id]
    if (value === undefined || value.trim()) return commit('title', id)
    stopTimer('title', id)
    setDraft('title', id, undefined)
    const m = find(id)
    if (m && !keepsEmpty(m)) await remove(m)
  }

  /** 失去焦点是因为切到了别的程序（窗口失去焦点时焦点还留在这一行）：不算离开这一行，回来接着写 */
  const stillHere = (id: string): boolean => document.activeElement === inputs.current.get(id)

  /** 光标放到这一行的最后 */
  const focusLine = (id: string | undefined): void => {
    const el = id === undefined ? undefined : inputs.current.get(id)
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }

  /** 页面上的上一行 / 下一行（id = 备忘的 id 或 NEW_LINE） */
  const around = (id: string): { prev?: string; next?: string } => {
    const order = [...rows.map((m) => m.id), NEW_LINE, ...tail.map((m) => m.id), ...(showDone ? done.map((m) => m.id) : [])]
    const i = order.indexOf(id)
    return { prev: i > 0 ? order[i - 1] : undefined, next: i + 1 < order.length ? order[i + 1] : undefined }
  }

  /** 输入框里的按键（id = 备忘的 id 或 NEW_LINE） */
  const keyDown = (id: string, e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    const key = memoKey(e)
    if (!key) return
    const { prev, next } = around(id)
    if (key === 'enter') {
      e.preventDefault()
      if (id === NEW_LINE) void commitNew()
      else if (next) focusLine(next)
      else e.currentTarget.blur()
    } else if (key === 'erase') {
      if (id === NEW_LINE && !prev) return
      e.preventDefault()
      const m = id === NEW_LINE ? undefined : find(id)
      // 先删（去掉草稿），再挪光标：这一行失去焦点时不会再按「改成空的」处理一遍。
      // 有备注、提醒、作业的不删，只挪光标：和离开这一行一样恢复原来的标题（要删在 ⓘ 里删）
      if (m && !keepsEmpty(m)) void remove(m)
      focusLine(prev ?? next)
    } else if (key === 'up' ? prev : next) {
      e.preventDefault()
      focusLine(key === 'up' ? prev : next)
    }
  }

  const dirtyNow = (): boolean =>
    !!newRef.current.trim() || (['title', 'content'] as const).some((f) => Object.keys(draftsRef.current[f]).some((id) => unsaved(f, id)))

  /** 还没存的全部马上存（离开页面、关闭窗口前）；返回是否都存好了 */
  const saveAll = async (): Promise<boolean> => {
    const writes = (['title', 'content'] as const).flatMap((f) => Object.keys(draftsRef.current[f]).map((id) => write(f, id)))
    const results = await Promise.all([...writes, commitNew().then(() => !newRef.current.trim())])
    return results.every(Boolean)
  }

  // 通过侧边栏等离开本页时无法拦截（HashRouter），把还没存的存好（写完之前关闭窗口会先等它写完）。
  // 在 useUnsavedGuard 之前声明：卸载时先登记写回，主进程不会在中间收到"没有未保存的修改"
  const flushRef = useRef({ dirtyNow, saveAll })
  flushRef.current = { dirtyNow, saveAll }
  useEffect(
    () => () => {
      if (flushRef.current.dirtyNow()) trackAutosave(flushRef.current.saveAll())
    },
    []
  )
  // 关闭窗口/退出前由主进程询问并保存；重载页面时拦截
  useUnsavedGuard(dirtyNow(), dirtyNow, saveAll)

  /** 搬自作业备忘、那个作业还在看板上 */
  const assignmentOf = (m: Memo): AssignmentInfo | null => (m.assignmentKey ? (assignments.find((a) => a.key === m.assignmentKey) ?? null) : null)

  /** 打开 / 关上一条的 ⓘ 弹层（null = 关上）；关上时马上存备注（直接点了另一条的 ⓘ：先收到关上这一条，再收到打开那一条，只存一次） */
  const openDetails = (id: string | null): void => {
    const open = detailsRef.current
    if (open && open !== id) void commit('content', open)
    showDetails(id)
  }

  /** ⓘ 弹层里删除：光标到上一行（和空的一行按删除一样），焦点不会跟着弹层一起丢掉 */
  const removeFromDetails = (m: Memo): Promise<void> => {
    const { prev, next } = around(m.id)
    const removed = remove(m)
    focusLine(prev ?? next)
    return removed
  }

  /**
   * 把粘贴、拖进来的文件加成这条的图片，一张一张交给主进程（它按内容认类型、查大小和张数）。
   * 满了的、太大的不读进内存；没加上的合在一条提示里说原因
   */
  const addImages = async (id: string, files: File[]): Promise<void> => {
    const m = find(id)
    if (!m || !files.length) return
    const room = Math.max(MEMO_IMAGES_MAX - (m.images?.length ?? 0), 0)
    const problems: string[] = []
    for (const f of files.slice(0, room)) {
      if (f.size > MEMO_IMAGE_MAX_BYTES) {
        problems.push(memoImageTooBig(f.name, f.size))
        continue
      }
      let data: Uint8Array
      try {
        data = new Uint8Array(await f.arrayBuffer())
      } catch {
        problems.push(`${memoImageLabel(f.name)}读不出来，没有加上`)
        continue
      }
      try {
        upsert(await api.memos.addImage(id, f.name, data))
      } catch (err) {
        problems.push(err instanceof Error ? err.message : String(err))
      }
    }
    if (files.length > room) problems.push(memoImagesFull(files.length - room))
    if (problems.length) fb.warning(problems.join('；'))
  }

  /** 删掉的图片「撤销」：放回原来的位置 */
  const restoreImage = async (id: string, name: string): Promise<void> => {
    try {
      upsert(await api.memos.restoreImage(id, name))
    } catch (err) {
      fb.error(err, '没能撤销删除')
    }
  }

  /** 改「完成的自动排到最下面」：已完成的跟着挪（先告诉页面做动画；id = 弹窗里选的：挪的就是引出弹窗的那条） */
  const changeAutoSort = async (on: boolean, id?: string): Promise<void> => {
    optsRef.current.beforeReorder?.(id)
    try {
      await setAutoSort(on)
    } catch (err) {
      fb.error(err, '没能保存这个设置')
    }
  }

  const previewMemo = preview ? items.find((m) => m.id === preview.id) : undefined
  const previewIndex = preview && previewMemo?.images ? previewMemo.images.indexOf(preview.name) : -1

  return {
    loaded,
    error,
    reload: load,
    /** 列表里的（没完成的；不自动排序时还有这次勾掉的），按新建的先后 */
    rows,
    /** 自动排序时最下面（新建的那一行下面）的已完成的，最近完成的在前；不自动排序时是空的 */
    tail,
    /** 收在「已完成」里的，最近完成的在前（自动排序时是空的） */
    done,
    /** 没完成的有几条 */
    openCount: items.filter((m) => !m.done).length,
    showDone,
    toggleShowDone: () => setShowDone((v) => !v),
    highlight,
    /** 输入框的 ref（id = 备忘的 id 或 NEW_LINE） */
    bindInput(id: string): (el: HTMLTextAreaElement | null) => void {
      let bind = binders.current.get(id)
      if (!bind) {
        bind = (el) => {
          if (el) inputs.current.set(id, el)
          else inputs.current.delete(id)
        }
        binders.current.set(id, bind)
      }
      return bind
    },
    /** 勾的 ref（自动排序时挪了地方，光标跟过去） */
    bindCheck(id: string): (el: HTMLButtonElement | null) => void {
      let bind = checkBinders.current.get(id)
      if (!bind) {
        bind = (el) => {
          if (el) checks.current.set(id, el)
          else checks.current.delete(id)
        }
        checkBinders.current.set(id, bind)
      }
      return bind
    },
    keyDown,
    newDraft,
    editNew: (text: string) => setNew(oneLine(text)),
    /** 在最下面一行粘贴图片：还没有这条备忘，说一下怎么加 */
    pasteNew(e: React.ClipboardEvent<HTMLTextAreaElement>): void {
      if (!pastedImages(e.clipboardData)) return
      e.preventDefault()
      fb.warning('先写下这条备忘、按回车，再把图片粘贴到那一行')
    },
    /** 把文件拖到最下面一行上：还没有这条备忘，松手时说一下怎么加（拖的是字不管） */
    dropNewHandlers: {
      onDragEnter(e: React.DragEvent<HTMLElement>) {
        if (hasFiles(e)) e.preventDefault()
      },
      onDragOver(e: React.DragEvent<HTMLElement>) {
        if (hasFiles(e)) e.preventDefault()
      },
      onDrop(e: React.DragEvent<HTMLElement>) {
        if (!hasFiles(e)) return
        e.preventDefault()
        fb.warning('先写下这条备忘、按回车，再把图片拖到那一行')
      }
    },
    /** 在一条的标题里粘贴：是图片就加到这条（不粘贴成字），是文字照常粘贴 */
    pasteTitle(id: string, e: React.ClipboardEvent<HTMLTextAreaElement>): void {
      const files = pastedImages(e.clipboardData)
      if (!files) return
      e.preventDefault()
      void addImages(id, files)
    },
    /** 拖着文件经过的那一行（松手就加到它） */
    dropId,
    /** 一行上的拖放：拖着文件（不是拖字）时接住，松手加成图片 */
    dropHandlers(id: string) {
      return {
        onDragEnter(e: React.DragEvent<HTMLElement>) {
          if (!hasFiles(e)) return
          e.preventDefault()
          dragDepth.current++
          setDropId(id)
        },
        onDragOver(e: React.DragEvent<HTMLElement>) {
          if (!hasFiles(e)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
          setDropId(id)
        },
        onDragLeave(e: React.DragEvent<HTMLElement>) {
          if (!hasFiles(e)) return
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (!dragDepth.current) setDropId(null)
        },
        onDrop(e: React.DragEvent<HTMLElement>) {
          if (!hasFiles(e)) return
          e.preventDefault()
          dragDepth.current = 0
          setDropId(null)
          void addImages(id, Array.from(e.dataTransfer.files))
        }
      }
    },
    /** 「添加图片」：主进程弹出选文件的对话框 */
    async pickImages(id: string): Promise<void> {
      try {
        const r = await api.memos.pickImages(id)
        if (!r) return
        upsert(r.memo)
        if (r.rejected.length) fb.warning(r.rejected.join('；'))
      } catch (err) {
        fb.error(err, '没能添加图片')
      }
    },
    /** 一条的缩略图（按加的先后） */
    imagesOf: (m: Memo): { name: string; url: string }[] => (m.images ?? []).map((name) => ({ name, url: toMemoImageUrl(m.id, name) })),
    openImage: (id: string, name: string) => setPreview({ id, name }),
    closeImage: () => setPreview(null),
    /** 正在看的大图（那条备忘没了、图片删掉了就是 null） */
    preview:
      preview && previewMemo && previewIndex >= 0
        ? { memo: previewMemo, name: preview.name, url: toMemoImageUrl(preview.id, preview.name), index: previewIndex, count: previewMemo.images!.length }
        : null,
    /** 大图里「删除这张图片」：不用确认，提示里可以撤销；光标回到这一条的标题（缩略图没了） */
    async deleteImage(id: string, name: string): Promise<void> {
      setPreview(null)
      try {
        upsert(await api.memos.deleteImage(id, name))
      } catch (err) {
        fb.error(err, '没能删除图片')
        return
      }
      focusLine(id)
      fb.success('已删除图片', { duration: UNDO_SECONDS, action: { label: '撤销', onClick: () => void restoreImage(id, name) } })
    },
    /** 完成的自动排到最下面（null 也是不排，还没选过） */
    autoSort: auto,
    setAutoSort: (on: boolean) => changeAutoSort(on),
    /** 问「要不要自动排序」的弹窗开着 */
    sortAskOpen: !!sortAsk?.open,
    /** 弹窗里选了（null = 没选就关了：这次照不排序，下次打勾再问） */
    chooseSort(on: boolean | null): void {
      setSortAsk((s) => s && { ...s, open: false })
      if (on !== null) void changeAutoSort(on, sortAsk?.id)
    },
    /**
     * 弹窗关的动画放完：光标回到引出弹窗的那条的勾上。弹窗自己会把焦点还给打开前的那个勾，
     * 但自动排序时那一行挪到下面重新挂上了，原来的勾已经不在页面上（焦点落到了 body）：这时放到挪过去的那个勾上
     */
    sortAskGone(): void {
      const s = sortAsk
      setSortAsk(null)
      if (s) focusMoved(s.id, s.reveal)
    },
    /** 最下面一行失去焦点：写了字的记下来；切到别的程序不算离开这一行 */
    commitNew: (): Promise<void> => (stillHere(NEW_LINE) ? queue.current : commitNew()),
    titleOf: (m: Memo): string => drafts.title[m.id] ?? m.title,
    editTitle: (id: string, text: string) => edit('title', id, oneLine(text)),
    /** 标题失去焦点：离开这一行（见上面的 commitTitle）；切到别的程序不算离开 */
    commitTitle: (id: string): Promise<void> => (stillHere(id) ? Promise.resolve() : commitTitle(id)),
    notesOf: (m: Memo): string => drafts.content[m.id] ?? m.content,
    editNotes: (id: string, text: string) => edit('content', id, text),
    detailsId,
    openDetails,
    /** 在弹层里按 Esc 关上：光标回到这一条的标题（弹层里的输入框跟着弹层没了，焦点不能丢在页面上） */
    closeDetails(id: string): void {
      openDetails(null)
      focusLine(id)
    },
    /**
     * 打勾 / 取消：先在界面上改（不等保存，也不弹提示），没保存成功再改回来。
     * 还没选过要不要自动排序时，第一次打勾问一下（这一下先照不排序：留在原处，选了「自动排序」再挪下去）
     */
    async toggleDone(m: Memo): Promise<void> {
      const value = !m.done
      const reveal = byKeyboard()
      if (value) setJustDone((s) => new Set(s).add(m.id))
      if (value && autoSort === null) setSortAsk({ id: m.id, open: true, reveal })
      if (auto) {
        optsRef.current.beforeReorder?.(m.id)
        refocus.current = { id: m.id, reveal }
      }
      const optimistic: Memo = { ...m, done: value }
      if (value) optimistic.doneAt = new Date().toISOString()
      else delete optimistic.doneAt
      upsert(optimistic)
      try {
        upsert(await api.memos.update(m.id, { done: value }))
      } catch (err) {
        upsert({ ...(find(m.id) ?? m), done: m.done, doneAt: m.doneAt })
        fb.error(err, '操作失败')
      }
    },
    async setRemindAt(m: Memo, remindAt: string | null): Promise<void> {
      try {
        upsert(await api.memos.update(m.id, { remindAt }))
      } catch (err) {
        fb.error(err, '没能设置提醒时间')
      }
    },
    remove: removeFromDetails,
    assignmentOf,
    openAssignment(a: AssignmentInfo): void {
      navigate(`/assignment/${encodeURIComponent(a.courseId)}/${encodeURIComponent(a.dir)}`)
    }
  }
}

export type MemoChecklist = ReturnType<typeof useMemoChecklist>
