import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { AssignmentOverride, ConflictKind, Course, CourseDeadlineRule, GitSource, MenuBarSettings, ReminderSettings, SshMode } from '@shared/types'

export interface CourseRuntimeState {
  /** 应用为了合并而自动暂存（stash）了未提交修改、尚未恢复 */
  stashPending?: boolean
  /** 那次暂存是为了合并作业库（origin）：之后再恢复、恢复时冲突，说的是作业库的提交。没有 = 课程库（以前的版本不记） */
  stashSource?: 'origin'
  lastSyncAt?: string
  lastError?: { message: string; detail?: string }
  /** 冲突发生时记录的完整文件列表（已解决的文件不再出现在 git 的 unmerged 列表里，需要靠它显示"已解决 ✓"） */
  conflict?: {
    kind: ConflictKind
    source: 'upstream' | 'origin'
    files: string[]
    /** 刷新时合并作业库（origin）出的冲突，不是推送前的合并：解决完不接着推送（你没点推送） */
    refresh?: boolean
  }
  /** 合并冲突时为合并改名挪开的文件 [原路径, 新路径]；完成或放弃合并后原路径空着的改回原名 */
  movedAside?: [string, string][]
  /** 添加课程后第一次下载还没完成（中途退出了应用的话，下次同步接着下载，见 canReclone） */
  pendingClone?: boolean
}

export interface AppConfig {
  version: 1
  courses: Course[]
  git: { source: GitSource; systemPath: string | null }
  github: { tokenEnc: string | null; tokenSource: 'manual' | 'gh' | null; login: string | null; scopes: string[] }
  ssh: { mode: SshMode; keyPath: string | null; verifiedLogin?: string | null }
  /**
   * apiKeyEnc / model / baseUrl：DeepSeek 官方（旧版本也只认这几项）；providers：用户添加的兼容 OpenAI 接口的供应商；
   * providerId：当前用的供应商，没有 = 官方（见 aiProvider.ts）；relayDevice：这台电脑在免费转发那里的随机编号
   */
  deepseek: {
    apiKeyEnc: string | null
    model: string
    baseUrl: string
    providerId?: string
    relayDevice?: string
    providers?: { id: string; name: string; baseUrl: string; model: string; apiKeyEnc: string | null; jsonMode?: boolean }[]
  }
  identity: { name: string | null; email: string | null }
  /** 新课程的默认存放目录；null = userData/repos */
  reposRoot: string | null
  /** key = `${courseId}/${dir}` */
  overrides: Record<string, AssignmentOverride>
  courseState: Record<string, CourseRuntimeState>
  lastRefreshAt: string | null
  /** 每隔多少分钟自动刷新；0 = 关闭，没有 = 默认值（见 shared/autoRefresh.ts）。旧版本不认识它，写配置时原样保留 */
  autoRefreshMinutes?: number
  /*
   * 下面三项是后来加的，都可以没有（旧版本读写配置时原样保留它不认识的顶层字段）。
   * 备忘不放进 overrides：旧版本的 setOverride 会按它认识的字段重建手动设置，热更新退回旧版本后改一下截止时间备忘就没了。
   */
  /** 截止提醒的设置；没有 = 默认（开，提前 1 天和 2 小时，见 reminders.ts） */
  reminders?: ReminderSettings
  /** 已经发过的截止提醒：key = 作业 key；deadline = 当时的截止时间（改了就按新的重新提醒）；leads = 发过的提前量（分钟） */
  remindersSent?: Record<string, { deadline: string; leads: number[] }>
  /**
   * 旧版本（0.2.5）的作业备忘：key = `${courseId}/${dir}`。现在的备忘录存在 memos.json（memos.ts），这些已经搬过去；
   * 不再写新的，也不因为搬过就删（热更新退回 0.2.5 时它还读这一项；移除课程时照旧删掉那门课的）
   */
  memos?: Record<string, string>
  /** 同意过把作业文件发送给哪些 AI 供应商（AI 检查，见 aiCheck.ts 的 consentId）；旧版本不认识，原样保留 */
  aiCheckConsent?: string[]
  /**
   * AI 检查（和一键订正）里你取消勾选的文件和子文件夹：key = 作业 key，子文件夹以 / 结尾（见 shared/aiCheckSelect.ts）。
   * 不放进 overrides（理由同备忘）；旧版本不认识，原样保留（热更新退回旧版本时只是都发）。移除课程时删掉那门课的
   */
  aiCheckExclude?: Record<string, string[]>
  /** 备忘录：打了勾的马上排到最下面（true）还是留在原处、离开页面后收进「已完成」（false）；没有 = 还没选过，第一次打勾时问。旧版本不认识，原样保留 */
  memoAutoSort?: boolean
  /** 菜单栏图标和 Dock 角标（macOS）；没有 = 都开（见 upcoming.ts）。旧版本不认识，原样保留 */
  menuBar?: MenuBarSettings
  /** 第一次打开时的引导放过了（见 guide.ts）；没有 = 还没放过（老用户第一次用这个版本时也放一次）。旧版本不认识，原样保留 */
  guideTourSeen?: boolean
  /**
   * 每门课的默认截止时间（key = Course.id，见 courseDeadlines.ts）：README 里没写截止时间的作业按它算。
   * 不放进 overrides（理由同备忘）；旧版本不认识，原样保留（热更新退回旧版本时只是不用它）。移除课程时删掉那门课的
   */
  courseDeadlines?: Record<string, CourseDeadlineRule>
  /** 「笔记」页自己选的文件夹（见 notes.ts）；没有 = 默认的「~/SpringSense 笔记」。旧版本不认识，原样保留 */
  notesFolder?: string
}

export function defaultConfig(): AppConfig {
  return {
    version: 1,
    courses: [],
    git: { source: 'bundled', systemPath: null },
    github: { tokenEnc: null, tokenSource: null, login: null, scopes: [] },
    ssh: { mode: 'default', keyPath: null },
    deepseek: { apiKeyEnc: null, model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com' },
    identity: { name: null, email: null },
    reposRoot: null,
    overrides: {},
    courseState: {},
    lastRefreshAt: null
  }
}

/** 按添加的先后排（写文件时复用的课程单独存，读回来要合并回原来的顺序） */
function byAddedAt(a: Course, b: Course): number {
  return a.addedAt < b.addedAt ? -1 : a.addedAt > b.addedAt ? 1 : 0
}

/**
 * 单个 JSON 文件的配置存储：内存缓存 + 原子写入（写临时文件再 rename）。
 * 复用的课程（你自己的仓库，Course.reused）和它们的运行状态在文件里单独存成 reusedCourses / reusedCourseState：不认识 reused 的旧版本代码
 * （热更新启动失败时会退回旧版本）看不到它们，就不会把你的仓库当成应用自己的副本去改 origin、写提交身份或移到废纸篓，
 * 重新添加同一门课时也删不掉它们的运行状态（如自动暂存）；旧版本写配置时会原样保留这两个字段。
 */
export class ConfigStore {
  private data: AppConfig

  constructor(private readonly file: string) {
    this.data = this.load()
  }

  private load(): AppConfig {
    const base = defaultConfig()
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<AppConfig> & {
        reusedCourses?: Course[]
        reusedCourseState?: Record<string, CourseRuntimeState>
      }
      const { reusedCourses, reusedCourseState, ...rest } = raw
      const courses = raw.courses ?? []
      // 旧版本可能又添加了同一门课（它看不到复用的那份）：以它为准，复用的那份连同运行状态一起不要
      const reused = (reusedCourses ?? []).filter((r) => !courses.some((c) => c.id.toLowerCase() === r.id.toLowerCase()))
      const courseState = { ...raw.courseState }
      for (const r of reused) if (reusedCourseState?.[r.id]) courseState[r.id] = reusedCourseState[r.id]
      return {
        ...base,
        ...rest,
        git: { ...base.git, ...raw.git },
        github: { ...base.github, ...raw.github },
        ssh: { ...base.ssh, ...raw.ssh },
        deepseek: { ...base.deepseek, ...raw.deepseek },
        identity: { ...base.identity, ...raw.identity },
        overrides: raw.overrides ?? {},
        courseState,
        courses: reused.length ? [...courses, ...reused].sort(byAddedAt) : courses
      }
    } catch {
      return base
    }
  }

  /** 只读视图；修改请用 update() */
  get(): Readonly<AppConfig> {
    return this.data
  }

  update(mutate: (draft: AppConfig) => void): Readonly<AppConfig> {
    const draft = structuredClone(this.data)
    mutate(draft)
    this.data = draft
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    const reusedIds = new Set(draft.courses.filter((c) => c.reused).map((c) => c.id))
    const file = {
      ...draft,
      courses: draft.courses.filter((c) => !c.reused),
      reusedCourses: draft.courses.filter((c) => c.reused),
      courseState: Object.fromEntries(Object.entries(draft.courseState).filter(([id]) => !reusedIds.has(id))),
      reusedCourseState: Object.fromEntries(Object.entries(draft.courseState).filter(([id]) => reusedIds.has(id)))
    }
    writeFileSync(tmp, JSON.stringify(file, null, 2), 'utf8')
    renameSync(tmp, this.file)
    return this.data
  }

  course(id: string): Course | undefined {
    return this.data.courses.find((c) => c.id === id)
  }
}
