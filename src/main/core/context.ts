import { join } from 'node:path'
import type { AppEvent, Course, CourseSyncPhase, RefreshState } from '@shared/types'
import { ConfigStore } from './config'
import { UserError } from './errors'
import { createGitRunner, type GitRunner } from './gitRunner'

export interface SecretCodec {
  encrypt(plain: string): string
  decrypt(encoded: string): string
}

export interface ShellOps {
  /** 移到废纸篓（可恢复） */
  trash(absPath: string): Promise<void>
  reveal(absPath: string): void
  openPath(absPath: string): Promise<void>
  openExternal(url: string): Promise<void>
}

export interface BusyInfo {
  phase: CourseSyncPhase
  message: string
  percent?: number
}

export interface AppPaths {
  userData: string
  repos: string // 课程仓库根目录
  cache: string
  ssh: string // 应用专用 SSH 密钥与 known_hosts
  home: string
}

/** 主进程所有业务模块共享的上下文。core/ 下的模块不得 import electron，Electron 相关能力都从这里注入。 */
export interface AppContext {
  paths: AppPaths
  config: ConfigStore
  secrets: SecretCodec
  git: GitRunner
  shell: ShellOps
  emit(event: AppEvent): void
  fetch: typeof fetch
  now(): Date
  runtime: {
    busy: Map<string, BusyInfo> // courseId → 正在进行的操作
    refresh: RefreshState
  }
  /** 同一课程仓库上的写操作串行执行，避免 index.lock 冲突 */
  withCourseLock<T>(courseId: string, fn: () => Promise<T>): Promise<T>
}

export interface CreateContextOptions {
  userData: string
  home: string
  secrets: SecretCodec
  shell: ShellOps
  emit?: (event: AppEvent) => void
  fetch?: typeof fetch
  now?: () => Date
}

export function createContext(opts: CreateContextOptions): AppContext {
  const paths: AppPaths = {
    userData: opts.userData,
    repos: join(opts.userData, 'repos'),
    cache: join(opts.userData, 'cache'),
    ssh: join(opts.userData, 'ssh'),
    home: opts.home
  }
  const config = new ConfigStore(join(opts.userData, 'config.json'))
  const locks = new Map<string, Promise<unknown>>()

  const ctx: AppContext = {
    paths,
    config,
    secrets: opts.secrets,
    shell: opts.shell,
    emit: opts.emit ?? (() => {}),
    fetch: opts.fetch ?? fetch,
    now: opts.now ?? (() => new Date()),
    runtime: { busy: new Map(), refresh: { running: false, lastAt: config.get().lastRefreshAt } },
    git: createGitRunner({
      getSource: () => config.get().git,
      getAuth: () => {
        const c = config.get()
        return {
          token: getGithubToken(ctx),
          sshKeyPath: c.ssh.mode === 'default' ? null : c.ssh.keyPath,
          knownHostsPath: join(paths.ssh, 'known_hosts')
        }
      }
    }),
    withCourseLock(courseId, fn) {
      const prev = locks.get(courseId) ?? Promise.resolve()
      const next = prev.then(fn, fn)
      locks.set(
        courseId,
        next.catch(() => {})
      )
      return next
    }
  }
  return ctx
}

export function getGithubToken(ctx: AppContext): string | null {
  const enc = ctx.config.get().github.tokenEnc
  if (!enc) return null
  try {
    return ctx.secrets.decrypt(enc)
  } catch {
    return null
  }
}

export function getDeepseekKey(ctx: AppContext): string | null {
  const enc = ctx.config.get().deepseek.apiKeyEnc
  if (!enc) return null
  try {
    return ctx.secrets.decrypt(enc)
  } catch {
    return null
  }
}

export function requireCourse(ctx: AppContext, courseId: string): Course {
  const c = ctx.config.course(courseId)
  if (!c) throw new UserError('找不到该课程，可能已被移除')
  return c
}

export function setBusy(ctx: AppContext, courseId: string, info: BusyInfo | null): void {
  if (info) ctx.runtime.busy.set(courseId, info)
  else ctx.runtime.busy.delete(courseId)
}
