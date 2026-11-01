// 测试夹具：用本地裸仓库模拟"课程库(upstream)"和"作业库(origin, fork)"，不访问网络。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { exec } from 'dugite'
import type { AppEvent, Course } from '@shared/types'
import { createContext, type AppContext } from '../../src/main/core/context'

export const TEST_IDENTITY = { name: 'Test Student', email: 'student@example.com' }
const TEACHER = { GIT_AUTHOR_NAME: 'Teacher', GIT_AUTHOR_EMAIL: 'teacher@example.com', GIT_COMMITTER_NAME: 'Teacher', GIT_COMMITTER_EMAIL: 'teacher@example.com' }

/** 直接调用内置 git；失败抛错 */
export async function git(cwd: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  const r = await exec(['-c', 'core.quotepath=false', ...args], cwd, { env: { ...TEACHER, ...env } })
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed (${r.exitCode}): ${r.stderr}`)
  return r.stdout
}

export function makeTempDir(prefix = 'ssh-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

export function removeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}

export interface TestContext extends AppContext {
  events: AppEvent[]
  trashed: string[]
  /** shell.notify 发出的通知（只记录，不弹真的系统通知） */
  notifications: Parameters<AppContext['shell']['notify']>[0][]
}

/** 测试用 AppContext：配置写在 root/userData，密钥明文编码，shell 操作只记录不执行 */
export function testContext(
  root: string,
  opts: { fetch?: typeof fetch; now?: () => Date; githubApiBase?: string; teacherOrgs?: string[]; aiRelayUrl?: string | null } = {}
): TestContext {
  const events: AppEvent[] = []
  const trashed: string[] = []
  const notifications: TestContext['notifications'] = []
  const ctx = createContext({
    userData: join(root, 'userData'),
    home: join(root, 'home'),
    secrets: { encrypt: (s) => 'plain:' + Buffer.from(s).toString('base64'), decrypt: (s) => Buffer.from(s.slice(6), 'base64').toString() },
    shell: {
      trash: async (p) => {
        trashed.push(p)
        rmSync(p, { recursive: true, force: true })
      },
      reveal: () => {},
      openPath: async () => {},
      openExternal: async () => {},
      pickFolder: async () => null,
      pickFolders: async () => [],
      pickFiles: async () => [],
      notify: (n) => {
        notifications.push(n)
        return true
      },
      idleMs: () => 0
    },
    emit: (e) => events.push(e),
    fetch: opts.fetch,
    githubApiBase: opts.githubApiBase,
    // 默认不到 SpringSense 组织下找同名课程库：单元测试不访问网络
    teacherOrgs: opts.teacherOrgs ?? [],
    // 默认不用免费 AI 转发（没填 Key 时和以前一样不调用 AI）
    aiRelayUrl: opts.aiRelayUrl ?? null,
    now: opts.now
  }) as TestContext
  ctx.events = events
  ctx.trashed = trashed
  ctx.notifications = notifications
  ctx.config.update((c) => {
    c.identity = { ...TEST_IDENTITY }
  })
  return ctx
}

/** files: 路径 → 内容；内容为 null 表示删除该文件 */
export type FileMap = Record<string, string | null>

function applyFiles(dir: string, files: FileMap): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel)
    if (content === null) rmSync(abs, { force: true })
    else {
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, content)
    }
  }
}

export interface CourseFixture {
  root: string
  upstreamBare: string // 课程库
  originBare: string // 学生 fork 的作业库
  /** 老师往课程库发布改动 */
  teacherCommit(files: FileMap, message: string, date?: string): Promise<string>
  /** 模拟学生在"别的电脑/网页"上直接往作业库推送 */
  remoteStudentCommit(files: FileMap, message: string): Promise<string>
}

export const DEFAULT_COURSE_FILES: FileMap = {
  'README.md': '# 2026-TEST\n',
  'assignment-01/README.md': '# 作业 1\n\n截止时间：2026 年 9 月 29 日（星期二）21:00 前\n',
  'assignment-02/README.md': '# 作业 2\n\n## 规则\n- 截止时间：本周日 21:00\n- 提交单个 Markdown 文件，命名 assignment-02.md\n',
  'CODE/readme.md': '代码统一放在这里\n'
}

/** 建立 upstream 裸库（含初始作业）+ origin 裸库（模拟 fork） */
export async function createCourseFixture(root: string, initial: FileMap = DEFAULT_COURSE_FILES): Promise<CourseFixture> {
  const upstreamBare = join(root, 'remote', 'upstream.git')
  const originBare = join(root, 'remote', 'origin.git')
  const teacherWork = join(root, 'remote', 'teacher-work')
  const otherWork = join(root, 'remote', 'other-work')
  mkdirSync(upstreamBare, { recursive: true })
  await git(upstreamBare, ['init', '--bare', '-b', 'main'])
  mkdirSync(teacherWork, { recursive: true })
  await git(teacherWork, ['init', '-b', 'main'])
  await git(teacherWork, ['remote', 'add', 'origin', upstreamBare])

  const teacherCommit = async (files: FileMap, message: string, date?: string): Promise<string> => {
    applyFiles(teacherWork, files)
    await git(teacherWork, ['add', '-A'])
    const env: Record<string, string> = date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}
    await git(teacherWork, ['commit', '-m', message], env)
    await git(teacherWork, ['push', 'origin', 'HEAD:main'])
    return (await git(teacherWork, ['rev-parse', 'HEAD'])).trim()
  }
  await teacherCommit(initial, 'Initial course content', '2026-09-20T10:00:00+08:00')

  await git(root, ['clone', '--bare', upstreamBare, originBare])

  let otherReady = false
  const remoteStudentCommit = async (files: FileMap, message: string): Promise<string> => {
    if (!otherReady) {
      await git(root, ['clone', originBare, otherWork])
      otherReady = true
    } else await git(otherWork, ['pull', '--no-rebase', 'origin', 'main'])
    applyFiles(otherWork, files)
    await git(otherWork, ['add', '-A'])
    await git(otherWork, ['commit', '-m', message], { GIT_AUTHOR_NAME: 'Test Student', GIT_AUTHOR_EMAIL: 'student@example.com' })
    await git(otherWork, ['push', 'origin', 'HEAD:main'])
    return (await git(otherWork, ['rev-parse', 'HEAD'])).trim()
  }

  return { root, upstreamBare, originBare, teacherCommit, remoteStudentCommit }
}

/**
 * 不依赖 courses 模块，直接用 git 命令把夹具 clone 成一门已配置的课程（写入 ctx.config）。
 * 等价于 cloneCourse 的结果：origin = 作业库，upstream = 课程库，已 fetch，已设置提交身份。
 */
export async function cloneFixtureCourse(ctx: AppContext, fx: CourseFixture, id = 'student__2026-TEST'): Promise<Course> {
  const course: Course = {
    id,
    name: '2026-TEST',
    originUrl: fx.originBare,
    protocol: 'https',
    owner: 'student',
    repo: '2026-TEST',
    upstreamUrl: fx.upstreamBare,
    upstreamSource: 'manual',
    branch: 'main',
    upstreamBranch: 'main',
    localPath: join(ctx.paths.repos, id),
    addedAt: '2026-09-20T00:00:00.000Z'
  }
  mkdirSync(ctx.paths.repos, { recursive: true })
  await git(ctx.paths.repos, ['clone', fx.originBare, course.localPath])
  await git(course.localPath, ['remote', 'add', 'upstream', fx.upstreamBare])
  await git(course.localPath, ['fetch', 'upstream'])
  await git(course.localPath, ['config', 'user.name', TEST_IDENTITY.name])
  await git(course.localPath, ['config', 'user.email', TEST_IDENTITY.email])
  ctx.config.update((c) => {
    c.courses = c.courses.filter((x) => x.id !== id).concat(course)
  })
  return course
}

/** 在学生本地仓库里写文件（不提交） */
export function writeLocal(course: Course, files: FileMap): void {
  applyFiles(course.localPath, files)
}
