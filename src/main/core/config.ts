import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { AssignmentOverride, ConflictKind, Course, GitSource, SshMode } from '@shared/types'

export interface CourseRuntimeState {
  /** 应用为了合并而自动暂存（stash）了未提交修改、尚未恢复 */
  stashPending?: boolean
  lastSyncAt?: string
  lastError?: { message: string; detail?: string }
  /** 冲突发生时记录的完整文件列表（已解决的文件不再出现在 git 的 unmerged 列表里，需要靠它显示"已解决 ✓"） */
  conflict?: { kind: ConflictKind; source: 'upstream' | 'origin'; files: string[] }
  /** 合并冲突时为合并改名挪开的文件 [原路径, 新路径]；完成或放弃合并后原路径空着的改回原名 */
  movedAside?: [string, string][]
}

export interface AppConfig {
  version: 1
  courses: Course[]
  git: { source: GitSource; systemPath: string | null }
  github: { tokenEnc: string | null; tokenSource: 'manual' | 'gh' | null; login: string | null; scopes: string[] }
  ssh: { mode: SshMode; keyPath: string | null; verifiedLogin?: string | null }
  /**
   * apiKeyEnc / model / baseUrl：DeepSeek 官方（旧版本也只认这几项）；providers：用户添加的兼容 OpenAI 接口的供应商；
   * providerId：当前用的供应商，没有 = 官方（见 aiProvider.ts）
   */
  deepseek: {
    apiKeyEnc: string | null
    model: string
    baseUrl: string
    providerId?: string
    providers?: { id: string; name: string; baseUrl: string; model: string; apiKeyEnc: string | null; jsonMode?: boolean }[]
  }
  identity: { name: string | null; email: string | null }
  /** key = `${courseId}/${dir}` */
  overrides: Record<string, AssignmentOverride>
  courseState: Record<string, CourseRuntimeState>
  lastRefreshAt: string | null
}

export function defaultConfig(): AppConfig {
  return {
    version: 1,
    courses: [],
    git: { source: 'bundled', systemPath: null },
    github: { tokenEnc: null, tokenSource: null, login: null, scopes: [] },
    ssh: { mode: 'default', keyPath: null },
    deepseek: { apiKeyEnc: null, model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com' },
    identity: { name: null, email: null },
    overrides: {},
    courseState: {},
    lastRefreshAt: null
  }
}

/** 单个 JSON 文件的配置存储：内存缓存 + 原子写入（写临时文件再 rename） */
export class ConfigStore {
  private data: AppConfig

  constructor(private readonly file: string) {
    this.data = this.load()
  }

  private load(): AppConfig {
    const base = defaultConfig()
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<AppConfig>
      return {
        ...base,
        ...raw,
        git: { ...base.git, ...raw.git },
        github: { ...base.github, ...raw.github },
        ssh: { ...base.ssh, ...raw.ssh },
        deepseek: { ...base.deepseek, ...raw.deepseek },
        identity: { ...base.identity, ...raw.identity },
        overrides: raw.overrides ?? {},
        courseState: raw.courseState ?? {},
        courses: raw.courses ?? []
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
    writeFileSync(tmp, JSON.stringify(draft, null, 2), 'utf8')
    renameSync(tmp, this.file)
    return this.data
  }

  course(id: string): Course | undefined {
    return this.data.courses.find((c) => c.id === id)
  }
}
