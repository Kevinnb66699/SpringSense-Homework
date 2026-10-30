import { useRef, useState } from 'react'
import type { CourseInspectResult, CourseStatus, CourseSyncPhase, FolderScan, FolderScanItem, LocalFolderPlan, ParsedRepoUrl } from '@shared/types'
import { buildRepoUrl, courseIdOf, parseRepoUrl, sameRepoUrl } from '@shared/githubUrl'
import { api, ApiError } from '../../lib/api'
import { useAppEvent } from '../../lib/useAppEvent'
import { useAssignments } from '../../store/assignments'
import { leftBehind, oldFolderGone, relocateBlockedReason } from './relocation'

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
  /** 要不要添加（粘贴链接的总是要；从文件夹找到的可以不勾）；touched：用户自己勾过，识别结果不再改它 */
  selected: boolean
  touched: boolean
}

/** 从文件夹添加时找到的、已添加课程的仓库：改用这个文件夹（courses.relocate） */
export interface Move {
  /** 课程 id */
  id: string
  name: string
  /** 课程现在的文件夹 */
  from: string
  /** 课程现在用的课程库 */
  courseUpstream: string | null
  folder: LocalFolderPlan
  /** 现在不能换的原因（自动暂存没恢复、有冲突、正在同步），见 relocateBlockedReason；不能换的不勾 */
  blocked: string | null
  /** 原来的文件夹里应用之后不再管的东西（没推送的提交、没提交的修改） */
  leftBehind: string[]
  /** 原来的文件夹已经找不到了 */
  oldGone: boolean
  selected: boolean
  /** 你仓库里的 upstream 指向别处时，确认改成课程用的课程库 */
  replaceUpstream: boolean
}

/** 你仓库里已有的 upstream 和课程用的课程库不是同一个：要用户确认才会改 */
export function moveConflict(m: Pick<Move, 'folder' | 'courseUpstream'>): boolean {
  return !!m.folder.upstreamUrl && !!m.courseUpstream && !sameRepoUrl(m.folder.upstreamUrl, m.courseUpstream)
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
/** links：粘贴作业库链接；folders：选电脑上已有的仓库文件夹，按 .git 里的 origin / upstream 认出作业库和课程库 */
export type AddMode = 'links' | 'folders'

export interface AddCoursesFlow {
  open: boolean
  step: AddStep
  mode: AddMode
  text: string
  rows: InputRow[]
  candidates: Candidate[]
  /** 从文件夹添加：已添加的课程改用找到的文件夹 */
  moves: Move[]
  /** 从文件夹添加：已经在用的、不能用的仓库（只显示） */
  others: FolderScanItem[]
  /** 开始时要改用文件夹的课程（第三步按这一份显示，不随课程之后的状态变） */
  startedMoves: Move[]
  /** 正在扫描选的文件夹；scanError：扫描失败的原因 */
  scanning: boolean
  scanError: string | null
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
  updateCandidate(id: string, patch: Partial<Pick<Candidate, 'upstreamUrl' | 'name' | 'replaceUpstream' | 'selected'>>): void
  updateMove(id: string, patch: Partial<Pick<Move, 'selected' | 'replaceUpstream'>>): void
  /** 选电脑上已有的仓库文件夹（可以选放着几门课的上级文件夹、一次选几个），认出里面的作业库 */
  fromFolders(): void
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

/** 课程库在已知的老师组织下（teachers 是小写的组织名） */
export function teacherRepo(url: string | null | undefined, teachers: Set<string>): boolean {
  const owner = url ? parseRepoUrl(url)?.owner : undefined
  return !!owner && teachers.has(owner.toLowerCase())
}

/** 仓库 origin 用的是 GitHub 的 SSH 主机别名（git@github-school:…）时改成 github.com 的写法：和粘贴链接一样能识别课程库、打开网页 */
function githubForm(origin: string): ParsedRepoUrl | null {
  const p = parseRepoUrl(origin)
  if (!p || p.host === 'github.com') return p
  const gh = { ...p, host: 'github.com' }
  return sameRepoUrl(origin, buildRepoUrl(gh, p.protocol)) ? gh : p
}

/** 新的候选课程（还在检测课程库） */
function candidate(url: string, parsed: ParsedRepoUrl, folder: LocalFolderPlan | null = null, selected = true): Candidate {
  // 你仓库里已有的 upstream 优先（你自己的设置）；认不出的地址（本地路径等）不填进输入框，留空时照样用它
  const own = folder?.upstreamUrl && parseRepoUrl(folder.upstreamUrl) ? folder.upstreamUrl : null
  return {
    id: courseIdOf(parsed),
    url,
    parsed,
    inspecting: true,
    inspect: null,
    inspectError: null,
    upstreamUrl: own ?? '',
    name: '',
    folder,
    folderError: null,
    choosingFolder: false,
    replaceUpstream: false,
    selected,
    touched: false
  }
}

/** 添加课程弹窗的流程：粘贴链接（或选已有的仓库文件夹）→ 检测课程库 → 逐个下载（或改用文件夹） */
export function useAddCourses(statuses: CourseStatus[]): AddCoursesFlow {
  const existingIds = statuses.map((s) => s.course.id)
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<AddStep>('input')
  const [mode, setMode] = useState<AddMode>('links')
  const [text, setText] = useState('')
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [moves, setMoves] = useState<Move[]>([])
  const [startedMoves, setStartedMoves] = useState<Move[]>([])
  const [others, setOthers] = useState<FolderScanItem[]>([])
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState<string | null>(null)
  /** 已知的老师组织（小写，scanFolders 给的）：从文件夹找到的仓库，课程库在这些组织下才默认勾上 */
  const teachers = useRef(new Set<string>())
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
    setCandidates((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch, ...('selected' in patch ? { touched: true } : {}) } : c)))

  /** 检测每门课的课程库（GitHub 记录的 fork 来源，或老师组织下的同名仓库） */
  const inspectAll = (list: Candidate[], my: number): void => {
    for (const c of list) {
      api.courses.inspect(c.url).then(
        (res) =>
          gen.current === my &&
          setCandidates((cs) =>
            cs.map((x) =>
              x.id === c.id
                ? {
                    ...x,
                    inspecting: false,
                    inspect: res,
                    // 已经选了自己的仓库、用了它的 upstream：不被识别结果覆盖
                    upstreamUrl: x.folder?.upstreamUrl ? x.upstreamUrl : (res.upstreamUrl ?? ''),
                    // 从文件夹找到的：认出了老师的课程库（老师组织下的同名仓库，或 fork 自已知的老师组织）才像作业库，默认勾上（用户自己勾过的不改）
                    selected: x.touched ? x.selected : x.selected || res.upstreamFrom === 'same-name' || teacherRepo(res.upstreamUrl, teachers.current)
                  }
                : x
            )
          ),
        (err) => gen.current === my && setCandidates((cs) => cs.map((x) => (x.id === c.id ? { ...x, inspecting: false, inspectError: err instanceof Error ? err.message : String(err) } : x)))
      )
    }
  }

  const next = (): void => {
    const my = ++gen.current
    const list: Candidate[] = rows.flatMap((r) => (r.parsed && !r.skip ? [candidate(r.line, r.parsed)] : []))
    setMode('links')
    setCandidates(list)
    setMoves([])
    setOthers([])
    // 还在扫描的文件夹结果不要了（gen 已经变了，它不会再把 scanning 改回去）
    setScanning(false)
    setScanError(null)
    setStep('inspect')
    inspectAll(list, my)
  }

  const fromFolders = async (): Promise<void> => {
    if (running || scanning) return
    const before = gen.current
    const picked = await api.app.pickFolders({ title: '选择课程的仓库文件夹（可以选放着课程的上级文件夹，会往下找两层；也可以按住 ⌘ 选几个）' })
    // 取消了：留在原来的地方（正在检测的课程库照常回来）
    if (gen.current !== before || picked.length === 0) return
    setScanError(null)
    setOpen(true)
    setScanning(true)
    let scan: FolderScan
    try {
      scan = await api.courses.scanFolders(picked)
    } catch (err) {
      // 读不了：留在原来的地方（正在检测的课程库照常回来），说明原因
      if (gen.current === before) {
        setScanning(false)
        setScanError(err instanceof Error ? err.message : String(err))
      }
      return
    }
    // 扫描期间关了弹窗、点了上一步 / 下一步：结果不要了
    if (gen.current !== before) return
    const my = ++gen.current
    setScanning(false)
    const { items, teacherOwners } = scan
    teachers.current = new Set(teacherOwners.map((o) => o.toLowerCase()))
    const list = items.flatMap((i) => {
      const parsed = i.action === 'add' && i.plan && i.originUrl ? githubForm(i.originUrl) : null
      // 直接选的仓库是要添加的；在上级文件夹里找到的，仓库里的 upstream 是老师的课程库才勾上，否则等认出老师的课程库再勾
      return parsed && i.plan
        ? [candidate(buildRepoUrl(parsed, parsed.protocol), parsed, i.plan, i.direct || teacherRepo(i.plan.upstreamUrl, teachers.current))]
        : []
    })
    setMode('folders')
    setCandidates(list)
    setMoves(
      items.flatMap((i) => {
        if (i.action !== 'relocate' || !i.course || !i.plan) return []
        // blocked 等按课程现在的状态算（见 liveMoves）：正在同步的先显示不能换，同步完了自动勾上
        return [
          {
            id: i.course.id,
            name: i.course.name,
            from: i.course.localPath,
            courseUpstream: i.course.upstreamUrl,
            folder: i.plan,
            blocked: null,
            leftBehind: [],
            oldGone: false,
            selected: true,
            replaceUpstream: false
          }
        ]
      })
    )
    setOthers(items.filter((i) => i.action === 'current' || i.action === 'skip'))
    setStep('inspect')
    inspectAll(list, my)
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

  /** 「不能换」「留下的东西」按课程现在的状态算（扫描之后同步完了、或者开始同步了，马上反映出来） */
  const liveMoves = moves.map((m) => {
    const status = statuses.find((s) => s.course.id === m.id) ?? null
    const blocked = relocateBlockedReason(status)
    return { ...m, blocked, leftBehind: leftBehind(status), oldGone: oldFolderGone(status), selected: m.selected && !blocked }
  })

  const start = async (): Promise<void> => {
    if (running || scanning) return
    // 开始之后，还没回来的课程库检测结果不再改列表（不会把没勾的勾上、显示成一直等待）
    gen.current++
    setStep('adding')
    setRunning(true)
    const chosen = candidates.filter((c) => c.selected)
    const todo = chosen.filter((c) => !c.inspect?.alreadyAdded)
    const moving = liveMoves.filter((m) => m.selected)
    setStartedMoves(moving)
    const initial: Record<string, AddProgress> = {}
    for (const c of chosen) initial[c.id] = { state: c.inspect?.alreadyAdded ? 'skipped' : 'waiting' }
    for (const m of moving) initial[m.id] = { state: 'waiting' }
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
    let moved = 0
    for (const m of moving) {
      setProgress((p) => ({ ...p, [m.id]: { state: 'running', message: '正在改用这个文件夹' } }))
      try {
        // 只在现在确实有冲突时传（见上面添加时的说明）
        await api.courses.relocate(m.id, m.folder.localPath, { replaceUpstream: (moveConflict(m) && m.replaceUpstream) || undefined })
        moved++
        setProgress((p) => ({ ...p, [m.id]: { state: 'done' } }))
      } catch (err) {
        const detail = err instanceof ApiError ? err.detail : undefined
        setProgress((p) => ({ ...p, [m.id]: { state: 'failed', error: err instanceof Error ? err.message : String(err), detail } }))
      }
    }
    if (moved > 0 && added.length === 0) await useAssignments.getState().load()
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

  const chosen = candidates.filter((c) => c.selected)
  const moving = liveMoves.filter((m) => m.selected)
  return {
    open,
    step,
    mode,
    text,
    rows,
    candidates,
    moves: liveMoves,
    others,
    startedMoves,
    scanning,
    scanError,
    progress,
    running,
    canNext: rows.length > 0 && rows.every((r) => r.parsed) && rows.some((r) => !r.skip),
    canStart:
      !scanning &&
      // 从文件夹找到的：都检测完再开始（检测完可能会自动勾上）
      (mode === 'links' || candidates.every((c) => !c.inspecting)) &&
      chosen.every(
        (c) =>
          !c.inspecting &&
          !c.choosingFolder &&
          !c.folderError &&
          (!c.upstreamUrl.trim() || parseRepoUrl(c.upstreamUrl)) &&
          (!upstreamConflict(c) || c.replaceUpstream)
      ) &&
      moving.every((m) => !m.blocked && (!moveConflict(m) || m.replaceUpstream)) &&
      (chosen.some((c) => !c.inspect?.alreadyAdded) || moving.length > 0),
    openModal: () => setOpen(true),
    close() {
      if (running) return
      gen.current++
      setOpen(false)
      setStep('input')
      setMode('links')
      setText('')
      setCandidates([])
      setMoves([])
      setStartedMoves([])
      setOthers([])
      setScanning(false)
      setScanError(null)
      setProgress({})
    },
    setText,
    next,
    back() {
      gen.current++
      setStep('input')
      setMode('links')
      setScanning(false)
      setScanError(null)
    },
    start: () => void start(),
    updateCandidate,
    updateMove: (id, patch) => setMoves((ms) => ms.map((m) => (m.id === id ? { ...m, ...patch } : m))),
    fromFolders: () => void fromFolders(),
    chooseFolder: (id) => void chooseFolder(id),
    resetFolder
  }
}
