import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Course } from '@shared/types'
import {
  addCourse,
  cloneCourse,
  getCourseStatus,
  inspectCourseUrl,
  listCourseStatuses,
  removeCourse,
  updateCourse
} from '../src/main/core/courses'
import { setBusy } from '../src/main/core/context'
import { UserError } from '../src/main/core/errors'
import { isRepo } from '../src/main/core/repo'
import { syncCourse } from '../src/main/core/sync'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, TEST_IDENTITY, writeLocal, type CourseFixture } from './helpers/fixtures'

/** 假的 GitHub REST：key = owner/repo，值为 GET /repos/{owner}/{repo} 的响应体；不存在 → 404 */
function githubFetch(repos: Record<string, unknown>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const m = /^https:\/\/api\.github\.com\/repos\/([^/]+)\/([^/?]+)$/.exec(url)
    const body = m ? repos[`${m[1]}/${m[2]}`] : undefined
    if (body === undefined) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 })
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

function repoJson(owner: string, name: string, parent?: { owner: string; name: string; branch: string }): unknown {
  return {
    name,
    owner: { login: owner },
    private: true,
    fork: !!parent,
    default_branch: 'main',
    ...(parent ? { parent: { name: parent.name, owner: { login: parent.owner }, default_branch: parent.branch } } : {})
  }
}

const FORK = { 'student/origin': repoJson('student', 'origin', { owner: 'teacher', name: 'upstream', branch: 'main' }) }

/** 让 https://github.com/{student,teacher}/<repo>.git 指向夹具里的本地裸库（git url.insteadOf），不访问网络 */
function redirectGithubToFixture(fx: CourseFixture): () => void {
  const file = join(fx.root, 'gitconfig')
  const base = join(fx.root, 'remote') + '/'
  writeFileSync(file, `[url "${base}"]\n\tinsteadOf = https://github.com/student/\n\tinsteadOf = https://github.com/teacher/\n`)
  const prev = process.env.GIT_CONFIG_GLOBAL
  process.env.GIT_CONFIG_GLOBAL = file
  return () => {
    if (prev === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = prev
  }
}

async function gitOut(cwd: string, args: string[]): Promise<string> {
  return (await git(cwd, args)).trim()
}

let root = ''
afterEach(() => removeDir(root))

describe('inspectCourseUrl', () => {
  beforeEach(() => {
    root = makeTempDir('courses-')
  })

  it('rejects unrecognized links', async () => {
    const ctx = testContext(root, { fetch: githubFetch({}) })
    await expect(inspectCourseUrl(ctx, 'not a url')).rejects.toThrow(UserError)
  })

  it('finds the course repo of a fork, in the same protocol', async () => {
    const ctx = testContext(root, { fetch: githubFetch({ 'Kevin/2026-PHY1': repoJson('Kevin', '2026-PHY1', { owner: 'SpringSense', name: '2026-PHY1', branch: 'main' }) }) })
    const ssh = await inspectCourseUrl(ctx, 'git@github.com:Kevin/2026-PHY1')
    expect(ssh).toMatchObject({
      normalizedUrl: 'git@github.com:Kevin/2026-PHY1.git',
      exists: true,
      isFork: true,
      upstreamUrl: 'git@github.com:SpringSense/2026-PHY1.git',
      upstreamBranch: 'main',
      defaultBranch: 'main',
      alreadyAdded: false
    })
    expect(ssh.warning).toBeUndefined()
    const https = await inspectCourseUrl(ctx, 'https://github.com/Kevin/2026-PHY1/tree/main')
    expect(https.upstreamUrl).toBe('https://github.com/SpringSense/2026-PHY1.git')
    expect(https.normalizedUrl).toBe('https://github.com/Kevin/2026-PHY1.git')
  })

  it('warns for non-fork, missing repo and network failure', async () => {
    const ctx = testContext(root, { fetch: githubFetch({ 'Kevin/solo': repoJson('Kevin', 'solo') }) })
    const solo = await inspectCourseUrl(ctx, 'https://github.com/Kevin/solo')
    expect(solo).toMatchObject({ exists: true, isFork: false, upstreamUrl: null, warning: '这个仓库不是 fork，请手动填写课程库链接' })

    // 没有 Token：API 看不到私有仓库，404 不代表不存在
    const unknown = await inspectCourseUrl(ctx, 'https://github.com/Kevin/missing')
    expect(unknown).toMatchObject({ exists: null, isFork: null, upstreamUrl: null, upstreamFrom: null })
    expect(unknown.warning).toContain('没有连接 GitHub Token')
    ctx.config.update((c) => {
      c.github.tokenEnc = ctx.secrets.encrypt('ghp_test')
    })
    const missing = await inspectCourseUrl(ctx, 'https://github.com/Kevin/missing')
    expect(missing).toMatchObject({ exists: false, isFork: null, upstreamUrl: null })
    expect(missing.warning).toContain('找不到这个仓库')

    const offline = testContext(join(root, 'b'), {
      fetch: (async () => {
        throw new TypeError('fetch failed')
      }) as typeof fetch
    })
    const r = await inspectCourseUrl(offline, 'https://github.com/Kevin/solo')
    expect(r.exists).toBeNull()
    expect(r.isFork).toBeNull()
    expect(r.warning).toBeTruthy()
  })

  it('without a token, finds the same-name course repo under the teacher org of other courses, verified with git', async () => {
    const fx = await createCourseFixture(root)
    const restore = redirectGithubToFixture(fx)
    try {
      const ctx = testContext(root, { fetch: githubFetch({}) })
      // 已经添加过的另一门课，课程库在 teacher 组织下（夹具里 teacher/upstream.git 存在）
      ctx.config.update((c) => {
        c.courses.push({
          id: 'student__other',
          name: 'other',
          originUrl: 'https://github.com/student/other.git',
          protocol: 'https',
          owner: 'student',
          repo: 'other',
          upstreamUrl: 'https://github.com/teacher/other.git',
          upstreamSource: 'manual',
          branch: 'main',
          upstreamBranch: 'main',
          localPath: join(root, 'nowhere'),
          addedAt: '2026-10-01T00:00:00.000Z'
        })
      })
      const found = await inspectCourseUrl(ctx, 'https://github.com/student/upstream')
      expect(found).toMatchObject({ upstreamUrl: 'https://github.com/teacher/upstream.git', upstreamBranch: 'main', upstreamFrom: 'same-name', exists: null })
      expect(found.warning).toBeUndefined()
      // 老师组织下没有同名仓库：照常提示手动填写
      const none = await inspectCourseUrl(ctx, 'https://github.com/student/nothing')
      expect(none).toMatchObject({ upstreamUrl: null, upstreamFrom: null })
      expect(none.warning).toContain('没有连接 GitHub Token')
      // 有 Token 时以 GitHub 的回答为准，不猜
      ctx.config.update((c) => {
        c.github.tokenEnc = ctx.secrets.encrypt('ghp_test')
      })
      const withToken = await inspectCourseUrl(ctx, 'https://github.com/student/upstream')
      expect(withToken).toMatchObject({ exists: false, upstreamUrl: null, upstreamFrom: null })
      expect(withToken.warning).toContain('找不到这个仓库')
      ctx.config.update((c) => {
        c.github.tokenEnc = null
      })
      // 添加时：界面确认过的同名课程库照传并记下来源；不传课程库时不再猜
      const course = await addCourse(ctx, {
        originUrl: 'https://github.com/student/upstream',
        upstreamUrl: 'https://github.com/teacher/upstream',
        upstreamFrom: 'same-name'
      })
      expect(course).toMatchObject({ upstreamUrl: 'https://github.com/teacher/upstream.git', upstreamSource: 'same-name', upstreamBranch: 'main' })
      expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' } })
      await removeCourse(ctx, course.id, { deleteLocal: true })
      const blank = await addCourse(ctx, { originUrl: 'https://github.com/student/upstream', upstreamUrl: null })
      expect(blank).toMatchObject({ upstreamUrl: null, upstreamSource: null })
    } finally {
      restore()
    }
  })

  it('drops a same-name course repo that shares no history with the homework repo', async () => {
    const fx = await createCourseFixture(root)
    // 老师组织下的同名仓库是个无关的仓库
    const teacherDir = join(root, 'teacher')
    const work = join(root, 'unrelated-work')
    mkdirSync(work, { recursive: true })
    await git(work, ['init', '-b', 'main'])
    writeFileSync(join(work, 'a.md'), 'x\n')
    await git(work, ['add', '-A'])
    await git(work, ['commit', '-m', 'unrelated'])
    await git(root, ['clone', '--bare', work, join(teacherDir, 'origin.git')])
    const file = join(root, 'gitconfig-unrelated')
    writeFileSync(file, `[url "${join(fx.root, 'remote')}/"]\n\tinsteadOf = https://github.com/student/\n[url "${teacherDir}/"]\n\tinsteadOf = https://github.com/teacher/\n`)
    const prev = process.env.GIT_CONFIG_GLOBAL
    process.env.GIT_CONFIG_GLOBAL = file
    try {
      const ctx = testContext(root, { fetch: githubFetch({}) })
      const course = await addCourse(ctx, {
        originUrl: 'https://github.com/student/origin',
        upstreamUrl: 'https://github.com/teacher/origin',
        upstreamFrom: 'same-name'
      })
      expect(course).toMatchObject({ upstreamUrl: null, upstreamSource: null })
      expect(await gitOut(course.localPath, ['remote'])).toBe('origin')
      const status = await getCourseStatus(ctx, course.id)
      expect(status.state).toMatchObject({ kind: 'error' })
      expect(status.state.kind === 'error' && status.state.message).toContain('没有共同的历史')
    } finally {
      if (prev === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = prev
    }
  })

  it('fork source from GitHub is reported as such', async () => {
    const ctx = testContext(root, { fetch: githubFetch({ 'Kevin/2026-PHY1': repoJson('Kevin', '2026-PHY1', { owner: 'SpringSense', name: '2026-PHY1', branch: 'main' }) }) })
    expect((await inspectCourseUrl(ctx, 'git@github.com:Kevin/2026-PHY1')).upstreamFrom).toBe('fork')
  })

  it('reports already added courses', async () => {
    const fx = await createCourseFixture(root)
    const ctx = testContext(root, { fetch: githubFetch(FORK) })
    await cloneFixtureCourse(ctx, fx, 'student__origin')
    expect((await inspectCourseUrl(ctx, 'https://github.com/student/origin')).alreadyAdded).toBe(true)
  })
})

describe('cloneCourse + getCourseStatus', () => {
  beforeEach(() => {
    root = makeTempDir('courses-')
  })

  function fixtureCourse(ctx: ReturnType<typeof testContext>, fx: CourseFixture): Course {
    const course: Course = {
      id: 'student__2026-TEST',
      name: '2026-TEST',
      originUrl: fx.originBare,
      protocol: 'https',
      owner: 'student',
      repo: '2026-TEST',
      upstreamUrl: fx.upstreamBare,
      upstreamSource: 'manual',
      branch: 'main',
      upstreamBranch: '', // 未知 → clone 后探测
      localPath: join(ctx.paths.repos, 'student__2026-TEST'),
      addedAt: '2026-09-20T00:00:00.000Z'
    }
    ctx.config.update((c) => {
      c.courses.push(course)
    })
    return course
  }

  it('clones with origin/upstream remotes, identity and branches', async () => {
    const fx = await createCourseFixture(root)
    const ctx = testContext(root)
    const course = fixtureCourse(ctx, fx)
    expect((await getCourseStatus(ctx, course.id)).state).toEqual({ kind: 'not_cloned' })

    await cloneCourse(ctx, course)
    const cwd = course.localPath
    expect(await gitOut(cwd, ['config', '--get', 'remote.origin.url'])).toBe(fx.originBare)
    expect(await gitOut(cwd, ['config', '--get', 'remote.upstream.url'])).toBe(fx.upstreamBare)
    expect(await gitOut(cwd, ['config', 'user.name'])).toBe(TEST_IDENTITY.name)
    expect(await gitOut(cwd, ['config', 'user.email'])).toBe(TEST_IDENTITY.email)
    expect(await gitOut(cwd, ['rev-parse', '--verify', 'upstream/main'])).toMatch(/^[0-9a-f]{40}$/)
    expect(ctx.config.course(course.id)).toMatchObject({ branch: 'main', upstreamBranch: 'main' })
    expect(ctx.runtime.busy.has(course.id)).toBe(false)

    const status = await getCourseStatus(ctx, course.id)
    expect(status).toMatchObject({ state: { kind: 'ok' }, unpushedCommits: 0, behindUpstream: 0, dirtyFiles: 0, stashPending: false, lastSyncAt: null })
  })

  it('a clone that dies half way leaves no repo at the course path, so the next clone starts over', async () => {
    const fx = await createCourseFixture(root)
    const ctx = testContext(root)
    const course = fixtureCourse(ctx, fx)
    const run = ctx.git.run
    ctx.git.run = async (args, opts) => {
      if (args[0] !== 'clone') return run(args, opts)
      // 被杀掉的 clone：.git 已经建好、origin 已配置，还没有任何提交，git 没来得及清理
      const target = args[args.length - 1]
      await git(opts.cwd, ['init', '-q', target])
      await git(target, ['remote', 'add', 'origin', args[args.length - 2]])
      return { stdout: '', stderr: 'fatal: timed out: no network activity', exitCode: 128 }
    }
    await expect(cloneCourse(ctx, course)).rejects.toThrow()
    expect(isRepo(course.localPath)).toBe(false)
    expect(existsSync(course.localPath)).toBe(false)
    expect(existsSync(join(ctx.paths.repos, '.cloning', course.id))).toBe(false)
    expect(ctx.runtime.busy.has(course.id)).toBe(false)

    ctx.git.run = run
    await cloneCourse(ctx, course)
    expect(await gitOut(course.localPath, ['rev-parse', 'HEAD'])).toBe(await gitOut(fx.originBare, ['rev-parse', 'main']))
    expect(existsSync(join(course.localPath, 'assignment-01', 'README.md'))).toBe(true)
  })

  it('reports counts, busy, error and the configured order', async () => {
    const fx = await createCourseFixture(root)
    const ctx = testContext(root)
    const course = await cloneFixtureCourse(ctx, fx)
    const cwd = course.localPath

    writeLocal(course, { 'assignment-01/answer.md': 'mine' })
    await git(cwd, ['add', '-A'])
    await git(cwd, ['commit', '-m', 'answer'])
    writeLocal(course, { 'assignment-02/README.md': 'changed', 'assignment-02/new.md': 'new' })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    await fx.teacherCommit({ 'assignment-04/README.md': '# 作业 4' }, 'Publish 04')
    await git(cwd, ['fetch', 'upstream'])

    let status = await getCourseStatus(ctx, course.id)
    expect(status).toMatchObject({ state: { kind: 'ok' }, unpushedCommits: 1, behindUpstream: 2, dirtyFiles: 2 })

    // 同时进行的几个操作：显示最近开始的那个，各自结束时只清除自己
    const fetching = setBusy(ctx, course.id, { phase: 'fetch', message: '正在获取更新' })
    expect((await getCourseStatus(ctx, course.id)).state).toEqual({ kind: 'busy', phase: 'fetch', message: '正在获取更新' })
    const pushing = setBusy(ctx, course.id, { phase: 'push', message: '正在推送到作业库' })
    expect((await getCourseStatus(ctx, course.id)).state).toMatchObject({ kind: 'busy', phase: 'push' })
    fetching.release()
    expect((await getCourseStatus(ctx, course.id)).state).toMatchObject({ kind: 'busy', phase: 'push' })
    pushing.update({ phase: 'merge', message: '正在合并远端作业库的提交' })
    expect((await getCourseStatus(ctx, course.id)).state).toMatchObject({ kind: 'busy', phase: 'merge' })
    pushing.release()
    fetching.release()
    expect(ctx.runtime.busy.has(course.id)).toBe(false)

    ctx.config.update((c) => {
      c.courseState[course.id] = { lastError: { message: '网络连接失败', detail: 'x' }, lastSyncAt: '2026-10-01T00:00:00.000Z' }
    })
    status = await getCourseStatus(ctx, course.id)
    expect(status.state).toEqual({ kind: 'error', message: '网络连接失败', detail: 'x' })
    expect(status.lastSyncAt).toBe('2026-10-01T00:00:00.000Z')

    const second = await cloneFixtureCourse(ctx, fx, 'student__second')
    removeDir(second.localPath)
    const list = await listCourseStatuses(ctx)
    expect(list.map((s) => [s.course.id, s.state.kind])).toEqual([
      [course.id, 'error'],
      ['student__second', 'not_cloned']
    ])
  })
})

describe('addCourse / updateCourse / removeCourse', () => {
  let fx: CourseFixture
  let restore = (): void => {}
  beforeEach(async () => {
    root = makeTempDir('courses-')
    fx = await createCourseFixture(root)
    restore = redirectGithubToFixture(fx)
  })
  afterEach(() => restore())

  it('adds a fork: detects the course repo, clones and emits events', async () => {
    const ctx = testContext(root, { now: () => new Date('2026-10-16T08:00:00Z'), fetch: githubFetch(FORK) })
    const course = await addCourse(ctx, { originUrl: 'https://github.com/student/origin', upstreamUrl: null, name: ' 物理 ' })
    expect(course).toMatchObject({
      id: 'student__origin',
      name: '物理',
      originUrl: 'https://github.com/student/origin.git',
      protocol: 'https',
      upstreamUrl: 'https://github.com/teacher/upstream.git',
      upstreamSource: 'auto',
      branch: 'main',
      upstreamBranch: 'main',
      localPath: join(ctx.paths.repos, 'student__origin'),
      addedAt: '2026-10-16T08:00:00.000Z'
    })
    expect(existsSync(join(course.localPath, 'assignment-01', 'README.md'))).toBe(true)
    expect(await gitOut(course.localPath, ['config', '--get', 'remote.upstream.url'])).toBe('https://github.com/teacher/upstream.git')
    expect(await gitOut(course.localPath, ['config', 'user.email'])).toBe(TEST_IDENTITY.email)
    const types = ctx.events.map((e) => e.type)
    expect(types).toContain('courses-changed')
    expect(types).toContain('assignments-changed')
    expect((await getCourseStatus(ctx, course.id)).state.kind).toBe('ok')

    await expect(addCourse(ctx, { originUrl: 'git@github.com:student/origin.git', upstreamUrl: null })).rejects.toThrow('这门课已经添加过了')
  })

  it('merges assignments the teacher published after the fork', async () => {
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const ctx = testContext(root, { fetch: githubFetch(FORK) })
    const course = await addCourse(ctx, { originUrl: 'https://github.com/student/origin', upstreamUrl: null })
    expect(readFileSync(join(course.localPath, 'assignment-03', 'README.md'), 'utf8')).toBe('# 作业 3')
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, behindUpstream: 0 })
    expect(ctx.runtime.busy.size).toBe(0)
  })

  it('a conflict while merging the course repo after adding is the course conflict state, not an add failure', async () => {
    const ctx = testContext(root, { fetch: githubFetch(FORK) })
    const target = join(ctx.paths.repos, 'student__origin')
    mkdirSync(ctx.paths.repos, { recursive: true })
    await git(ctx.paths.repos, ['clone', 'https://github.com/student/origin.git', target])
    writeFileSync(join(target, 'assignment-01', 'README.md'), 'mine\n')
    await git(target, ['commit', '-am', 'my edit'])
    await fx.teacherCommit({ 'assignment-01/README.md': 'teacher\n' }, 'Teacher edit')

    const course = await addCourse(ctx, { originUrl: 'https://github.com/student/origin', upstreamUrl: null })
    expect(ctx.config.course(course.id)).toBeTruthy()
    expect((await getCourseStatus(ctx, course.id)).state).toMatchObject({
      kind: 'conflict',
      conflict: { kind: 'merge', source: 'upstream', files: [{ path: 'assignment-01/README.md', resolved: false }] }
    })
  })

  it('a sync while the course is still downloading is skipped without recording an error', async () => {
    const ctx = testContext(root, { fetch: githubFetch(FORK) })
    const run = ctx.git.run
    let started!: () => void
    const cloneStarted = new Promise<void>((r) => (started = r))
    let finish!: () => void
    const cloneDone = new Promise<void>((r) => (finish = r))
    ctx.git.run = async (args, opts) => {
      if (args[0] !== 'clone') return run(args, opts)
      const r = await run(args, opts) // .git 已经有了，clone 还没返回
      started()
      await cloneDone
      return r
    }
    const adding = addCourse(ctx, { originUrl: 'https://github.com/student/origin', upstreamUrl: null })
    await cloneStarted
    const r = await syncCourse(ctx, 'student__origin')
    expect(r).toMatchObject({ courseId: 'student__origin', ok: true, newCommits: 0, notice: '这门课还在下载中，下载完成后会自动获取课程更新' })
    expect((await getCourseStatus(ctx, 'student__origin')).state).toMatchObject({ kind: 'busy', phase: 'clone' })
    finish()
    const course = await adding
    expect(ctx.config.get().courseState[course.id]?.lastError).toBeUndefined()
    expect((await getCourseStatus(ctx, course.id)).state).toEqual({ kind: 'ok' })
    expect(ctx.runtime.busy.size).toBe(0)
  })

  it('uses a manual course repo and probes its default branch', async () => {
    const ctx = testContext(root, { fetch: githubFetch({}) })
    const course = await addCourse(ctx, { originUrl: 'https://github.com/student/origin.git', upstreamUrl: 'https://github.com/teacher/upstream' })
    expect(course).toMatchObject({ name: 'origin', upstreamUrl: 'https://github.com/teacher/upstream.git', upstreamSource: 'manual', upstreamBranch: 'main' })
  })

  it('validates links', async () => {
    const ctx = testContext(root, { fetch: githubFetch(FORK) })
    await expect(addCourse(ctx, { originUrl: 'nope', upstreamUrl: null })).rejects.toThrow('无法识别的仓库链接')
    await expect(addCourse(ctx, { originUrl: 'https://github.com/student/origin', upstreamUrl: 'also nope' })).rejects.toThrow(UserError)
    expect(ctx.config.get().courses).toEqual([])
  })

  it('rolls back the config and the partial directory when clone fails', async () => {
    const ctx = testContext(root, { fetch: githubFetch({}) })
    await expect(addCourse(ctx, { originUrl: 'https://github.com/student/missing', upstreamUrl: null })).rejects.toThrow()
    expect(ctx.config.get().courses).toEqual([])
    expect(existsSync(join(ctx.paths.repos, 'student__missing'))).toBe(false)
    expect(existsSync(join(ctx.paths.repos, '.cloning', 'student__missing'))).toBe(false)
    expect(ctx.runtime.busy.size).toBe(0)
  })

  it('refuses a foreign local directory and reuses an existing clone of the same repo', async () => {
    const ctx = testContext(root, { fetch: githubFetch(FORK) })
    const target = join(ctx.paths.repos, 'student__origin')
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'something.txt'), 'x')
    await expect(addCourse(ctx, { originUrl: 'https://github.com/student/origin', upstreamUrl: null })).rejects.toThrow('本地目录已存在且不是这门课的仓库')
    expect(existsSync(join(target, 'something.txt'))).toBe(true)
    removeDir(target)

    await git(ctx.paths.repos, ['clone', 'https://github.com/student/origin.git', target])
    writeFileSync(join(target, 'keep.md'), 'my work')
    const course = await addCourse(ctx, { originUrl: 'git@github.com:student/origin.git', upstreamUrl: 'https://github.com/teacher/upstream.git' })
    expect(course.protocol).toBe('ssh')
    expect(existsSync(join(target, 'keep.md'))).toBe(true)
    expect(await gitOut(target, ['config', '--get', 'remote.origin.url'])).toBe('git@github.com:student/origin.git')
    expect(await gitOut(target, ['config', '--get', 'remote.upstream.url'])).toBe('https://github.com/teacher/upstream.git')
  })

  it('updates name and course repo, and removes the course repo', async () => {
    const ctx = testContext(root, { fetch: githubFetch({}) })
    const course = await addCourse(ctx, { originUrl: 'https://github.com/student/origin', upstreamUrl: null })
    expect(course.upstreamUrl).toBeNull()
    const cwd = course.localPath

    let next = await updateCourse(ctx, course.id, { name: '数学', upstreamUrl: 'https://github.com/teacher/upstream' })
    expect(next).toMatchObject({ name: '数学', upstreamUrl: 'https://github.com/teacher/upstream.git', upstreamSource: 'manual', upstreamBranch: 'main' })
    expect(await gitOut(cwd, ['config', '--get', 'remote.upstream.url'])).toBe('https://github.com/teacher/upstream.git')
    expect(await gitOut(cwd, ['rev-parse', '--verify', 'upstream/main'])).toMatch(/^[0-9a-f]{40}$/)
    expect(ctx.config.course(course.id)?.name).toBe('数学')

    await expect(updateCourse(ctx, course.id, { upstreamUrl: 'https://github.com/teacher/missing' })).rejects.toThrow()
    expect(ctx.config.course(course.id)?.upstreamUrl).toBe('https://github.com/teacher/upstream.git')

    next = await updateCourse(ctx, course.id, { upstreamUrl: null })
    expect(next).toMatchObject({ upstreamUrl: null, upstreamSource: null })
    expect((await git(cwd, ['remote'])).split('\n').filter(Boolean)).toEqual(['origin'])
    expect((await getCourseStatus(ctx, course.id)).behindUpstream).toBe(0)
  })

  it('removes the course, its overrides and state; optionally trashes the local copy', async () => {
    const ctx = testContext(root, { fetch: githubFetch(FORK) })
    const course = await addCourse(ctx, { originUrl: 'https://github.com/student/origin', upstreamUrl: null })
    const other = await cloneFixtureCourse(ctx, fx, 'student__other')
    ctx.config.update((c) => {
      c.overrides[`${course.id}/assignment-01`] = { hidden: true }
      c.overrides[`${other.id}/assignment-01`] = { archived: true }
      c.courseState[course.id] = { lastSyncAt: '2026-10-01T00:00:00.000Z' }
    })

    await removeCourse(ctx, course.id, { deleteLocal: false })
    expect(ctx.config.course(course.id)).toBeUndefined()
    expect(Object.keys(ctx.config.get().overrides)).toEqual([`${other.id}/assignment-01`])
    expect(ctx.config.get().courseState[course.id]).toBeUndefined()
    expect(existsSync(course.localPath)).toBe(true)
    expect(ctx.trashed).toEqual([])

    await removeCourse(ctx, other.id, { deleteLocal: true })
    expect(ctx.trashed).toEqual([other.localPath])
    expect(ctx.config.get().courses).toEqual([])
    await expect(removeCourse(ctx, other.id, { deleteLocal: true })).rejects.toThrow('找不到该课程')
  })
})
