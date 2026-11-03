import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommitInfo, Course } from '@shared/types'
import { discard, fileAt, log, restoreFile, revertCommit } from '../src/main/core/history'
import { statusEntries } from '../src/main/core/repo'
import { submit } from '../src/main/core/submit'
import {
  cloneFixtureCourse,
  createCourseFixture,
  DEFAULT_COURSE_FILES,
  git,
  makeTempDir,
  removeDir,
  testContext,
  writeLocal,
  type CourseFixture,
  type TestContext
} from './helpers/fixtures'

describe('history', () => {
  let root = ''
  let fx: CourseFixture
  let ctx: TestContext
  let course: Course

  afterEach(() => removeDir(root))

  async function setup(opts: { now?: () => Date } = {}): Promise<void> {
    root = makeTempDir('history-test-')
    fx = await createCourseFixture(root)
    ctx = testContext(root, opts)
    course = await cloneFixtureCourse(ctx, fx)
  }

  const head = async (cwd: string, ref = 'HEAD'): Promise<string> => (await git(cwd, ['rev-parse', ref])).trim()
  const statusOf = async (): Promise<string[]> => (await statusEntries(ctx, course.localPath)).map((e) => `${e.x}${e.y} ${e.path}`).sort()
  const readLocal = (rel: string): string => readFileSync(join(course.localPath, rel), 'utf8')
  /** 学生提交并推送一个文件 */
  async function commitFile(rel: string, content: string, message: string): Promise<string> {
    writeLocal(course, { [rel]: content })
    const r = await submit(ctx, course.id, { paths: [rel], message })
    expect(r.pushed).toBe(true)
    return r.commit!
  }
  const bySha = (list: CommitInfo[], sha: string): CommitInfo => list.find((c) => c.sha === sha)!

  it('log: isMine, pushed, isMerge, files, dir and path filters', async () => {
    await setup()
    const initial = await head(course.localPath)
    const c1 = await commitFile('assignment-01/answer.md', 'v1\n', '提交作业 1')
    writeLocal(course, { 'assignment-02/a.md': 'a' })
    await git(course.localPath, ['add', '-A'])
    await git(course.localPath, ['commit', '-m', '本地提交', '-m', '说明正文'])
    const c2 = await head(course.localPath)
    const teacher = await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3\n' }, 'Publish assignment 03')
    await git(course.localPath, ['fetch', 'upstream'])
    await git(course.localPath, ['merge', '--no-edit', 'upstream/main'])
    const merge = await head(course.localPath)

    const all = await log(ctx, course.id, {})
    expect(all.map((c) => c.sha).sort()).toEqual([initial, c1, c2, teacher, merge].sort())
    expect(bySha(all, initial)).toMatchObject({ isMine: false, pushed: true, isMerge: false, subject: 'Initial course content', authorName: 'Teacher' })
    expect(bySha(all, c1)).toMatchObject({
      shortSha: c1.slice(0, bySha(all, c1).shortSha.length),
      subject: '提交作业 1',
      body: '',
      isMine: true,
      pushed: true,
      isMerge: false,
      authorName: 'Test Student',
      authorEmail: 'student@example.com',
      files: [{ path: 'assignment-01/answer.md', status: 'added' }]
    })
    expect(bySha(all, c1).date).toMatch(/^\d{4}-\d\d-\d\dT/)
    expect(bySha(all, c2)).toMatchObject({ subject: '本地提交', body: '说明正文', isMine: true, pushed: false })
    expect(bySha(all, teacher)).toMatchObject({ isMine: false, pushed: false, files: [{ path: 'assignment-03/README.md', status: 'added' }] })
    expect(bySha(all, merge)).toMatchObject({ isMine: true, pushed: false, isMerge: true, files: [] })

    const inDir = await log(ctx, course.id, { dir: 'assignment-01' })
    expect(inDir.map((c) => c.sha)).toEqual([c1, initial])
    expect((await log(ctx, course.id, { limit: 2 })).length).toBe(2)

    // 单文件 + 重命名（--follow）
    await git(course.localPath, ['mv', 'assignment-01/answer.md', 'assignment-01/最终 答案.md'])
    await git(course.localPath, ['commit', '-m', '重命名'])
    const renamed = await head(course.localPath)
    const fileLog = await log(ctx, course.id, { path: 'assignment-01/最终 答案.md' })
    expect(fileLog.map((c) => [c.sha, c.files])).toEqual([
      [renamed, [{ path: 'assignment-01/最终 答案.md', status: 'renamed' }]],
      [c1, [{ path: 'assignment-01/answer.md', status: 'added' }]]
    ])
    await expect(log(ctx, course.id, { path: '../x' })).rejects.toThrow('非法路径')
  })

  it('log: without an upstream remote every commit counts as mine, except ones by others already on the homework repo', async () => {
    await setup()
    ctx.config.update((c) => {
      c.courses[0].upstreamUrl = null
    })
    const mine = await commitFile('assignment-01/answer.md', 'a', '交作业')
    writeLocal(course, { 'assignment-01/draft.md': 'd' })
    await git(course.localPath, ['add', '-A'])
    await git(course.localPath, ['commit', '-m', '草稿'], { GIT_AUTHOR_NAME: 'Someone Else', GIT_AUTHOR_EMAIL: 'else@example.com' })
    const local = await head(course.localPath)
    const list = await log(ctx, course.id, {})
    expect(list).toHaveLength(3)
    // 还没推送的都是你在这台电脑上提交的；推送过的看作者：作业库里原来的内容（fork 来的，老师写的）不是你的
    expect(bySha(list, local)).toMatchObject({ isMine: true, pushed: false })
    expect(bySha(list, mine)).toMatchObject({ isMine: true, pushed: true })
    expect(list[2]).toMatchObject({ isMine: false, pushed: true, authorName: 'Teacher' })
  })

  it('revertCommit: creates a reverse commit and pushes it, keeping unrelated local changes', async () => {
    await setup()
    const c1 = await commitFile('assignment-01/answer.md', 'v1\n', '提交作业 1')
    writeLocal(course, { 'assignment-02/README.md': '未提交的改动\n' })

    const r = await revertCommit(ctx, course.id, c1)
    expect(r).toMatchObject({ committed: true, pushed: true })
    expect(r.commit).toBe(await head(course.localPath))
    expect(await head(fx.originBare, 'main')).toBe(r.commit)
    expect((await git(course.localPath, ['log', '-1', '--format=%s%n%b'])).trim()).toBe(`撤回提交：提交作业 1\nThis reverts commit ${c1}.`)
    expect(existsSync(join(course.localPath, 'assignment-01/answer.md'))).toBe(false)
    expect(await statusOf()).toEqual([' M assignment-02/README.md'])

    // 再撤回一次：改动已经不存在
    await expect(revertCommit(ctx, course.id, c1)).rejects.toThrow('已经被撤回过了')
    expect(existsSync(join(course.localPath, '.git', 'REVERT_HEAD'))).toBe(false)
    expect(await statusOf()).toEqual([' M assignment-02/README.md'])
  })

  it('revertCommit: refuses when later commits changed the same lines', async () => {
    await setup()
    const c1 = await commitFile('assignment-01/answer.md', 'v1\n', 'v1')
    const c2 = await commitFile('assignment-01/answer.md', 'v2\n', 'v2')
    writeLocal(course, { 'assignment-02/README.md': '未提交的改动\n' })
    await expect(revertCommit(ctx, course.id, c1)).rejects.toThrow('无法自动撤回')
    expect(await head(course.localPath)).toBe(c2)
    expect(existsSync(join(course.localPath, '.git', 'REVERT_HEAD'))).toBe(false)
    expect(readLocal('assignment-01/answer.md')).toBe('v2\n')
    expect(await statusOf()).toEqual([' M assignment-02/README.md'])
  })

  it('revertCommit: only my own non-merge commits, and not over local changes', async () => {
    await setup()
    const initial = await head(course.localPath)
    await expect(revertCommit(ctx, course.id, initial)).rejects.toThrow('只能撤回你自己的提交')
    await expect(revertCommit(ctx, course.id, 'deadbeef')).rejects.toThrow('找不到这个版本')
    await expect(revertCommit(ctx, course.id, '--help')).rejects.toThrow('找不到这个版本')

    const c1 = await commitFile('assignment-01/answer.md', 'v1\n', 'v1')
    writeLocal(course, { 'assignment-01/answer.md': '还没提交的修改\n' })
    await expect(revertCommit(ctx, course.id, c1)).rejects.toThrow('撤回前请先提交或丢弃这些文件里的改动：assignment-01/answer.md')
    expect(readLocal('assignment-01/answer.md')).toBe('还没提交的修改\n')

    await git(course.localPath, ['checkout', '--', '.'])
    await fx.teacherCommit({ 'assignment-03/README.md': '# 3\n' }, 'teacher')
    await git(course.localPath, ['fetch', 'upstream'])
    await git(course.localPath, ['merge', '--no-edit', 'upstream/main'])
    await expect(revertCommit(ctx, course.id, await head(course.localPath))).rejects.toThrow('只能撤回你自己的提交')
  })

  it('fileAt and restoreFile', async () => {
    await setup()
    const c1 = await commitFile('assignment-01/answer.md', 'v1\n', 'v1')
    writeFileSync(join(course.localPath, 'assignment-01/pic.png'), Buffer.from([137, 80, 0, 71]))
    const c2 = (await submit(ctx, course.id, { paths: ['assignment-01/pic.png'], message: 'pic' })).commit!
    await commitFile('assignment-01/answer.md', 'v2\n', 'v2')

    expect(await fileAt(ctx, course.id, c1, 'assignment-01/answer.md')).toEqual({ kind: 'text', content: 'v1\n' })
    const bin = await fileAt(ctx, course.id, c2, 'assignment-01/pic.png')
    expect(bin).toMatchObject({ kind: 'binary', size: 4 })
    expect(bin.kind === 'binary' && Array.from(bin.data!)).toEqual([137, 80, 0, 71])
    await expect(fileAt(ctx, course.id, c1, 'assignment-01/pic.png')).rejects.toThrow('该版本中没有这个文件')
    await expect(fileAt(ctx, course.id, c1, '.git/config')).rejects.toThrow('非法路径')

    await restoreFile(ctx, course.id, c1, 'assignment-01/answer.md')
    expect(readLocal('assignment-01/answer.md')).toBe('v1\n')
    expect(await statusOf()).toEqual([' M assignment-01/answer.md'])
    // 已删除的文件也能恢复
    writeLocal(course, { 'assignment-01/pic.png': null })
    await restoreFile(ctx, course.id, c2, 'assignment-01/pic.png')
    expect(Array.from(readFileSync(join(course.localPath, 'assignment-01/pic.png')))).toEqual([137, 80, 0, 71])
  })

  it('versions from before a rename are listed under their old path and restore to the current path', async () => {
    await setup()
    const v1 = await commitFile('assignment-01/draft.md', 'line 1\nline 2\nline 3\nline 4\n', 'v1')
    // 在应用里改名并修改后一起提交（files.rename = 文件系统改名）
    renameSync(join(course.localPath, 'assignment-01/draft.md'), join(course.localPath, 'assignment-01/final.md'))
    writeLocal(course, { 'assignment-01/final.md': 'line 1\nline 2\nline 3\nline 4 改过\n' })
    const r = await submit(ctx, course.id, { paths: ['assignment-01/final.md', 'assignment-01/draft.md'], message: '改名' })

    const list = await log(ctx, course.id, { path: 'assignment-01/final.md' })
    expect(list.map((c) => [c.sha, c.files])).toEqual([
      [r.commit, [{ path: 'assignment-01/final.md', status: 'renamed' }]],
      [v1, [{ path: 'assignment-01/draft.md', status: 'added' }]]
    ])
    const old = list[1].files[0].path
    expect(await fileAt(ctx, course.id, v1, old)).toEqual({ kind: 'text', content: 'line 1\nline 2\nline 3\nline 4\n' })
    await restoreFile(ctx, course.id, v1, old, 'assignment-01/final.md')
    expect(readLocal('assignment-01/final.md')).toBe('line 1\nline 2\nline 3\nline 4\n')
    expect(existsSync(join(course.localPath, 'assignment-01/draft.md'))).toBe(false)
    expect(await statusOf()).toEqual([' M assignment-01/final.md'])
  })

  it('restoreFile and discard back up uncommitted content first', async () => {
    await setup({ now: () => new Date(2026, 9, 16, 10, 20, 30) })
    const backups = join(ctx.paths.userData, 'backups', course.id)
    const c1 = await commitFile('assignment-01/answer.md', 'v1\n', 'v1')
    writeLocal(course, { 'assignment-01/answer.md': '一小时没提交的修改\n' })
    await restoreFile(ctx, course.id, c1, 'assignment-01/answer.md')
    expect(readLocal('assignment-01/answer.md')).toBe('v1\n')
    expect(readFileSync(join(backups, '20261016-102030', 'assignment-01/answer.md'), 'utf8')).toBe('一小时没提交的修改\n')

    // 同一秒内再恢复：不覆盖上一次的备份；没有未提交改动时不备份
    writeLocal(course, { 'assignment-01/answer.md': '第二次的修改\n' })
    await restoreFile(ctx, course.id, c1, 'assignment-01/answer.md')
    await restoreFile(ctx, course.id, c1, 'assignment-01/answer.md')
    expect(readFileSync(join(backups, '20261016-102030', 'assignment-01/answer.md'), 'utf8')).toBe('一小时没提交的修改\n')
    expect(readFileSync(join(backups, '20261016-102030-2', 'assignment-01/answer.md'), 'utf8')).toBe('第二次的修改\n')
    expect(existsSync(join(backups, '20261016-102030-3'))).toBe(false)

    writeLocal(course, { 'assignment-01/answer.md': '要丢弃的修改\n', 'assignment-01/new.md': 'new' })
    await discard(ctx, course.id, ['assignment-01/answer.md', 'assignment-01/new.md'])
    expect(readLocal('assignment-01/answer.md')).toBe('v1\n')
    expect(readFileSync(join(backups, '20261016-102030-3', 'assignment-01/answer.md'), 'utf8')).toBe('要丢弃的修改\n')
    // 移到废纸篓的文件本身可以找回，不另外备份
    expect(existsSync(join(backups, '20261016-102030-3', 'assignment-01/new.md'))).toBe(false)
  })

  it('discard: untracked, staged new, staged rename and tracked changes', async () => {
    await setup()
    const cwd = course.localPath
    writeLocal(course, { 'assignment-01/new.md': 'new', 'assignment-01/staged.md': 'staged', 'assignment-01/README.md': '改了\n', 'CODE/readme.md': null })
    await git(cwd, ['add', 'assignment-01/staged.md', 'assignment-01/README.md'])
    writeLocal(course, { 'assignment-01/staged.md': 'staged then edited', 'assignment-01/README.md': '又改了\n' })
    await git(cwd, ['mv', 'assignment-02/README.md', 'assignment-02/题目.md'])
    writeLocal(course, { 'assignment-02/other.md': 'keep' })
    expect(await statusOf()).toEqual([
      ' D CODE/readme.md',
      '?? assignment-01/new.md',
      '?? assignment-02/other.md',
      'AM assignment-01/staged.md',
      'MM assignment-01/README.md',
      'R  assignment-02/题目.md'
    ])

    await discard(ctx, course.id, ['assignment-01/new.md', 'assignment-01/staged.md', 'assignment-02/题目.md', 'assignment-01/README.md', 'CODE/readme.md'])
    expect(await statusOf()).toEqual(['?? assignment-02/other.md'])
    expect(ctx.trashed.sort()).toEqual([join(cwd, 'assignment-01/new.md'), join(cwd, 'assignment-01/staged.md'), join(cwd, 'assignment-02/题目.md')].sort())
    expect(readLocal('assignment-01/README.md')).toBe(DEFAULT_COURSE_FILES['assignment-01/README.md'])
    expect(readLocal('assignment-02/README.md')).toBe(DEFAULT_COURSE_FILES['assignment-02/README.md'])
    expect(readLocal('CODE/readme.md')).toBe(DEFAULT_COURSE_FILES['CODE/readme.md'])
    await expect(discard(ctx, course.id, ['/etc/hosts'])).rejects.toThrow('非法路径')
  })

  it.runIf(process.platform !== 'win32')('discard removes symlinks that point outside the repo or nowhere, without reading through them', async () => {
    await setup()
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.txt'), 'SECRET')
    const a1 = join(course.localPath, 'assignment-01')
    symlinkSync('README.md', join(a1, 'tracked.md'))
    await git(course.localPath, ['add', 'assignment-01/tracked.md'])
    await git(course.localPath, ['commit', '-m', 'tracked link'])
    renameSync(join(a1, 'tracked.md'), join(root, 'old-link'))
    symlinkSync(join(outside, 'secret.txt'), join(a1, 'tracked.md')) // 已跟踪的链接被改成指到仓库外
    symlinkSync(join(outside, 'secret.txt'), join(a1, 'link.txt'))
    symlinkSync(join(outside, 'missing.txt'), join(a1, 'dangling.txt'))
    expect(await statusOf()).toEqual([' M assignment-01/tracked.md', '?? assignment-01/dangling.txt', '?? assignment-01/link.txt'])
    await discard(ctx, course.id, ['assignment-01/link.txt', 'assignment-01/dangling.txt', 'assignment-01/tracked.md'])
    expect(await statusOf()).toEqual([])
    expect(readLocal('assignment-01/tracked.md')).toBe(DEFAULT_COURSE_FILES['assignment-01/README.md'])
    expect(ctx.trashed.sort()).toEqual([join(a1, 'dangling.txt'), join(a1, 'link.txt')])
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('SECRET')
    expect(existsSync(join(ctx.paths.userData, 'backups'))).toBe(false)
    expect(readdirSync(outside)).toEqual(['secret.txt'])
  })
})
