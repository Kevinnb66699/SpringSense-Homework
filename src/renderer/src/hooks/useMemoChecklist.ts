import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { AssignmentInfo, Memo } from '@shared/types'
import { api } from '../lib/api'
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

/**
 * 备忘录页（像待办清单一样直接打字）的数据和操作：
 * - 最下面一直有一行空的，打字、回车就记下一条，接着写下一条；很快地连着回车也按打字的先后存
 * - 点一条的字就地改，停笔一会儿、离开这一行时自动保存；改成空的离开时（或者再按删除），没有备注、提醒、作业就删掉，有的话恢复原来的标题
 * - 打勾不弹提示，没保存成功再改回来；这次勾掉的留在原地，离开页面再回来才收进「已完成」（默认收起）
 * - 每条的 ⓘ 弹层里写备注（同样自动保存）、设提醒时间、打开搬自作业备忘的那个作业、删除
 * - 删除不用确认，提示里可以「撤销」；回车、删除、上下键在行之间移动光标
 * - 地址带 ?memo=<id>（点了备忘提醒）时定位到这条备忘（在已完成里的先展开），highlight.key 每次打开都不同，页面据此滚动过去
 * - 离开页面、关闭窗口前把还没存的都存好（useUnsavedGuard）
 */
export function useMemoChecklist() {
  const navigate = useNavigate()
  const location = useLocation()
  const fb = useFeedback()
  const { items, loaded, error, load, upsert, drop } = useMemos()
  const assignments = useAssignments((s) => s.items)
  const [showDone, setShowDone] = useState(false)
  const [highlight, setHighlight] = useState<{ id: string; key: string } | null>(null)
  /** 这次打开页面时勾掉的 */
  const [justDone, setJustDone] = useState<ReadonlySet<string>>(() => new Set())
  const [newDraft, setNewDraft] = useState('')
  const [drafts, setDrafts] = useState<Drafts>({ title: {}, content: {} })
  /** 打开了 ⓘ 弹层的那条 */
  const [detailsId, setDetailsId] = useState<string | null>(null)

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

  // 新建时间一样的（一起搬过来的作业备忘）照上一次显示的先后：store 里完成了的排在后面，勾掉的那条不能因此挪下去
  const before = new Map(shown.current.map((id, i) => [id, i]))
  const at = (m: Memo): number => before.get(m.id) ?? before.size
  const rows = items.filter((m) => !m.done || justDone.has(m.id)).sort((a, b) => created(a) - created(b) || at(a) - at(b))
  shown.current = rows.map((m) => m.id)
  const done = items.filter((m) => m.done && !justDone.has(m.id))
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
   * 删掉之后「撤销」：按原来的标题、备注、提醒时间重新记一条（还没提醒过的才带上提醒时间，免得再提醒一次），原来完成了的照样完成。
   * 是新记的一条：排在列表最后，不回原来的位置；也不再连着原来的作业（没有「打开作业」）
   */
  const restore = async (m: Memo, title: string, content: string, wasJustDone: boolean): Promise<void> => {
    try {
      let memo = await api.memos.create({ title, content, remindAt: m.remindAt && m.remindedFor !== m.remindAt ? m.remindAt : null })
      if (m.done) memo = await api.memos.update(memo.id, { done: true })
      if (wasJustDone) setJustDone((s) => new Set(s).add(memo.id))
      upsert(memo)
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
    const wasJustDone = justDone.has(m.id)
    fb.success('已删除备忘', { duration: UNDO_SECONDS, action: { label: '撤销', onClick: () => void restore(m, title, content, wasJustDone) } })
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

  /** 标题空着也不删的：有备注、提醒时间，或者搬自作业备忘（删了再撤销，「打开作业」就回不来了） */
  const keepsEmpty = (m: Memo): boolean => !!m.content || !!m.remindAt || !!m.assignmentKey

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
    const order = [...rows.map((m) => m.id), NEW_LINE, ...(showDone ? done.map((m) => m.id) : [])]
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

  return {
    loaded,
    error,
    reload: load,
    /** 列表里的（没完成的和这次勾掉的），按新建的先后 */
    rows,
    /** 收在「已完成」里的，最近改过的在前 */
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
    keyDown,
    newDraft,
    editNew: (text: string) => setNew(oneLine(text)),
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
    /** 打勾 / 取消：先在界面上改（不等保存，也不弹提示），没保存成功再改回来 */
    async toggleDone(m: Memo): Promise<void> {
      const value = !m.done
      if (value) setJustDone((s) => new Set(s).add(m.id))
      upsert({ ...m, done: value })
      try {
        upsert(await api.memos.update(m.id, { done: value }))
      } catch (err) {
        upsert({ ...(find(m.id) ?? m), done: m.done })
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
