import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConflictState, Course } from '@shared/types'
import { withWorktreeLock } from '../src/main/core/context'
import { getCourseStatus } from '../src/main/core/courses'
import { addToGitignore } from '../src/main/core/files'
import { revertCommit } from '../src/main/core/history'
import { createManualAssignment, openManualFolder } from '../src/main/core/manualAssignments'
import { statusEntries } from '../src/main/core/repo'
import { listChanges, localChanges, push, submit } from '../src/main/core/submit'
import { mergeIncoming, syncCourse } from '../src/main/core/sync'
import {
  cloneFixtureCourse,
  createCourseFixture,
  DEFAULT_COURSE_FILES,
  git,
  makeTempDir,
  removeDir,
  testContext,
  TEST_IDENTITY,
  writeLocal,
  type CourseFixture,
  type TestContext
} from './helpers/fixtures'

// 默认走真实的 mergeIncoming（sync.ts）；个别用例用 mockImplementationOnce 隔离 submit 自身的重试逻辑
vi.mock('../src/main/core/sync', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/core/sync')>()
  return { ...real, mergeIncoming: vi.fn(real.mergeIncoming) }
})

describe('submit / push', () => {
  let root = ''
  let fx: CourseFixture
  let ctx: TestContext
  let course: Course

  afterEach(() => {
    vi.mocked(mergeIncoming).mockClear()
    removeDir(root)
  })

  async function setup(): Promise<void> {
    root = makeTempDir('submit-test-')
    fx = await createCourseFixture(root)
    ctx = testContext(root)
    course = await cloneFixtureCourse(ctx, fx)
  }

  const head = async (cwd: string, ref = 'HEAD'): Promise<string> => (await git(cwd, ['rev-parse', ref])).trim()
  const nameStatus = async (ref = 'HEAD'): Promise<string> => (await git(course.localPath, ['show', '-M', '--name-status', '--format=', ref])).trim()
  const statusOf = async (): Promise<string[]> => (await statusEntries(ctx, course.localPath)).map((e) => `${e.x}${e.y} ${e.path}`).sort()

  it('listChanges marks files inside the assignment folder', async () => {
    await setup()
    writeLocal(course, { 'assignment-01/答案.md': 'a', 'assignment-01x/b.md': 'b', 'README.md': 'changed' })
    expect((await listChanges(ctx, course, 'assignment-01')).sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
      { path: 'README.md', status: 'modified', inAssignment: false },
      { path: 'assignment-01/答案.md', status: 'untracked', inAssignment: true },
      { path: 'assignment-01x/b.md', status: 'untracked', inAssignment: false }
    ])
    expect((await listChanges(ctx, course)).every((c) => !c.inAssignment)).toBe(true)
  })

  it('localChanges: uncommitted files with the assignment folder they are in, and only my unpushed commits', async () => {
    await setup()
    const cwd = course.localPath
    const commit = async (files: Record<string, string>, message: string): Promise<void> => {
      writeLocal(course, files)
      await git(cwd, ['add', '-A'])
      await git(cwd, ['commit', '-m', message], { GIT_AUTHOR_NAME: TEST_IDENTITY.name, GIT_AUTHOR_EMAIL: TEST_IDENTITY.email })
    }
    expect(await localChanges(ctx, course)).toEqual({ files: [], totalFiles: 0, commits: [], totalCommits: 0, pushDir: null })

    // 在终端里提交了没推送；老师又发布了作业 3，同步时合并（合并提交、老师的提交也还没推送，但不是我的）
    await commit({ 'assignment-02/答案.md': 'v1' }, '作业 2 第一版')
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    await commit({ 'README.md': '# 2026-TEST\n\n我的笔记\n' }, '改了说明')
    writeLocal(course, { 'assignment-01/README.md': 'changed', 'assignment-01/new.md': 'new', 'notes/草稿.md': 'draft', 'CODE/readme.md': null })
    await git(cwd, ['mv', 'assignment-02/答案.md', 'assignment-02/answer.md'])

    const r = await localChanges(ctx, course)
    expect(r.files.sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
      { path: 'CODE/readme.md', status: 'deleted', dir: 'CODE' },
      { path: 'assignment-01/README.md', status: 'modified', dir: 'assignment-01' },
      { path: 'assignment-01/new.md', status: 'untracked', dir: 'assignment-01' },
      { path: 'assignment-02/answer.md', status: 'renamed', oldPath: 'assignment-02/答案.md', dir: 'assignment-02' },
      { path: 'notes/草稿.md', status: 'untracked', dir: null }
    ])
    expect(r.totalFiles).toBe(5)
    expect(r.commits.map((c) => c.subject)).toEqual(['改了说明', '作业 2 第一版'])
    const shortSha = (await git(cwd, ['rev-parse', '--short', 'HEAD'])).trim()
    expect(r.commits[0]).toEqual({ sha: await head(cwd), shortSha, subject: '改了说明', date: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) })
    expect(r.totalCommits).toBe(2)
    // 最近一次只改了根目录的文件：去推送时打开上一次提交改到的作业
    expect(r.pushDir).toBe('assignment-02')
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ unpushedCommits: 4, myUnpushedCommits: 2, dirtyFiles: 5 })

    // 推送之后都没了；之后只是合并了老师的更新（老师的提交 + 合并提交没推送）时也没有「我的」提交
    expect((await push(ctx, course.id)).pushed).toBe(true)
    await fx.teacherCommit({ 'assignment-04/README.md': '# 作业 4' }, 'Publish 04')
    await git(cwd, ['stash', '-u'])
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ unpushedCommits: 2, myUnpushedCommits: 0, dirtyFiles: 0 })
    expect(await localChanges(ctx, course)).toMatchObject({ commits: [], totalCommits: 0, pushDir: null })
  })

  it('localChanges caps long lists and still reports the totals', async () => {
    await setup()
    const files: Record<string, string> = {}
    for (let i = 0; i < 35; i++) files[`assignment-01/f${String(i).padStart(2, '0')}.md`] = String(i)
    writeLocal(course, files)
    for (let i = 0; i < 12; i++) await git(course.localPath, ['commit', '--allow-empty', '-m', `空提交 ${i}`])
    const r = await localChanges(ctx, course)
    expect(r.files).toHaveLength(30)
    expect(r.totalFiles).toBe(35)
    expect(r.commits).toHaveLength(10)
    expect(r.commits[0].subject).toBe('空提交 11')
    expect(r.totalCommits).toBe(12)
    // 没有提交改到作业文件夹：打开第一个作业文件夹（推送在哪个作业里都能做）
    expect(r.pushDir).toBe('CODE')
  })

  it('localChanges: files in a manual assignment folder open its workspace; unpushed commits that only touch it push from there', async () => {
    await setup()
    const cwd = course.localPath
    const m = createManualAssignment(ctx, { title: '读书笔记', note: '', courseId: course.id, schedule: { kind: 'weekly', weekdays: [4], time: '21:00' } })
    const { dir } = await openManualFolder(ctx, m.id)
    writeLocal(course, { [`${dir}/第一章.md`]: '笔记\n', 'notes/草稿.md': 'draft' })
    const files = (await localChanges(ctx, course)).files.sort((a, b) => (a.path < b.path ? -1 : 1))
    expect(files).toEqual([
      { path: 'notes/草稿.md', status: 'untracked', dir: null },
      { path: `${dir}/README.md`, status: 'untracked', dir },
      { path: `${dir}/第一章.md`, status: 'untracked', dir }
    ])
    // 没推送的提交没改到作业：还是打开第一个老师的作业文件夹
    await git(cwd, ['commit', '--allow-empty', '-m', '空提交'])
    expect((await localChanges(ctx, course)).pushDir).toBe('CODE')
    await git(cwd, ['add', '--', dir])
    await git(cwd, ['commit', '-m', '读书笔记'])
    expect(await localChanges(ctx, course)).toMatchObject({ totalCommits: 2, pushDir: dir })
  })

  it('commits only the selected paths, keeps other changes, and pushes to origin', async () => {
    await setup()
    writeLocal(course, {
      'assignment-01/README.md': '# 作业 1\n\n我的修改\n',
      'assignment-01/答案 1.md': '答案',
      'assignment-01/notes.md': '草稿',
      'assignment-02/README.md': '别的作业\n'
    })
    await git(course.localPath, ['add', 'assignment-02/README.md'])

    const r = await submit(ctx, course.id, { paths: ['assignment-01/README.md', 'assignment-01/答案 1.md'], message: '  提交 assignment-01  ' })
    expect(r).toEqual({ committed: true, pushed: true, commit: await head(course.localPath) })
    expect(await nameStatus()).toBe('M\tassignment-01/README.md\nA\tassignment-01/答案 1.md')
    expect((await git(course.localPath, ['log', '-1', '--format=%s|%an|%ae'])).trim()).toBe(`提交 assignment-01|${TEST_IDENTITY.name}|${TEST_IDENTITY.email}`)
    expect(await head(fx.originBare, 'main')).toBe(r.commit)
    expect(await head(course.localPath, 'origin/main')).toBe(r.commit)
    // 未选中的改动原样保留（已暂存的仍是暂存状态）
    expect(await statusOf()).toEqual(['?? assignment-01/notes.md', 'M  assignment-02/README.md'])
    expect(ctx.events).toContainEqual({ type: 'assignments-changed' })
    expect(ctx.runtime.busy.has(course.id)).toBe(false)
  })

  it('commits deleted files and staged renames', async () => {
    await setup()
    writeLocal(course, { 'assignment-01/README.md': null })
    const r1 = await submit(ctx, course.id, { paths: ['assignment-01/README.md'], message: '删除' })
    expect(r1.pushed).toBe(true)
    expect(await nameStatus()).toBe('D\tassignment-01/README.md')

    // 已暂存的重命名：原路径已不在索引和工作区里
    await git(course.localPath, ['mv', 'assignment-02/README.md', 'assignment-02/题目.md'])
    expect(await statusOf()).toEqual(['R  assignment-02/题目.md'])
    const r2 = await submit(ctx, course.id, { paths: ['assignment-02/题目.md', 'assignment-02/README.md'], message: '重命名' })
    expect(r2.pushed).toBe(true)
    expect(await nameStatus()).toBe('R100\tassignment-02/README.md\tassignment-02/题目.md')
    expect(await statusOf()).toEqual([])
    expect(await head(fx.originBare, 'main')).toBe(r2.commit)
  })

  it('validates input', async () => {
    await setup()
    writeLocal(course, { 'assignment-01/a.md': 'a' })
    await expect(submit(ctx, course.id, { paths: [], message: 'x' })).rejects.toThrow('请选择要提交的文件')
    await expect(submit(ctx, course.id, { paths: ['assignment-01/a.md'], message: '  ' })).rejects.toThrow('请填写提交说明')
    await expect(submit(ctx, course.id, { paths: ['../outside.md'], message: 'x' })).rejects.toThrow('非法路径')
    await expect(submit(ctx, course.id, { paths: ['assignment-02/README.md'], message: 'x' })).rejects.toThrow('所选文件没有改动')
    await expect(submit(ctx, 'nope', { paths: ['a'], message: 'x' })).rejects.toThrow('找不到该课程')
    expect(await statusOf()).toEqual(['?? assignment-01/a.md'])
  })

  it('refuses a folder that is its own git repository (it would be pushed as an empty link)', async () => {
    await setup()
    const nested = join(course.localPath, 'assignment-01', 'project')
    mkdirSync(nested, { recursive: true })
    await git(nested, ['init', '-q', '-b', 'main'])
    writeFileSync(join(nested, 'main.py'), 'print(1)\n')
    await git(nested, ['add', '-A'])
    await git(nested, ['commit', '-m', 'project'])
    expect((await listChanges(ctx, course, 'assignment-01')).map((c) => c.path)).toEqual(['assignment-01/project/'])
    const before = await head(course.localPath)
    await expect(submit(ctx, course.id, { paths: ['assignment-01/project/'], message: 'x' })).rejects.toThrow('独立的 git 仓库')
    await expect(submit(ctx, course.id, { paths: ['assignment-01'], message: 'x' })).rejects.toThrow('「assignment-01/project」')
    expect(await head(course.localPath)).toBe(before)
    expect(await statusOf()).toEqual(['?? assignment-01/project/'])
  })

  it('refuses files over GitHub’s 100MB limit before committing', async () => {
    await setup()
    const big = join(course.localPath, 'assignment-01', 'video.mp4')
    writeFileSync(big, '')
    truncateSync(big, 100 * 1024 * 1024 + 1)
    writeLocal(course, { 'assignment-01/a.md': 'a' })
    const before = await head(course.localPath)
    await expect(submit(ctx, course.id, { paths: ['assignment-01/a.md', 'assignment-01/video.mp4'], message: 'x' })).rejects.toThrow(
      '「assignment-01/video.mp4」有 100.0 MB'
    )
    expect(await head(course.localPath)).toBe(before)
    expect(await statusOf()).toEqual(['?? assignment-01/a.md', '?? assignment-01/video.mp4'])
  })

  it('explains GitHub rejecting a large file (GH001)', async () => {
    await setup()
    const hook = join(fx.originBare, 'hooks', 'pre-receive')
    writeFileSync(
      hook,
      `#!/bin/sh\necho "error: File assignment-01/big.bin is 120.00 MB; this exceeds GitHub's file size limit of 100.00 MB" >&2\necho "error: GH001: Large files detected." >&2\nexit 1\n`
    )
    chmodSync(hook, 0o755)
    writeLocal(course, { 'assignment-01/a.md': 'a' })
    const r = await submit(ctx, course.id, { paths: ['assignment-01/a.md'], message: 'x' })
    expect(r).toMatchObject({ committed: true, pushed: false })
    expect(r.pushError).toBe('推送被 GitHub 拒绝：提交里有超过 100MB 的文件（assignment-01/big.bin，120.00 MB），GitHub 不接收这么大的文件')
    // 「查看详情」的技术详情：命令 + 远端的原始输出
    expect(r.pushErrorDetail).toMatch(/^\$ git push origin refs\/heads\/main:refs\/heads\/main\n/)
    expect(r.pushErrorDetail).toContain('error: GH001: Large files detected.')
    expect(r.pushErrorDetail).toContain('[remote rejected]')
  })

  it('the pre-push merge does not stash a second time while an autostash is pending', async () => {
    await setup()
    writeLocal(course, { 'assignment-02/README.md': 'stashed earlier\n' })
    await git(course.localPath, ['stash', 'push', '-m', 'springsense-autostash'])
    ctx.config.update((c) => {
      c.courseState[course.id] = { stashPending: true }
    })
    await fx.remoteStudentCommit({ 'assignment-02/网页上传.md': 'web' }, 'upload from web')
    writeLocal(course, { 'assignment-01/README.md': 'not selected\n', 'assignment-01/a.md': 'a' })
    const r = await submit(ctx, course.id, { paths: ['assignment-01/a.md'], message: 'mine' })
    expect(r).toMatchObject({ committed: true, pushed: false })
    expect(r.pushError).toContain('请先恢复')
    expect((await git(course.localPath, ['stash', 'list', '--format=%s'])).trim()).toBe('On main: springsense-autostash')
    expect(ctx.config.get().courseState[course.id].stashPending).toBe(true)
  })

  it('refuses to submit while a merge conflict is unresolved', async () => {
    await setup()
    writeLocal(course, { 'assignment-01/README.md': '学生改的\n' })
    await git(course.localPath, ['commit', '-am', 'student'])
    await fx.teacherCommit({ 'assignment-01/README.md': '老师改的\n' }, 'teacher')
    await git(course.localPath, ['fetch', 'upstream'])
    await expect(git(course.localPath, ['merge', 'upstream/main'])).rejects.toThrow()
    writeLocal(course, { 'assignment-02/a.md': 'a' })
    await expect(submit(ctx, course.id, { paths: ['assignment-02/a.md'], message: 'x' })).rejects.toThrow('请先解决冲突再提交')
    await expect(push(ctx, course.id)).rejects.toThrow('请先解决冲突再推送')
  })

  it('push: nothing to push, then pushes local commits', async () => {
    await setup()
    expect(await push(ctx, course.id)).toEqual({ committed: false, pushed: true })
    writeLocal(course, { 'assignment-01/a.md': 'a' })
    await git(course.localPath, ['add', '-A'])
    await git(course.localPath, ['commit', '-m', 'local'])
    expect(await push(ctx, course.id)).toEqual({ committed: false, pushed: true })
    expect(await head(fx.originBare, 'main')).toBe(await head(course.localPath))
  })

  it('reports push failures without throwing; the commit stays local', async () => {
    await setup()
    await git(course.localPath, ['remote', 'set-url', 'origin', join(root, 'missing.git')])
    writeLocal(course, { 'assignment-01/a.md': 'a' })
    const r = await submit(ctx, course.id, { paths: ['assignment-01/a.md'], message: 'x' })
    expect(r).toMatchObject({ committed: true, pushed: false, commit: await head(course.localPath) })
    expect(r.pushError).toBeTruthy()
    expect(r.pushErrorDetail).toMatch(/^\$ git push origin refs\/heads\/main:refs\/heads\/main\n[\s\S]*missing\.git/)
    expect(ctx.runtime.busy.has(course.id)).toBe(false)
    expect(await statusOf()).toEqual([])
  })

  it('remote ahead: fetches, merges origin via mergeIncoming and pushes again', async () => {
    await setup()
    const remote = await fx.remoteStudentCommit({ 'assignment-02/网页上传.md': 'web' }, 'upload from web')
    vi.mocked(mergeIncoming).mockImplementationOnce(async (_ctx, c, source) => {
      // 最小替身：真实实现见 sync.ts（含暂存与冲突处理）
      await git(c.localPath, ['merge', '--no-edit', `origin/${c.branch}`])
      return { courseId: c.id, ok: true, newCommits: 1, ...(source === 'origin' ? {} : { error: 'wrong source' }) }
    })
    writeLocal(course, { 'assignment-01/a.md': 'a' })
    const r = await submit(ctx, course.id, { paths: ['assignment-01/a.md'], message: 'mine' })
    expect(r).toMatchObject({ committed: true, pushed: true })
    expect(vi.mocked(mergeIncoming)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(mergeIncoming).mock.calls[0][2]).toBe('origin')
    const originMain = await head(fx.originBare, 'main')
    expect(originMain).toBe(await head(course.localPath))
    await git(fx.originBare, ['merge-base', '--is-ancestor', remote, originMain])
    await git(fx.originBare, ['merge-base', '--is-ancestor', r.commit!, originMain])
  })

  it('remote ahead: returns the conflict reported by mergeIncoming', async () => {
    await setup()
    await fx.remoteStudentCommit({ 'assignment-01/README.md': 'web\n' }, 'upload from web')
    const conflict: ConflictState = {
      courseId: course.id,
      kind: 'merge',
      source: 'origin',
      files: [{ path: 'assignment-01/README.md', binary: false, mineExists: true, incomingExists: true, baseExists: true, resolved: false }]
    }
    vi.mocked(mergeIncoming).mockResolvedValueOnce({ courseId: course.id, ok: false, newCommits: 1, conflict })
    writeLocal(course, { 'assignment-01/README.md': 'local\n' })
    const r = await submit(ctx, course.id, { paths: ['assignment-01/README.md'], message: 'mine' })
    expect(r).toEqual({ committed: true, pushed: false, conflict, commit: await head(course.localPath) })
    // 已 fetch 过远端
    expect(existsSync(join(course.localPath, '.git', 'FETCH_HEAD'))).toBe(true)
  })

  // 以下两个用例走真实的 mergeIncoming（sync.ts）
  it('integration: remote has new commits → auto merge → push succeeds', async () => {
    await setup()
    const remote = await fx.remoteStudentCommit({ 'assignment-02/网页上传.md': 'web' }, 'upload from web')
    writeLocal(course, { 'assignment-01/a.md': 'a', 'assignment-01/未选.md': 'keep me' })
    const r = await submit(ctx, course.id, { paths: ['assignment-01/a.md'], message: 'mine' })
    expect(r).toMatchObject({ committed: true, pushed: true })
    expect(await head(fx.originBare, 'main')).toBe(await head(course.localPath))
    await git(fx.originBare, ['merge-base', '--is-ancestor', remote, 'main'])
    expect(await statusOf()).toEqual(['?? assignment-01/未选.md'])
  })

  it('integration: conflicting remote commit → returns conflict', async () => {
    await setup()
    await fx.remoteStudentCommit({ 'assignment-01/README.md': 'web\n' }, 'upload from web')
    writeLocal(course, { 'assignment-01/README.md': 'local\n' })
    const r = await submit(ctx, course.id, { paths: ['assignment-01/README.md'], message: 'mine' })
    expect(r).toMatchObject({ committed: true, pushed: false })
    expect(r.conflict).toMatchObject({ kind: 'merge', source: 'origin' })
    expect(r.conflict!.files.map((f) => f.path)).toEqual(['assignment-01/README.md'])
  })

  /** 学生提交并推送 files，之后另一台电脑又推送了一个提交（本地推送会被拒绝，先合并 origin） */
  async function pushedThenRemoteAhead(files: Record<string, string>, remote: Record<string, string>): Promise<void> {
    writeLocal(course, files)
    await git(course.localPath, ['add', '-A'])
    await git(course.localPath, ['commit', '-m', 'tracked files'])
    await git(course.localPath, ['push', 'origin', 'HEAD:main'])
    await fx.remoteStudentCommit(remote, 'upload from web')
  }
  const readLocal = (rel: string): string => readFileSync(join(course.localPath, rel), 'utf8')

  it('the pre-push merge keeps a folder made where a tracked file was deleted, and reports renamed files', async () => {
    await setup()
    await pushedThenRemoteAhead({ 'assignment-01/data': 'placeholder\n' }, { 'assignment-02/notes.md': 'web notes\n' })
    rmSync(join(course.localPath, 'assignment-01/data'))
    writeLocal(course, { 'assignment-01/data/result.csv': 'MY RESULTS\n', 'assignment-02/notes.md': 'my notes\n', 'assignment-01/a.md': 'a' })
    const r = await submit(ctx, course.id, { paths: ['assignment-01/a.md'], message: 'mine' })
    expect(r).toMatchObject({
      committed: true,
      pushed: true,
      notice: '远端作业库里的 assignment-02/notes.md 与你未提交的文件同名，你的文件已改名为 assignment-02/notes（我的）.md'
    })
    expect(readLocal('assignment-01/data/result.csv')).toBe('MY RESULTS\n')
    expect(readLocal('assignment-02/notes（我的）.md')).toBe('my notes\n')
    expect(await statusOf()).toEqual([' D assignment-01/data', '?? assignment-01/data/result.csv', '?? assignment-02/notes（我的）.md'])
    expect(await head(fx.originBare, 'main')).toBe(await head(course.localPath))
  })

  it('the pre-push merge keeps a file made where a tracked folder was deleted', async () => {
    await setup()
    await pushedThenRemoteAhead({ 'assignment-01/starter/a.py': 'a\n', 'assignment-01/starter/b.py': 'b\n' }, { 'assignment-02/web.md': 'web\n' })
    rmSync(join(course.localPath, 'assignment-01/starter'), { recursive: true })
    writeLocal(course, { 'assignment-01/starter': 'MY FILE\n', 'assignment-01/a.md': 'a' })
    const r = await submit(ctx, course.id, { paths: ['assignment-01/a.md'], message: 'mine' })
    expect(r).toEqual({ committed: true, pushed: true, commit: r.commit })
    expect(readLocal('assignment-01/starter')).toBe('MY FILE\n')
    expect(await statusOf()).toEqual([' D assignment-01/starter/a.py', ' D assignment-01/starter/b.py', '?? assignment-01/starter'])
  })

  it('a sync and a submit running at the same time each clear only their own busy state', async () => {
    await setup()
    const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    const offline = { stdout: '', stderr: 'fatal: unable to access: Could not resolve host: github.com', exitCode: 128 }
    const run = ctx.git.run
    ctx.git.run = async (args, opts) => {
      if (args[0] !== 'fetch' && args[0] !== 'push') return run(args, opts)
      await sleep(300)
      return offline
    }
    writeLocal(course, { 'assignment-01/a.md': 'a' })
    const syncing = syncCourse(ctx, course.id)
    await sleep(50)
    const submitting = submit(ctx, course.id, { paths: ['assignment-01/a.md'], message: 'x' })
    const [synced, submitted] = await Promise.all([syncing, submitting])
    expect(synced.ok).toBe(false)
    expect(submitted).toMatchObject({ committed: true, pushed: false })
    expect(ctx.runtime.busy.has(course.id)).toBe(false)
    expect((await getCourseStatus(ctx, course.id)).state).toMatchObject({ kind: 'error', message: synced.error })
  })

  it('never holds the worktree lock during network operations', async () => {
    await setup()
    const run = ctx.git.run
    const seen: [string, boolean][] = []
    ctx.git.run = async (args, opts) => {
      if (opts.network) {
        const free = await Promise.race([
          withWorktreeLock(ctx, course.id, async () => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000))
        ])
        seen.push([args[0], free])
      }
      return run(args, opts)
    }
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    await fx.remoteStudentCommit({ 'assignment-02/网页上传.md': 'web' }, 'upload from web')
    writeLocal(course, { 'assignment-01/README.md': 'uncommitted\n', 'assignment-01/a.md': 'a' })
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    // 同步已经合并了作业库上的那次提交；之后又来一次，推送才会被拒绝、再获取合并
    await fx.remoteStudentCommit({ 'assignment-02/网页上传 2.md': 'web' }, 'upload from web again')
    expect(await submit(ctx, course.id, { paths: ['assignment-01/a.md'], message: 'mine' })).toMatchObject({ pushed: true })
    expect(seen.map(([cmd]) => cmd)).toEqual(['fetch', 'fetch', 'push', 'fetch', 'push'])
    expect(seen.every(([, free]) => free)).toBe(true)
  })
})

describe('.DS_Store 和仓库根目录的 .gitignore', () => {
  let root = ''
  let fx: CourseFixture
  let ctx: TestContext
  let course: Course
  afterEach(() => removeDir(root))

  async function setup(files?: Record<string, string>): Promise<void> {
    root = makeTempDir('submit-rules-')
    fx = await createCourseFixture(root, files)
    ctx = testContext(root)
    course = await cloneFixtureCourse(ctx, fx)
  }
  const committed = async (rev = 'HEAD'): Promise<string> => (await git(course.localPath, ['show', '--name-status', '--format=', rev])).trim()
  const subject = async (rev = 'HEAD'): Promise<string> => (await git(course.localPath, ['log', '-1', '--format=%s', rev])).trim()
  const gitignore = (): string => readFileSync(join(course.localPath, '.gitignore'), 'utf8')
  const statusOf = async (): Promise<string[]> => (await statusEntries(ctx, course.localPath)).map((e) => `${e.x}${e.y} ${e.path}`).sort()
  const byPath = <T extends { path: string }>(list: T[]): T[] => [...list].sort((a, b) => (a.path < b.path ? -1 : 1))

  it('系统放的文件（.DS_Store、Thumbs.db、desktop.ini）不算改动：提交面板不列、课程卡片和作业看板不数；新建的 .gitignore 标成忽略规则', async () => {
    await setup()
    writeLocal(course, {
      'assignment-01/.DS_Store': 'x',
      'assignment-01/sub/desktop.ini': 'x',
      'Thumbs.db': 'x',
      '.DS_Store': 'x',
      'assignment-01/答案.md': 'a',
      '.gitignore': '*.log\n'
    })
    expect(byPath(await listChanges(ctx, course, 'assignment-01'))).toEqual([
      { path: '.gitignore', status: 'untracked', inAssignment: false, ignoreRules: true },
      { path: 'assignment-01/答案.md', status: 'untracked', inAssignment: true }
    ])
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ dirtyFiles: 2 })
    const local = await localChanges(ctx, course)
    expect(local.totalFiles).toBe(2)
    expect(local.files.map((f) => f.path).sort()).toEqual(['.gitignore', 'assignment-01/答案.md'])
    // 删掉了的 .gitignore 不跟着作业提交，照常是作业文件夹外的改动
    await git(course.localPath, ['add', '.gitignore'])
    await git(course.localPath, ['commit', '-m', 'rules'])
    rmSync(join(course.localPath, '.gitignore'))
    expect((await listChanges(ctx, course, 'assignment-01')).find((f) => f.path === '.gitignore')).toEqual({ path: '.gitignore', status: 'deleted', inAssignment: false })
  })

  it('有 .DS_Store 时提交：根目录的 .gitignore 补上 .DS_Store 一行，在作业前面单独提交、一起推送，.DS_Store 本身不提交', async () => {
    await setup()
    writeLocal(course, { 'assignment-01/答案.md': 'a', 'assignment-01/.DS_Store': 'x' })
    const r = await submit(ctx, course.id, { paths: ['assignment-01/答案.md'], message: '交作业' })
    expect(r).toMatchObject({ committed: true, pushed: true, commit: (await git(course.localPath, ['rev-parse', 'HEAD'])).trim() })
    expect(await committed()).toBe('A\tassignment-01/答案.md')
    expect(await subject()).toBe('交作业')
    expect(await committed('HEAD~1')).toBe('A\t.gitignore')
    expect(await subject('HEAD~1')).toBe('更新忽略规则（.gitignore）')
    expect((await git(fx.originBare, ['rev-parse', 'main'])).trim()).toBe((await git(course.localPath, ['rev-parse', 'HEAD'])).trim())
    expect(gitignore()).toBe('.DS_Store\n')
    expect(await statusOf()).toEqual([])
    // 已经有这一行了：之后再交作业不再动它
    writeLocal(course, { 'assignment-01/答案.md': 'b', 'assignment-02/.DS_Store': 'x' })
    await submit(ctx, course.id, { paths: ['assignment-01/答案.md'], message: '改答案' })
    expect(await committed()).toBe('M\tassignment-01/答案.md')
  })

  it('老师的 .gitignore（CRLF、结尾没换行）：补上 .DS_Store 时原来的内容不动；没有 .DS_Store 时不碰它', async () => {
    await setup({ ...DEFAULT_COURSE_FILES, '.gitignore': '# 老师的\r\n*.log' })
    writeLocal(course, { 'assignment-01/a.md': 'a' })
    await submit(ctx, course.id, { paths: ['assignment-01/a.md'], message: 'a' })
    expect(await committed()).toBe('A\tassignment-01/a.md')
    expect(gitignore()).toBe('# 老师的\r\n*.log')
    writeLocal(course, { 'assignment-01/b.md': 'b', 'assignment-01/.DS_Store': 'x' })
    await submit(ctx, course.id, { paths: ['assignment-01/b.md'], message: 'b' })
    expect(await committed()).toBe('A\tassignment-01/b.md')
    expect(await committed('HEAD~1')).toBe('M\t.gitignore')
    expect(gitignore()).toBe('# 老师的\r\n*.log\r\n.DS_Store\r\n')
  })

  it('「添加到 .gitignore」加的规则勾选着就和作业一起提交（有 .DS_Store 时同一次补上）；取消勾选的不提交，也不再往里加', async () => {
    await setup()
    writeLocal(course, { 'assignment-01/答案.md': 'a', 'assignment-01/data.csv': 'x', 'assignment-01/.DS_Store': 'x' })
    await addToGitignore(ctx, course.id, 'assignment-01/data.csv')
    // 取消了勾选：.gitignore 不在所选路径里
    await submit(ctx, course.id, { paths: ['assignment-01/答案.md'], message: '只交答案' })
    expect(await committed()).toBe('A\tassignment-01/答案.md')
    expect(gitignore()).toBe('/assignment-01/data.csv\n')
    expect(await statusOf()).toEqual(['?? .gitignore', '?? assignment-01/.DS_Store'])

    writeLocal(course, { 'assignment-01/答案.md': 'b' })
    await submit(ctx, course.id, { paths: ['assignment-01/答案.md', '.gitignore'], message: '一起交' })
    expect(await committed()).toBe('M\tassignment-01/答案.md')
    expect(await committed('HEAD~1')).toBe('A\t.gitignore')
    expect(gitignore()).toBe('/assignment-01/data.csv\n.DS_Store\n')
    expect(await statusOf()).toEqual([])
    expect((await git(course.localPath, ['ls-files'])).split('\n')).not.toContain('assignment-01/data.csv')
  })

  it('以前提交过的 .DS_Store 这类文件改了、删了照常算改动：列出来、数进去，提交之后作业库里也删掉了', async () => {
    await setup({ ...DEFAULT_COURSE_FILES, 'assignment-01/图片/a.png': 'png', 'assignment-01/图片/.DS_Store': 'x', 'assignment-01/Thumbs.db': 'x' })
    rmSync(join(course.localPath, 'assignment-01/图片'), { recursive: true })
    writeLocal(course, { 'assignment-01/Thumbs.db': 'y', 'assignment-01/新/.DS_Store': 'x' })
    const changes = await listChanges(ctx, course, 'assignment-01')
    expect(byPath(changes).map((f) => `${f.status} ${f.path}`)).toEqual([
      'modified assignment-01/Thumbs.db',
      'deleted assignment-01/图片/.DS_Store',
      'deleted assignment-01/图片/a.png'
    ])
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ dirtyFiles: 3 })
    expect((await localChanges(ctx, course)).totalFiles).toBe(3)
    await submit(ctx, course.id, { paths: changes.map((f) => f.path), message: '删掉图片' })
    expect(await git(course.localPath, ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'assignment-01/图片'])).toBe('')
    expect(await statusOf()).toEqual([])
  })

  it('只勾了 .gitignore：用你写的说明提交它一个', async () => {
    await setup()
    writeLocal(course, { 'assignment-01/data.csv': 'x' })
    await addToGitignore(ctx, course.id, 'assignment-01/data.csv')
    const before = (await git(course.localPath, ['rev-list', '--count', 'HEAD'])).trim()
    await submit(ctx, course.id, { paths: ['.gitignore'], message: '忽略数据文件' })
    expect(await committed()).toBe('A\t.gitignore')
    expect(await subject()).toBe('忽略数据文件')
    expect((await git(course.localPath, ['rev-list', '--count', 'HEAD'])).trim()).toBe(String(Number(before) + 1))
  })

  it('撤回带着忽略规则交的作业：只撤回作业，规则留着；.gitignore 又改了也能撤回', async () => {
    await setup()
    writeLocal(course, { 'assignment-01/答案.md': 'a', 'assignment-01/data.csv': 'x', 'assignment-01/.DS_Store': 'x' })
    await addToGitignore(ctx, course.id, 'assignment-01/data.csv')
    const r = await submit(ctx, course.id, { paths: ['assignment-01/答案.md', '.gitignore'], message: '交作业' })
    writeLocal(course, { 'assignment-01/其它.md': 'o' })
    await addToGitignore(ctx, course.id, 'assignment-01/其它.md')
    await revertCommit(ctx, course.id, r.commit!)
    expect(await committed()).toBe('D\tassignment-01/答案.md')
    expect(gitignore()).toBe('/assignment-01/data.csv\n.DS_Store\n/assignment-01/其它.md\n')
    expect(await git(course.localPath, ['show', 'HEAD:.gitignore'])).toBe('/assignment-01/data.csv\n.DS_Store\n')
    expect(await statusOf()).toEqual([' M .gitignore'])
  })

  it('提交过的 .gitignore 被删掉了：「添加到 .gitignore」不新建一个只有这条规则的（不然提交时原来的规则都丢了）', async () => {
    await setup({ ...DEFAULT_COURSE_FILES, '.gitignore': '*.log\n__pycache__/\n' })
    rmSync(join(course.localPath, '.gitignore'))
    writeLocal(course, { 'assignment-01/data.csv': 'x' })
    await expect(addToGitignore(ctx, course.id, 'assignment-01/data.csv')).rejects.toThrow('仓库根目录的 .gitignore 被删掉了，请先恢复它再添加规则')
    expect(existsSync(join(course.localPath, '.gitignore'))).toBe(false)
    expect((await listChanges(ctx, course, 'assignment-01')).find((f) => f.path === '.gitignore')).toEqual({ path: '.gitignore', status: 'deleted', inAssignment: false })
  })

  it('合并冲突中不能「添加到 .gitignore」：合并带进来的老师的文件不会被移出这次合并（完成合并时就被删掉了）', async () => {
    await setup()
    writeLocal(course, { 'assignment-02/README.md': 'student version\n' })
    await git(course.localPath, ['commit', '-am', 'my edit'])
    await fx.teacherCommit({ 'assignment-02/README.md': 'teacher version\n', 'assignment-03/data.csv': '1,2\n' }, 'Teacher edit')
    expect((await syncCourse(ctx, course.id)).conflict?.kind).toBe('merge')
    expect(await statusOf()).toContain('A  assignment-03/data.csv')
    await expect(addToGitignore(ctx, course.id, 'assignment-03/data.csv')).rejects.toThrow('请先解决冲突再添加到 .gitignore')
    expect(await statusOf()).toContain('A  assignment-03/data.csv')
    expect(existsSync(join(course.localPath, '.gitignore'))).toBe(false)
  })

  it('删掉了的 .gitignore 不会被补回来；所选文件没有改动时不动 .gitignore', async () => {
    await setup({ ...DEFAULT_COURSE_FILES, '.gitignore': '*.log\n' })
    writeLocal(course, { 'assignment-01/.DS_Store': 'x', 'assignment-01/a.md': 'a' })
    await expect(submit(ctx, course.id, { paths: ['assignment-02/README.md'], message: 'x' })).rejects.toThrow('所选文件没有改动')
    expect(gitignore()).toBe('*.log\n')
    rmSync(join(course.localPath, '.gitignore'))
    await submit(ctx, course.id, { paths: ['assignment-01/a.md'], message: 'a' })
    expect(await committed()).toBe('A\tassignment-01/a.md')
    expect(existsSync(join(course.localPath, '.gitignore'))).toBe(false)
  })
})
