import { useCallback, useEffect, useRef, useState } from 'react'
import { App } from 'antd'
import type { ConflictChoice, ConflictState, FileContent, SyncResult } from '@shared/types'
import { api, ApiError } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { countHunks } from '../components/conflict/conflictMarkers'
import { conflictLabels } from '../components/conflict/labels'
import { trackAutosave, useUnsavedGuard } from './useUnsavedGuard'

export interface ConflictVersions {
  mine: FileContent | null
  incoming: FileContent | null
  working: FileContent | null
}

type Busy = 'resolve' | 'save' | 'complete' | 'abort' | null

/** 已解决的文件是怎么解决的（本次打开页面期间选的；之前就解决了的不知道） */
export type ConflictResolution = ConflictChoice | 'manual'

/** 解决冲突页：冲突状态、逐个文件选择版本/手动编辑、完成或放弃合并。onDone 在完成或放弃后调用 */
export function useConflictResolver(courseId: string, onDone: () => void) {
  const feedback = useFeedback()
  const { message } = App.useApp()
  const [state, setState] = useState<ConflictState | null>(null)
  const [loading, setLoading] = useState(true)
  const [courseName, setCourseName] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [versions, setVersions] = useState<ConflictVersions | null>(null)
  const [versionsLoading, setVersionsLoading] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  // 开始编辑时的内容：draft 与它不同 = 有未保存的手动编辑
  const [editBase, setEditBase] = useState('')
  const [busy, setBusy] = useState<Busy>(null)
  const [resolutions, setResolutions] = useState<Record<string, ConflictResolution>>({})
  // 每个文件里的冲突块数（看过的文件才知道）
  const [hunkCounts, setHunkCounts] = useState<Record<string, number>>({})
  const request = useRef(0)
  // 正在手动编辑的文件（供卸载、关闭窗口时同步读取；完成/放弃/确认丢弃后置空）
  const edit = useRef<{ path: string; draft: string; base: string } | null>(null)
  edit.current = editing && selected ? { path: selected, draft, base: editBase } : null
  const draftDirty = (): boolean => !!edit.current && edit.current.draft !== edit.current.base
  /** 丢弃手动编辑的草稿：之后关闭窗口、离开页面都不会再把它写回文件 */
  const endEdit = (): void => {
    edit.current = null
    setEditing(false)
  }

  const loadVersions = useCallback(
    async (path: string) => {
      const id = ++request.current
      setVersionsLoading(true)
      try {
        const v = await api.conflicts.versions(courseId, path)
        if (id === request.current) setVersions(v)
        if (v.mine && v.incoming && v.working?.kind === 'text') {
          const n = countHunks(v.working.content)
          setHunkCounts((m) => (m[path] === n ? m : { ...m, [path]: n }))
        }
      } catch (err) {
        if (id === request.current) {
          setVersions(null)
          feedback.error(err, '读取文件内容失败')
        }
      } finally {
        if (id === request.current) setVersionsLoading(false)
      }
    },
    // feedback 每次渲染都会变化，不作为依赖
    [courseId]
  )

  /** 更新冲突状态；当前文件已处理完时自动跳到下一个待处理的文件 */
  const apply = (next: ConflictState | null, advance: boolean): void => {
    setState(next)
    const files = next?.files ?? []
    const cur = files.find((f) => f.path === selected)
    const pending = files.find((f) => !f.resolved)
    const target = !cur || (advance && cur.resolved && pending) ? (pending ?? files[0]) : cur
    if (target?.path !== selected) setSelected(target?.path ?? null)
    else if (target) void loadVersions(target.path)
  }

  useEffect(() => {
    let cancelled = false
    Promise.all([api.conflicts.get(courseId), api.courses.list()])
      .then(([s, courses]) => {
        if (cancelled) return
        setState(s)
        setSelected((s?.files.find((f) => !f.resolved) ?? s?.files[0])?.path ?? null)
        setCourseName(courses.find((c) => c.course.id === courseId)?.course.name ?? courseId)
      })
      .catch((err) => !cancelled && feedback.error(err, '读取冲突信息失败'))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
    // 只在课程变化时加载（feedback 每次渲染都会变化）
  }, [courseId])

  useEffect(() => {
    setEditing(false)
    if (selected) void loadVersions(selected)
    else setVersions(null)
  }, [selected, loadVersions])

  const run = async (kind: Busy, fn: () => Promise<void>): Promise<void> => {
    setBusy(kind)
    try {
      await fn()
    } catch (err) {
      feedback.error(err)
    } finally {
      setBusy(null)
    }
  }

  const remember = (path: string, how: ConflictResolution): void => setResolutions((m) => ({ ...m, [path]: how }))

  const resolve = (choice: ConflictChoice): Promise<void> =>
    run('resolve', async () => {
      if (!selected) return
      const path = selected
      const next = await api.conflicts.resolve(courseId, path, choice)
      remember(path, choice)
      apply(next, true)
    })

  const startEdit = (): void => {
    const text = versions?.working?.kind === 'text' ? versions.working.content : ''
    setDraft(text)
    setEditBase(text)
    setEditing(true)
  }

  /** 有未保存的手动编辑时询问是否丢弃；可以继续（没有编辑或确认丢弃）时返回 true */
  const confirmDropEdit = async (): Promise<boolean> => {
    if (!draftDirty()) return true
    const ok = await feedback.confirm({
      title: '放弃手动编辑的内容？',
      content: '你对这个文件的手动编辑还没有保存，离开后会丢失。',
      okText: '放弃编辑',
      cancelText: '继续编辑',
      danger: true
    })
    if (ok) endEdit()
    return ok
  }

  /** 把手动编辑的草稿写回工作区文件（仍是未解决状态，回来后点"手动编辑"可继续） */
  const persistDraft = async (): Promise<boolean> => {
    const e = edit.current
    if (!e || e.draft === e.base) return true
    try {
      await api.files.write(courseId, e.path, e.draft)
      e.base = e.draft
      setEditBase(e.draft)
      return true
    } catch (err) {
      feedback.error(err, '保存失败')
      return false
    }
  }

  // 通过侧边栏等离开本页时无法拦截（HashRouter），把草稿写回文件，不丢失（写完之前关闭窗口会先等它写完）。
  // 在 useUnsavedGuard 之前声明：卸载时先登记写回，主进程不会在中间收到"没有未保存的修改"
  const persistRef = useRef(persistDraft)
  persistRef.current = persistDraft
  useEffect(
    () => () => {
      if (draftDirty()) trackAutosave(persistRef.current())
    },
    []
  )
  // 关闭窗口/退出前由主进程询问并保存草稿；重载页面时拦截
  useUnsavedGuard(editing && draft !== editBase, draftDirty, persistDraft)

  /** 保存手动编辑的内容，并标记为已解决（仍有冲突标记时主进程会拒绝） */
  const saveEdit = (): Promise<void> =>
    run('save', async () => {
      if (!selected) return
      const path = selected
      await api.files.write(courseId, path, draft)
      setEditBase(draft)
      const next = await api.conflicts.markResolved(courseId, path)
      setEditing(false)
      remember(path, 'manual')
      apply(next, true)
    })

  const finish = async (r: SyncResult, okText: string): Promise<void> => {
    // 如：老师新增的文件和你未提交的文件同名，你的文件已改名 / 另存
    if (r.notice) void message.info({ content: r.notice, duration: 10 })
    if (r.ok) {
      if (r.error) feedback.warning(`${okText}，但推送失败：${r.error}`)
      else feedback.success(okText)
      onDone()
    } else if (r.conflict) {
      apply(r.conflict, true)
      feedback.warning(`${okText}，但恢复你之前未提交的修改时出现冲突，请继续处理`)
    } else {
      throw new ApiError(r.error ?? '操作失败', r.detail)
    }
  }

  const complete = (): Promise<void> =>
    run('complete', async () => {
      const okText = state?.kind === 'stash' ? '已恢复你的修改' : '合并完成'
      // 不论结果如何，合并状态都可能已经改变，草稿不能再写回
      endEdit()
      await finish(await api.conflicts.complete(courseId), okText)
    })

  const abort = async (): Promise<void> => {
    const labels = conflictLabels(state ?? { kind: 'merge', source: 'upstream' })
    const files = state?.files ?? []
    const ok = await feedback.confirm({
      title: '放弃这次合并？',
      subject: {
        title: `${courseName} · ${labels.abortWhat}`,
        meta: `${files.length} 个冲突文件 · 已处理 ${files.filter((f) => f.resolved).length} 个`
      },
      content: labels.abortConsequence,
      okText: '放弃合并',
      cancelText: '继续处理',
      danger: true
    })
    if (!ok) return
    await run('abort', async () => {
      // 不论结果如何（如恢复暂存失败），merge --abort 都可能已经执行，草稿不能再写回
      endEdit()
      await finish(await api.conflicts.abort(courseId), '已放弃这次合并')
    })
  }

  return {
    state,
    loading,
    courseName,
    selected,
    /** 切换文件：有未保存的手动编辑时先确认 */
    select: async (path: string) => {
      if (path !== selected && (await confirmDropEdit())) setSelected(path)
    },
    /** 离开本页前调用：有未保存的手动编辑时先确认 */
    confirmLeave: confirmDropEdit,
    selectedFile: state?.files.find((f) => f.path === selected) ?? null,
    versions,
    versionsLoading,
    editing,
    draft,
    setDraft,
    startEdit,
    /** 回到对比：有未保存的手动编辑时先确认 */
    cancelEdit: async () => {
      if (await confirmDropEdit()) setEditing(false)
    },
    saveEdit,
    resolve,
    complete,
    abort,
    busy,
    resolutions,
    hunkCounts,
    allResolved: !!state && state.files.every((f) => f.resolved)
  }
}
