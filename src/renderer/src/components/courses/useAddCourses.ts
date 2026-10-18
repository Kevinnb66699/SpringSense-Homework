import { useRef, useState } from 'react'
import type { CourseInspectResult, CourseSyncPhase, ParsedRepoUrl } from '@shared/types'
import { courseIdOf, parseRepoUrl } from '@shared/githubUrl'
import { api, ApiError } from '../../lib/api'
import { useAppEvent } from '../../lib/useAppEvent'
import { useAssignments } from '../../store/assignments'

export interface InputRow {
  line: string
  parsed: ParsedRepoUrl | null
  /** 不会被添加的原因（已添加 / 重复） */
  skip?: string
}

export interface Candidate {
  id: string
  url: string
  parsed: ParsedRepoUrl
  inspecting: boolean
  inspect: CourseInspectResult | null
  inspectError: string | null
  /** 可编辑：课程库链接、显示名称 */
  upstreamUrl: string
  name: string
}

export interface AddProgress {
  state: 'waiting' | 'running' | 'done' | 'failed' | 'skipped'
  message?: string
  percent?: number
  /** 当前阶段：clone 下载作业库 → fetch 关联课程库 → merge 拉取课程更新 */
  phase?: CourseSyncPhase
  error?: string
  detail?: string
  /** 完成后发现的作业数 */
  assignments?: number
}

export type AddStep = 'input' | 'inspect' | 'adding'

export interface AddCoursesFlow {
  open: boolean
  step: AddStep
  text: string
  rows: InputRow[]
  candidates: Candidate[]
  progress: Record<string, AddProgress>
  /** 正在逐个添加（此时不能关闭） */
  running: boolean
  canNext: boolean
  canStart: boolean
  openModal(): void
  close(): void
  setText(text: string): void
  next(): void
  back(): void
  start(): void
  updateCandidate(id: string, patch: Partial<Pick<Candidate, 'upstreamUrl' | 'name'>>): void
}

function parseRows(text: string, existingIds: string[]): InputRow[] {
  const seen = new Set<string>()
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const parsed = parseRepoUrl(line)
      if (!parsed) return { line, parsed }
      const id = courseIdOf(parsed)
      const skip = existingIds.includes(id) ? '已经添加过，将跳过' : seen.has(id) ? '重复的链接，将跳过' : undefined
      seen.add(id)
      return { line, parsed, skip }
    })
}

/** 添加课程弹窗的流程：粘贴链接 → 检测课程库 → 逐个下载 */
export function useAddCourses(existingIds: string[]): AddCoursesFlow {
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<AddStep>('input')
  const [text, setText] = useState('')
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [progress, setProgress] = useState<Record<string, AddProgress>>({})
  const [running, setRunning] = useState(false)
  const gen = useRef(0)

  // 下载进度来自 course-status 事件
  useAppEvent(['course-status'], (e) => {
    if (e.type !== 'course-status' || e.status.state.kind !== 'busy') return
    const { message, percent, phase } = e.status.state
    const id = e.status.course.id
    setProgress((p) => (p[id]?.state === 'running' ? { ...p, [id]: { ...p[id], message, percent, phase } } : p))
  })

  const rows = parseRows(text, existingIds)
  const updateCandidate = (id: string, patch: Partial<Candidate>): void =>
    setCandidates((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)))

  const next = (): void => {
    const my = ++gen.current
    const list: Candidate[] = rows.flatMap((r) =>
      r.parsed && !r.skip
        ? [{ id: courseIdOf(r.parsed), url: r.line, parsed: r.parsed, inspecting: true, inspect: null, inspectError: null, upstreamUrl: '', name: '' }]
        : []
    )
    setCandidates(list)
    setStep('inspect')
    for (const c of list) {
      api.courses.inspect(c.url).then(
        (res) => gen.current === my && updateCandidate(c.id, { inspecting: false, inspect: res, upstreamUrl: res.upstreamUrl ?? '' }),
        (err) => gen.current === my && updateCandidate(c.id, { inspecting: false, inspectError: err instanceof Error ? err.message : String(err) })
      )
    }
  }

  const start = async (): Promise<void> => {
    setStep('adding')
    setRunning(true)
    const todo = candidates.filter((c) => !c.inspect?.alreadyAdded)
    const initial: Record<string, AddProgress> = {}
    for (const c of candidates) initial[c.id] = { state: c.inspect?.alreadyAdded ? 'skipped' : 'waiting' }
    setProgress(initial)
    const added: string[] = []
    for (const c of todo) {
      setProgress((p) => ({ ...p, [c.id]: { state: 'running', message: '正在准备' } }))
      // 与自动识别结果相同时连同来源一起传（记为"自动识别"，主进程不再重新识别）；留空 = 只按 fork 来源识别
      const upstream = c.upstreamUrl.trim()
      const detected = !!upstream && upstream === c.inspect?.upstreamUrl ? c.inspect.upstreamFrom : null
      try {
        await api.courses.add({
          originUrl: c.inspect?.normalizedUrl ?? c.url,
          upstreamUrl: upstream || null,
          upstreamFrom: detected ?? undefined,
          name: c.name.trim() || undefined
        })
        added.push(c.id)
        setProgress((p) => ({ ...p, [c.id]: { state: 'done' } }))
      } catch (err) {
        const detail = err instanceof ApiError ? err.detail : undefined
        setProgress((p) => ({ ...p, [c.id]: { state: 'failed', error: err instanceof Error ? err.message : String(err), detail } }))
      }
    }
    if (added.length > 0) {
      await useAssignments.getState().load()
      const items = useAssignments.getState().items
      setProgress((p) => {
        const out = { ...p }
        for (const id of added) out[id] = { ...out[id], assignments: items.filter((a) => a.courseId === id && !a.hidden).length }
        return out
      })
    }
    setRunning(false)
  }

  return {
    open,
    step,
    text,
    rows,
    candidates,
    progress,
    running,
    canNext: rows.length > 0 && rows.every((r) => r.parsed) && rows.some((r) => !r.skip),
    canStart:
      candidates.every((c) => !c.inspecting && (!c.upstreamUrl.trim() || parseRepoUrl(c.upstreamUrl))) &&
      candidates.some((c) => !c.inspect?.alreadyAdded),
    openModal: () => setOpen(true),
    close() {
      if (running) return
      gen.current++
      setOpen(false)
      setStep('input')
      setText('')
      setCandidates([])
      setProgress({})
    },
    setText,
    next,
    back() {
      gen.current++
      setStep('input')
    },
    start: () => void start(),
    updateCandidate
  }
}
