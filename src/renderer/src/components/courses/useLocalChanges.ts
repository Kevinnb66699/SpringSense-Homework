import { useEffect, useRef, useState } from 'react'
import type { CourseStatus, LocalChanges } from '@shared/types'
import { api } from '../../lib/api'

export interface LocalChangesView {
  loading: boolean
  error: string | null
  /** 展开期间重读、读失败时保留上一次读到的列表（收起后清掉） */
  data: LocalChanges | null
}

const EMPTY: LocalChangesView = { loading: true, error: null, data: null }

/** 课程状态事件很频繁（同步进度等），只有这几项变了才重新读列表 */
const signature = (s: CourseStatus): string => `${s.state.kind}:${s.dirtyFiles}:${s.myUnpushedCommits}`

const hasLocal = (s: CourseStatus): boolean => s.dirtyFiles > 0 || s.myUnpushedCommits > 0

/**
 * 课程卡片上「查看是哪些」：点开时才向主进程要列表（git.localChanges）；
 * 展开期间课程状态变了（又改了文件、提交了、推送了）就重新读；都提交并推送了就自动收起。
 */
export function useLocalChanges(statuses: CourseStatus[]) {
  const [open, setOpen] = useState<string[]>([])
  const [views, setViews] = useState<Record<string, LocalChangesView>>({})
  // 每门课最近一次请求的序号（只用最新一次的结果）、上次读列表时的状态
  const seq = useRef<Record<string, number>>({})
  const loadedAt = useRef<Record<string, string>>({})

  const load = async (id: string): Promise<void> => {
    const my = (seq.current[id] = (seq.current[id] ?? 0) + 1)
    setViews((v) => ({ ...v, [id]: { ...(v[id] ?? EMPTY), loading: true, error: null } }))
    try {
      const data = await api.git.localChanges(id)
      if (seq.current[id] === my) setViews((v) => ({ ...v, [id]: { loading: false, error: null, data } }))
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      if (seq.current[id] === my) setViews((v) => ({ ...v, [id]: { loading: false, error, data: v[id]?.data ?? null } }))
    }
  }

  // 下次点开从「正在读取…」开始重新读，不先显示上次的旧列表；还没回来的结果不要了
  const close = (id: string): void => {
    setOpen((ids) => ids.filter((x) => x !== id))
    delete loadedAt.current[id]
    seq.current[id] = (seq.current[id] ?? 0) + 1
    setViews((v) => {
      const next = { ...v }
      delete next[id]
      return next
    })
  }

  const watched = open.flatMap((id) => {
    const s = statuses.find((x) => x.course.id === id)
    return s ? [s] : []
  })
  const key = watched.map((s) => `${s.course.id}=${signature(s)}`).join('|')
  useEffect(() => {
    for (const s of watched) {
      const id = s.course.id
      if (!hasLocal(s)) close(id)
      else if (loadedAt.current[id] !== signature(s)) {
        loadedAt.current[id] = signature(s)
        void load(id)
      }
    }
  }, [key])

  return {
    isOpen: (id: string): boolean => open.includes(id),
    view: (id: string): LocalChangesView => views[id] ?? EMPTY,
    toggle(id: string): void {
      if (open.includes(id)) close(id)
      else setOpen((ids) => [...ids, id])
    },
    retry: (id: string): void => void load(id)
  }
}
