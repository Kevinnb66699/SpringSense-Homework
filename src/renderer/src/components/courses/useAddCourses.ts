import { useRef, useState } from 'react'
import type { CourseInspectResult, CourseSyncPhase, LocalFolderPlan, ParsedRepoUrl } from '@shared/types'
import { courseIdOf, parseRepoUrl, sameRepoUrl } from '@shared/githubUrl'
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
  /** 自己选的存放位置（null = 默认存放目录）；folderError：选的文件夹不能用的原因 */
  folder: LocalFolderPlan | null
  folderError: string | null
  choosingFolder: boolean
  /** 复用的仓库里 upstream 指向别处时，确认改成上面的课程库 */
  replaceUpstream: boolean
}

/** 复用的仓库里已有的 upstream 和填写的课程库不是同一个：要用户确认才会改 */
export function upstreamConflict(c: Pick<Candidate, 'folder' | 'upstreamUrl'>): boolean {
  const existing = c.folder?.mode === 'reuse' ? c.folder.upstreamUrl : null
  return !!existing && !!c.upstreamUrl.trim() && !sameRepoUrl(existing, c.upstreamUrl.trim())
}

/** 换掉或清掉选的文件夹时的课程库输入框：原来用的是那个仓库的 upstream 的话，换回识别到的课程库（不能带到别的文件夹去） */
function withoutFolderUpstream(c: Candidate): string {
  return c.folder?.upstreamUrl && c.upstreamUrl === c.folder.upstreamUrl ? (c.inspect?.upstreamUrl ?? '') : c.upstreamUrl
}

/** 复用的仓库里已有的 upstream 和自动识别到的课程库不是同一个（现在用的是仓库里的）：提示一下，可以改用识别到的 */
export function detectedDiffers(c: Pick<Candidate, 'folder' | 'inspect'>): boolean {
  const existing = c.folder?.mode === 'reuse' ? c.folder.upstreamUrl : null
  const detected = c.inspect?.upstreamUrl
  return !!existing && !!detected && !sameRepoUrl(existing, detected)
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
  updateCandidate(id: string, patch: Partial<Pick<Candidate, 'upstreamUrl' | 'name' | 'replaceUpstream'>>): void
  /** 弹出选择文件夹的对话框，检查这门课能不能放在那里 */
  chooseFolder(id: string): void
  /** 改回默认存放目录 */
  resetFolder(id: string): void
}

/** 作业库不分大小写（和主进程一样）：只是大小写不同的链接算已添加 / 重复 */
function parseRows(text: string, existingIds: string[]): InputRow[] {
  const existing = new Set(existingIds.map((x) => x.toLowerCase()))
  const seen = new Set<string>()
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const parsed = parseRepoUrl(line)
      if (!parsed) return { line, parsed }
      const key = courseIdOf(parsed).toLowerCase()
      const skip = existing.has(key) ? '已经添加过，将跳过' : seen.has(key) ? '重复的链接，将跳过' : undefined
      seen.add(key)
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
        ? [
            {
              id: courseIdOf(r.parsed),
              url: r.line,
              parsed: r.parsed,
              inspecting: true,
              inspect: null,
              inspectError: null,
              upstreamUrl: '',
              name: '',
              folder: null,
              folderError: null,
              choosingFolder: false,
              replaceUpstream: false
            }
          ]
        : []
    )
    setCandidates(list)
    setStep('inspect')
    for (const c of list) {
      api.courses.inspect(c.url).then(
        (res) =>
          gen.current === my &&
          // 已经选了自己的仓库、用了它的 upstream：不被识别结果覆盖
          setCandidates((cs) =>
            cs.map((x) => (x.id === c.id ? { ...x, inspecting: false, inspect: res, upstreamUrl: x.folder?.upstreamUrl ? x.upstreamUrl : (res.upstreamUrl ?? '') } : x))
          ),
        (err) => gen.current === my && updateCandidate(c.id, { inspecting: false, inspectError: err instanceof Error ? err.message : String(err) })
      )
    }
  }

  const chooseFolder = async (id: string): Promise<void> => {
    const my = gen.current
    const c = candidates.find((x) => x.id === id)
    if (!c) return
    updateCandidate(id, { choosingFolder: true, folderError: null })
    try {
      const picked = await api.app.pickFolder({ title: `选择「${c.parsed.repo}」放在哪里（可以选你电脑上已有的这个仓库）` })
      if (gen.current !== my) return
      if (!picked) return updateCandidate(id, { choosingFolder: false })
      const plan = await api.courses.inspectFolder({ originUrl: c.inspect?.normalizedUrl ?? c.url }, picked)
      if (gen.current !== my) return
      // 你仓库里已有的 upstream 优先（你自己的设置）；之后改成别的课程库要确认。认不出的地址（本地路径等）不填进输入框，留空时照样用它
      const own = plan.upstreamUrl && parseRepoUrl(plan.upstreamUrl) ? plan.upstreamUrl : null
      setCandidates((cs) =>
        cs.map((x) =>
          x.id === id ? { ...x, choosingFolder: false, folder: plan, replaceUpstream: false, upstreamUrl: own ?? withoutFolderUpstream(x) } : x
        )
      )
    } catch (err) {
      if (gen.current !== my) return
      const folderError = err instanceof Error ? err.message : String(err)
      setCandidates((cs) =>
        cs.map((x) =>
          x.id === id ? { ...x, choosingFolder: false, folder: null, folderError, replaceUpstream: false, upstreamUrl: withoutFolderUpstream(x) } : x
        )
      )
    }
  }

  const resetFolder = (id: string): void =>
    setCandidates((cs) =>
      cs.map((x) => (x.id === id ? { ...x, folder: null, folderError: null, replaceUpstream: false, upstreamUrl: withoutFolderUpstream(x) } : x))
    )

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
          name: c.name.trim() || undefined,
          localPath: c.folder?.localPath,
          // 只在现在确实有冲突时传：勾过之后又清空或改回了课程库链接，不能拿旧的确认去改你的仓库
          replaceUpstream: (upstreamConflict(c) && c.replaceUpstream) || undefined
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
      candidates.every(
        (c) =>
          !c.inspecting &&
          !c.choosingFolder &&
          !c.folderError &&
          (!c.upstreamUrl.trim() || parseRepoUrl(c.upstreamUrl)) &&
          (!upstreamConflict(c) || c.replaceUpstream)
      ) &&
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
    updateCandidate,
    chooseFolder: (id) => void chooseFolder(id),
    resetFolder
  }
}
