import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { ConflictState, CourseStatus } from '@shared/types'
import RefreshButton, { type RefreshProblem } from '../ui/RefreshButton'
import { formatShortTime } from '../ui/format'
import { waitingLabel } from './settings/AutoRefreshSection'
import { ApiError } from '../lib/api'
import { openErrorDetail, useFeedback } from '../lib/feedback'
import { useCourses } from '../store/courses'
import { useRefresh } from '../store/refresh'

/** 冲突的一句话说明（刷新弹层用） */
export function conflictSummary(c: ConflictState): string {
  const left = c.files.filter((f) => !f.resolved).length
  if (left === 0) return '冲突文件都处理好了，还差最后一步完成合并'
  if (c.kind === 'stash') return `恢复你未提交的修改时有冲突（${left} 个文件）`
  if (c.source === 'origin') return `和远端作业库的提交冲突（${left} 个文件）`
  return `课程库的更新和你的修改冲突（${left} 个文件）`
}

function problemOf(s: CourseStatus): Pick<RefreshProblem, 'kind' | 'message'> | null {
  if (s.state.kind === 'error') {
    const m = s.state.message
    return { kind: 'error', message: m.includes('失败') ? m : `同步失败：${m}` }
  }
  if (s.state.kind === 'conflict') return { kind: 'conflict', message: conflictSummary(s.state.conflict) }
  return null
}

const add = (ids: string[], id: string): string[] => (ids.includes(id) ? ids : [...ids, id])

/** 失败的排在冲突前面，只有补充说明的排最后 */
const RANK: Record<RefreshProblem['kind'], number> = { error: 0, conflict: 1, notice: 2 }

/**
 * 顶栏右侧的全局刷新：数据来自课程状态（自动刷新、各处的同步都会更新它）和最近一次刷新（启动时的自动刷新或手动刷新）的结果。
 * 有失败、冲突或补充说明（notice）的课时显示「N 门课需要处理」，弹层里可以重试、看详情、去解决；notice 留到下次刷新。
 */
export default function GlobalRefresh(): React.JSX.Element {
  const navigate = useNavigate()
  const fb = useFeedback()
  const statuses = useCourses((s) => s.statuses)
  const state = useRefresh((s) => s.state)
  const nextAt = useRefresh((s) => s.auto?.nextAt ?? null)
  const waiting = useRefresh((s) => s.auto?.waiting)
  const results = useRefresh((s) => s.results)
  const finished = useRefresh((s) => s.finished)
  const [retrying, setRetrying] = useState<string[]>([])
  const [recovered, setRecovered] = useState<string[]>([])

  const names = new Map(statuses.map((s) => [s.course.id, s.course.name]))
  const nameOf = (id: string): string => names.get(id) ?? id

  // 上次刷新的补充说明（如未提交的文件被改名另存）
  const notices = new Map((results ?? []).flatMap((r) => (r.notice ? [[r.courseId, r.notice] as const] : [])))

  const rows: RefreshProblem[] = statuses.flatMap((s): RefreshProblem[] => {
    const id = s.course.id
    const base = { courseId: id, courseName: s.course.name }
    const notice = notices.get(id)
    if (retrying.includes(id)) return [{ ...base, kind: 'error', message: '', retrying: true, notice }]
    const p = problemOf(s)
    if (p) return [{ ...base, ...p, notice }]
    if (recovered.includes(id)) return [{ ...base, kind: 'error', message: '', recovered: true, notice }]
    if (notice) return [{ ...base, kind: 'notice', message: notice }]
    return []
  })
  rows.sort((a, b) => RANK[a.kind] - RANK[b.kind])
  const active = rows.filter((r) => !r.recovered).length

  // 问题都处理完后清掉「已同步 · 刚刚」，按钮回到空闲
  useEffect(() => {
    if (active === 0 && recovered.length > 0) setRecovered([])
  }, [active, recovered.length])

  const okIds = statuses.filter((s) => s.state.kind === 'ok' && !recovered.includes(s.course.id) && !notices.has(s.course.id)).map((s) => s.course.id)
  let okSummary: string | undefined
  if (results) {
    const ok = results.filter((r) => r.ok && okIds.includes(r.courseId))
    const pulled = ok.filter((r) => r.newCommits > 0).map((r) => `${nameOf(r.courseId)} 拉取了 ${r.newCommits} 个更新`)
    const latest = ok.filter((r) => r.newCommits === 0).map((r) => nameOf(r.courseId))
    const parts = [...pulled, ...(latest.length ? [`${latest.join('、')} 已是最新`] : [])]
    if (parts.length) okSummary = `${parts.join('；')}。`
  }

  const showNotice = (courseId: string, ok: boolean, notice: string): void =>
    fb.warning(`${nameOf(courseId)}${ok ? ' 已同步。' : '：'}${notice}`, { duration: 10 })

  // 每次刷新结束（启动时的自动刷新或手动刷新）都提示一次各课的 notice；挂载前就结束的不再提示
  const shownFinished = useRef(finished)
  useEffect(() => {
    if (finished === shownFinished.current) return
    shownFinished.current = finished
    for (const r of useRefresh.getState().results ?? []) if (r.notice) showNotice(r.courseId, r.ok, r.notice)
  }, [finished])

  const onRefresh = async (): Promise<void> => {
    setRecovered([])
    try {
      const res = await useRefresh.getState().refreshAll()
      if (res.every((r) => r.ok)) fb.success(res.length ? `${res.length} 门课都已同步到最新` : '刷新完成')
    } catch (err) {
      fb.error(err, '刷新失败')
    }
  }

  const onRetry = async (courseId: string): Promise<void> => {
    setRetrying((ids) => add(ids, courseId))
    try {
      const r = await useCourses.getState().sync(courseId)
      if (r.ok) setRecovered((ids) => add(ids, courseId))
      if (r.notice) showNotice(courseId, r.ok, r.notice)
    } catch (err) {
      fb.error(err, '同步失败', { courseId, courseName: nameOf(courseId) })
    } finally {
      setRetrying((ids) => ids.filter((x) => x !== courseId))
    }
  }

  const onShowDetail = (courseId: string): void => {
    const s = statuses.find((x) => x.course.id === courseId)
    if (s?.state.kind !== 'error') return
    openErrorDetail(new ApiError(s.state.message, s.state.detail), '同步失败', {
      courseId,
      courseName: s.course.name,
      context: state.lastAt ? `${s.course.name} · ${formatShortTime(state.lastAt, new Date())} 刷新时` : s.course.name,
      retry: { label: '重试同步', onClick: () => onRetry(courseId) }
    })
  }

  return (
    <RefreshButton
      running={state.running}
      progress={state.progress}
      lastAt={state.lastAt}
      nextAt={nextAt}
      nextWaiting={waiting && waitingLabel(waiting)}
      problems={rows}
      okCount={okIds.length}
      okSummary={okSummary}
      onRefresh={() => void onRefresh()}
      onRetry={(id) => void onRetry(id)}
      onShowDetail={onShowDetail}
      onResolve={(id) => navigate(`/conflicts/${encodeURIComponent(id)}`)}
      onManageCourses={() => navigate('/courses')}
    />
  )
}
