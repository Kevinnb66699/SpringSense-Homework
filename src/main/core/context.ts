import { join } from 'node:path'
import type { AppEvent, Course, CourseSyncPhase, RefreshState } from '@shared/types'
import { activeAiProvider, decryptProviderKey, RELAY_BASE_URL, repairAiConfig } from './aiProvider'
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
  /** 弹出选择文件夹的对话框；取消返回 null */
  pickFolder(opts: { title: string; defaultPath?: string }): Promise<string | null>
  /** 可以一次选几个文件夹的对话框；取消返回 [] */
  pickFolders(opts: { title: string; defaultPath?: string }): Promise<string[]>
  /** 可以一次选几个文件的对话框，只能选 extensions 里的类型（不带点）；取消返回 [] */
  pickFiles(opts: { title: string; filterName: string; extensions: string[] }): Promise<string[]>
  /**
   * 系统通知（主进程的 Electron Notification，不经过渲染进程，所以不受网页通知权限的限制；macOS 第一次发时会问用户要不要允许）。
   * 点了通知回到应用，带 open 的同时打开这个作业（截止提醒），带 openMemo 的打开备忘录、定位到这条备忘（备忘提醒），
   * 带 openBoard 的打开作业看板（手动添加的作业的截止提醒）。
   * 这台电脑不支持系统通知时返回 false
   */
  notify(n: { title: string; body: string; open?: { courseId: string; dir: string }; openMemo?: string; openBoard?: boolean }): boolean
  /** 整台电脑多久没有键盘、鼠标操作了（毫秒，不只是这个应用） */
  idleMs(): number
  /**
   * 请编辑器把没保存的修改都保存到文件里（和关闭窗口前的「全部保存」一样）：都保存好了、本来就没有时为 true。
   * 刷新时合并作业库之前用（见 sync.ts）；没有窗口（测试）时不提供，当作没有没保存的修改
   */
  saveEdits?(): Promise<boolean>
  /**
   * 截一张窗口现在的样子（缩小到约 320 像素宽，BGRA），cssWidth 是窗口内容的 CSS 宽度。液态玻璃自动变色用（量玻璃后面多亮，见 shared/backdrop.ts）。
   * 没有窗口（测试）、截不到时不提供或返回 null
   */
  captureWindow?(): Promise<{ width: number; height: number; data: Uint8Array; cssWidth: number } | null>
}

export interface BusyInfo {
  phase: CourseSyncPhase
  message: string
  percent?: number
}

/** 进行中的一次操作（setBusy 的返回值）：update 更新它的进度，release 结束它（只清除自己，可重复调用） */
export interface BusyHandle {
  update(info: BusyInfo): void
  release(): void
}

export interface AppPaths {
  userData: string
  repos: string // 课程仓库根目录
  cache: string
  ssh: string // 应用专用 SSH 密钥与 known_hosts
  home: string
  notes: string // 「笔记」页默认的文件夹（见 notes.ts）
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
  /** GitHub REST API 的地址（不带结尾的 /），默认 https://api.github.com */
  githubApiBase: string
  /**
   * 默认的老师组织：识别课程库时，除了已添加课程的课程库所在组织，也到这些组织下找同名课程库（第一门课也能识别）。
   * 本应用面向 SpringSense 的课程，默认是 SpringSense-Innovation-Institute
   */
  teacherOrgs: string[]
  /** 免费 AI 转发的地址（不带结尾的 /）；null = 不用免费转发（测试默认关掉，不访问网络） */
  aiRelayUrl: string | null
  now(): Date
  runtime: {
    /** courseId → 正在进行的操作（按开始顺序；同一课程可以同时有几个，如同步在获取更新时开始推送） */
    busy: Map<string, { info: BusyInfo }[]>
    refresh: RefreshState
  }
  /** 同一 key 上的操作串行执行。key 为课程 id 时是课程锁（同步、提交、冲突处理等整个操作）；另有 fetch 锁与工作区锁（withWorktreeLock） */
  withCourseLock<T>(courseId: string, fn: () => Promise<T>): Promise<T>
}

export interface CreateContextOptions {
  userData: string
  home: string
  /** 「笔记」页默认的文件夹；不传时用 <home>/SpringSense 笔记 */
  notes?: string
  secrets: SecretCodec
  shell: ShellOps
  emit?: (event: AppEvent) => void
  fetch?: typeof fetch
  /** 不传或为空时用 https://api.github.com（E2E 测试指向本地桩，完全离线） */
  githubApiBase?: string
  /** 不传时用 SpringSense-Innovation-Institute（单元测试传 []，不访问网络） */
  teacherOrgs?: string[]
  /** 不传时用 https://homework.jiling.chat/ai/v1；null = 不用免费转发（单元测试默认传 null） */
  aiRelayUrl?: string | null
  now?: () => Date
}

export function createContext(opts: CreateContextOptions): AppContext {
  const paths: AppPaths = {
    userData: opts.userData,
    repos: join(opts.userData, 'repos'),
    cache: join(opts.userData, 'cache'),
    ssh: join(opts.userData, 'ssh'),
    home: opts.home,
    notes: opts.notes || join(opts.home, 'SpringSense 笔记')
  }
  const config = new ConfigStore(join(opts.userData, 'config.json'))
  repairAiConfig(config)
  const locks = new Map<string, Promise<unknown>>()

  const ctx: AppContext = {
    paths,
    config,
    secrets: opts.secrets,
    shell: opts.shell,
    emit: opts.emit ?? (() => {}),
    fetch: opts.fetch ?? fetch,
    githubApiBase: (opts.githubApiBase || 'https://api.github.com').replace(/\/+$/, ''),
    teacherOrgs: opts.teacherOrgs ?? ['SpringSense-Innovation-Institute'],
    aiRelayUrl: opts.aiRelayUrl === undefined ? RELAY_BASE_URL : opts.aiRelayUrl,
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

/** 保存过 Token 但读不出来：常见于 macOS 上安装了新版本（没有开发者证书，每次打包的签名都不同，钥匙串不再允许读取旧版本加密的数据） */
export function githubTokenUnreadable(ctx: AppContext): boolean {
  return !!ctx.config.get().github.tokenEnc && getGithubToken(ctx) === null
}

/** 当前 AI 供应商（DeepSeek 官方、免费转发或自定义供应商，见 aiProvider.ts）的 API Key（免费转发是这台电脑的编号）；没有或读不出来返回 null */
export function getDeepseekKey(ctx: AppContext): string | null {
  return decryptProviderKey(ctx, activeAiProvider(ctx))
}

/** 新课程的默认存放目录（设置里可以改；没改过就是 userData/repos） */
export function reposRoot(ctx: AppContext): string {
  return ctx.config.get().reposRoot ?? ctx.paths.repos
}

export function requireCourse(ctx: AppContext, courseId: string): Course {
  const c = ctx.config.course(courseId)
  if (!c) throw new UserError('找不到该课程，可能已被移除')
  return c
}

/**
 * 工作区锁：只保护本地工作区与索引的修改（stash / merge / pop / checkout / reset / add / commit / revert / rm / restore，
 * 以及保存、新建、改名、删除文件），网络操作（clone / fetch / push / ls-remote）绝不在它里面进行，所以保存文件不会被网络卡住。
 * 锁的顺序：课程锁 → fetch 锁 → 工作区锁。工作区锁在最内层：持有它时不能再获取别的锁，也不能嵌套获取它。
 */
export function withWorktreeLock<T>(ctx: AppContext, courseId: string, fn: () => Promise<T>): Promise<T> {
  return ctx.withCourseLock(`${courseId}:worktree`, fn)
}

/** 开始一次操作并显示在课程状态里；各操作只结束自己的那一项，不会清掉或复活别的操作 */
export function setBusy(ctx: AppContext, courseId: string, info: BusyInfo): BusyHandle {
  const token = { info }
  ctx.runtime.busy.set(courseId, [...(ctx.runtime.busy.get(courseId) ?? []), token])
  return {
    update(next) {
      token.info = next
    },
    release() {
      const rest = (ctx.runtime.busy.get(courseId) ?? []).filter((t) => t !== token)
      if (rest.length) ctx.runtime.busy.set(courseId, rest)
      else ctx.runtime.busy.delete(courseId)
    }
  }
}

/** 课程状态里显示的操作：进行中的操作里最近开始的那个 */
export function getBusy(ctx: AppContext, courseId: string): BusyInfo | undefined {
  return ctx.runtime.busy.get(courseId)?.at(-1)?.info
}
