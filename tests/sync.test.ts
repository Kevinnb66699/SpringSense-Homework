import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Course } from '@shared/types'
import { completeConflict, resolveConflict } from '../src/main/core/conflicts'
import { getCourseStatus } from '../src/main/core/courses'
import * as files from '../src/main/core/files'
import { submit } from '../src/main/core/submit'
import { asideName, mergeIncoming, retryRestoreAutostash, syncCourse } from '../src/main/core/sync'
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

const NOW = new Date('2026-10-16T08:00:00.000Z')

let root = ''
let fx: CourseFixture
let ctx: TestContext
let course: Course

beforeEach(async () => {
  root = makeTempDir('sync-')
  fx = await createCourseFixture(root)
  ctx = testContext(root, { now: () => NOW })
  course = await cloneFixtureCourse(ctx, fx)
})
afterEach(() => removeDir(root))

const read = (p: string): string => readFileSync(join(course.localPath, p), 'utf8')
const stashSubjects = async (): Promise<string[]> => (await git(course.localPath, ['stash', 'list', '--format=%s'])).split('\n').filter(Boolean)
const statusLines = async (): Promise<string[]> =>
  (await git(course.localPath, ['status', '--porcelain', '--untracked-files=all'])).split('\n').filter(Boolean).sort()
const parents = async (rev = 'HEAD'): Promise<number> => (await git(course.localPath, ['rev-list', '--parents', '-n', '1', rev])).trim().split(' ').length - 1

async function studentCommit(files: Record<string, string>, message: string): Promise<void> {
  writeLocal(course, files)
  await git(course.localPath, ['add', '-A'])
  await git(course.localPath, ['commit', '-m', message])
}

/** 模拟一份尚未恢复的自动暂存（legacy = 旧版本用 -u 暂存的，含未跟踪文件） */
async function pendingAutostash(legacy = false): Promise<void> {
  await git(course.localPath, ['stash', 'push', ...(legacy ? ['--include-untracked'] : []), '-m', 'springsense-autostash'])
  ctx.config.update((c) => {
    c.courseState[course.id] = { stashPending: true }
  })
}

describe('syncCourse', () => {
  it('merges newly published assignments', async () => {
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    await fx.teacherCommit({ 'assignment-04/README.md': '# 作业 4' }, 'Publish 04')
    const r = await syncCourse(ctx, course.id)
    expect(r).toEqual({ courseId: course.id, ok: true, newCommits: 2 })
    expect(read('assignment-04/README.md')).toBe('# 作业 4')
    expect(ctx.runtime.busy.size).toBe(0)

    const status = await getCourseStatus(ctx, course.id)
    expect(status).toMatchObject({ state: { kind: 'ok' }, lastSyncAt: NOW.toISOString(), behindUpstream: 0, stashPending: false })
    // 快进合并的老师的提交还没推送到作业库，但不是学生自己的（界面不说「老师还看不到」）
    expect(status).toMatchObject({ unpushedCommits: 2, myUnpushedCommits: 0 })
    const types = ctx.events.map((e) => e.type)
    expect(types).toContain('assignments-changed')
    const states = ctx.events.flatMap((e) => (e.type === 'course-status' ? [e.status.state.kind] : []))
    expect(states).toContain('busy')
    expect(states.at(-1)).toBe('ok')
  })

  it('creates a merge commit on top of the student commits', async () => {
    await studentCommit({ 'assignment-01/answer.md': 'my answer' }, 'answer 01')
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: true, newCommits: 1 })
    expect(await parents()).toBe(2)
    expect((await git(course.localPath, ['log', '-1', '--format=%s'])).trim()).toBe('合并课程库更新（upstream/main）')
    expect((await git(course.localPath, ['log', '-1', '--format=%ae'])).trim()).toBe('student@example.com')
    expect(read('assignment-01/answer.md')).toBe('my answer')
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ unpushedCommits: 3, myUnpushedCommits: 1 }) // 学生提交 + 老师提交 + 合并提交；学生自己的只有 1 个
  })

  it('keeps non-overlapping uncommitted changes without stash residue', async () => {
    writeLocal(course, { 'assignment-02/README.md': 'student notes', 'assignment-02/答案 1.md': 'draft' })
    await fx.teacherCommit({ 'assignment-01/README.md': '# 作业 1（更新）', 'assignment-03/README.md': '# 作业 3' }, 'Update')
    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: true, newCommits: 1 })
    expect(read('assignment-02/README.md')).toBe('student notes')
    expect(read('assignment-02/答案 1.md')).toBe('draft')
    expect(read('assignment-01/README.md')).toBe('# 作业 1（更新）')
    expect(await stashSubjects()).toEqual([])
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ dirtyFiles: 2, stashPending: false, state: { kind: 'ok' } })
  })

  it('cautious merge (timed refresh): only fetches when your uncommitted work touches the incoming files or the merge would conflict', async () => {
    // 没提交的修改和老师的改动是同一个文件：不合并、不暂存
    writeLocal(course, { 'assignment-01/README.md': '我还没提交的修改' })
    await fx.teacherCommit({ 'assignment-01/README.md': '# 作业 1（老师更新）' }, 'Update 01')
    expect(await syncCourse(ctx, course.id, { cautiousMerge: true })).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(read('assignment-01/README.md')).toBe('我还没提交的修改')
    expect(await stashSubjects()).toEqual([])
    expect((await getCourseStatus(ctx, course.id)).behindUpstream).toBe(1)
    // 碰不到的照常合并
    await git(course.localPath, ['checkout', '--', 'assignment-01/README.md'])
    writeLocal(course, { 'assignment-02/notes.md': '笔记' })
    expect(await syncCourse(ctx, course.id, { cautiousMerge: true })).toMatchObject({ ok: true, newCommits: 1 })
    expect(read('assignment-01/README.md')).toBe('# 作业 1（老师更新）')

    // 工作区是干净的，但合并会冲突（你提交过的和老师改的是同一行）：也先不合并；普通的同步照常进入冲突
    await studentCommit({ 'assignment-01/README.md': '我的答案' }, '答案')
    await fx.teacherCommit({ 'assignment-01/README.md': '# 作业 1（老师又改了）' }, 'Update 01 again')
    rmSync(join(course.localPath, 'assignment-02/notes.md'))
    expect(await syncCourse(ctx, course.id, { cautiousMerge: true })).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(read('assignment-01/README.md')).toBe('我的答案')
    expect((await syncCourse(ctx, course.id)).conflict?.kind).toBe('merge')
  })

  it('cautious merge leaves a pending autostash alone (no pop, no merge); a normal sync restores it as before', async () => {
    writeLocal(course, { 'assignment-01/README.md': '暂存起来的修改' })
    await pendingAutostash()
    await studentCommit({ 'assignment-01/README.md': '后来提交的修改' }, '提交')
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    expect(await syncCourse(ctx, course.id, { cautiousMerge: true })).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(read('assignment-01/README.md')).toBe('后来提交的修改')
    expect(existsSync(join(course.localPath, 'assignment-03'))).toBe(false)
    expect(await stashSubjects()).toEqual(['On main: springsense-autostash'])
    expect(ctx.config.get().courseState[course.id]?.stashPending).toBe(true)
    // 普通的同步照旧恢复（这里和提交的冲突，成为冲突）
    expect((await syncCourse(ctx, course.id)).conflict?.kind).toBe('stash')
  })

  it('cautious merge asks deferMerge right before merging (unsaved edits appeared during the run)', async () => {
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    expect(await syncCourse(ctx, course.id, { cautiousMerge: true, deferMerge: () => true })).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(existsSync(join(course.localPath, 'assignment-03'))).toBe(false)
    expect(await syncCourse(ctx, course.id, { cautiousMerge: true, deferMerge: () => false })).toMatchObject({ ok: true, newCommits: 1 })
  })

  it('does not touch the working tree when there is nothing new', async () => {
    writeLocal(course, { 'assignment-02/README.md': 'student notes' })
    const r = await syncCourse(ctx, course.id)
    expect(r).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(read('assignment-02/README.md')).toBe('student notes')
    expect(await stashSubjects()).toEqual([])
  })

  it('never pops the user’s own stash', async () => {
    writeLocal(course, { 'assignment-02/README.md': 'stashed by me' })
    await git(course.localPath, ['stash', 'push', '-m', 'my own stash'])
    writeLocal(course, { 'assignment-01/answer.md': 'uncommitted' })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: true, newCommits: 1 })
    expect(read('assignment-01/answer.md')).toBe('uncommitted')
    expect(read('assignment-02/README.md')).not.toBe('stashed by me')
    expect(await stashSubjects()).toEqual(['On main: my own stash'])
  })

  it('clones again when the local copy is missing', async () => {
    removeDir(course.localPath)
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: true, newCommits: 1 })
    expect(read('assignment-03/README.md')).toBe('# 作业 3')
    expect((await git(course.localPath, ['config', '--get', 'remote.upstream.url'])).trim()).toBe(fx.upstreamBare)
  })

  it('records fetch failures and clears them after a successful sync', async () => {
    await git(course.localPath, ['remote', 'set-url', 'origin', join(root, 'nowhere.git')])
    const r = await syncCourse(ctx, course.id)
    expect(r.ok).toBe(false)
    expect(r.error).toBeTruthy()
    expect(r.detail).toContain('git fetch')
    let status = await getCourseStatus(ctx, course.id)
    expect(status.state).toMatchObject({ kind: 'error', message: r.error })
    expect(status.lastSyncAt).toBeNull()

    await git(course.localPath, ['remote', 'set-url', 'origin', fx.originBare])
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    status = await getCourseStatus(ctx, course.id)
    expect(status.state).toEqual({ kind: 'ok' })
    expect(ctx.config.get().courseState[course.id].lastError).toBeUndefined()
  })

  it('only fetches and merges origin when there is no course repo', async () => {
    ctx.config.update((c) => {
      c.courses[0].upstreamUrl = null
    })
    await git(course.localPath, ['remote', 'remove', 'upstream'])
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    await fx.remoteStudentCommit({ 'assignment-01/answer.md': 'from another computer' }, 'answer')
    const r = await syncCourse(ctx, course.id)
    expect(r).toEqual({ courseId: course.id, ok: true, newCommits: 1, originCommits: 1 })
    expect(existsSync(join(course.localPath, 'assignment-03'))).toBe(false)
    expect(read('assignment-01/answer.md')).toBe('from another computer')
    expect((await git(course.localPath, ['rev-parse', 'origin/main'])).trim()).toBe((await git(fx.originBare, ['rev-parse', 'main'])).trim())
  })

  it('moves an untracked file aside when the course adds the same path, instead of stashing it', async () => {
    writeLocal(course, { 'assignment-03/answer.md': 'STUDENT WORK', 'assignment-01/README.md': 'my edit\n' })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3', 'assignment-03/answer.md': '# template' }, 'Publish 03')
    const r = await syncCourse(ctx, course.id)
    expect(r).toEqual({
      courseId: course.id,
      ok: true,
      newCommits: 1,
      notice: '课程库新增的 assignment-03/answer.md 与你未提交的文件同名，你的文件已改名为 assignment-03/answer（我的）.md'
    })
    expect(read('assignment-03/answer.md')).toBe('# template')
    expect(read('assignment-03/answer（我的）.md')).toBe('STUDENT WORK')
    expect(read('assignment-01/README.md')).toBe('my edit\n')
    expect(await stashSubjects()).toEqual([])
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ stashPending: false, state: { kind: 'ok' } })

    // 之后的更新照常合并
    await fx.teacherCommit({ 'assignment-04/README.md': '# 作业 4' }, 'Publish 04')
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, newCommits: 1 })
    expect(read('assignment-04/README.md')).toBe('# 作业 4')
  })

  it('does not rename an untracked file whose path the merge never writes (student deleted the template earlier)', async () => {
    await fx.teacherCommit({ 'assignment-02/assignment-02.md': '# template' }, 'Ship template')
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true })
    // 学生删掉模板并提交，之后自己重新写同名的答案（未提交）
    rmSync(join(course.localPath, 'assignment-02/assignment-02.md'))
    await git(course.localPath, ['add', '-A'])
    await git(course.localPath, ['commit', '-m', 'remove template'])
    writeLocal(course, { 'assignment-02/assignment-02.md': 'MY ANSWER' })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const r = await syncCourse(ctx, course.id)
    expect(r).toEqual({ courseId: course.id, ok: true, newCommits: 1 })
    expect(read('assignment-02/assignment-02.md')).toBe('MY ANSWER')
    expect(existsSync(join(course.localPath, 'assignment-02/assignment-02（我的）.md'))).toBe(false)
  })

  it('moves aside an untracked file that sits where an incoming folder goes', async () => {
    writeLocal(course, { 'assignment-03': 'my notes, no extension' })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: true, newCommits: 1 })
    expect(r.notice).toContain('assignment-03（我的）')
    expect(read('assignment-03/README.md')).toBe('# 作业 3')
    expect(read('assignment-03（我的）')).toBe('my notes, no extension')
  })

  // 自动暂存内部的 reset --hard 会把删除的已跟踪文件放回原处，并删掉占着这个位置的未跟踪文件夹/文件（它们不在暂存里）
  it('keeps an untracked folder made where a tracked file was deleted', async () => {
    await studentCommit({ 'assignment-01/data': 'placeholder\n', '.gitignore': '*.log\n' }, 'data file')
    rmSync(join(course.localPath, 'assignment-01/data'))
    writeLocal(course, { 'assignment-01/data/result.csv': 'MY RESULTS\n', 'assignment-01/data/run.log': 'ignored\n' })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const r = await syncCourse(ctx, course.id)
    // 暂存恢复后原位置又空出来，改回原名，用户看不出任何变化
    expect(r).toEqual({ courseId: course.id, ok: true, newCommits: 1 })
    expect(read('assignment-01/data/result.csv')).toBe('MY RESULTS\n')
    expect(read('assignment-01/data/run.log')).toBe('ignored\n')
    expect(read('assignment-03/README.md')).toBe('# 作业 3')
    expect(await statusLines()).toEqual([' D assignment-01/data', '?? assignment-01/data/result.csv'])
    expect(await stashSubjects()).toEqual([])
  })

  it('keeps an untracked file made where a tracked folder was deleted', async () => {
    await studentCommit({ 'assignment-01/starter/a.py': 'a\n', 'assignment-01/starter/b.py': 'b\n' }, 'starter')
    rmSync(join(course.localPath, 'assignment-01/starter'), { recursive: true })
    writeLocal(course, { 'assignment-01/starter': 'MY FILE\n' })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    expect(await syncCourse(ctx, course.id)).toEqual({ courseId: course.id, ok: true, newCommits: 1 })
    expect(read('assignment-01/starter')).toBe('MY FILE\n')
    expect(await statusLines()).toEqual([' D assignment-01/starter/a.py', ' D assignment-01/starter/b.py', '?? assignment-01/starter'])
    expect(await stashSubjects()).toEqual([])
  })

  it('reports the renamed folder when the restore cannot free its place', async () => {
    await studentCommit({ 'assignment-01/data': 'placeholder\n' }, 'data file')
    rmSync(join(course.localPath, 'assignment-01/data'))
    writeLocal(course, { 'assignment-01/data/result.csv': 'MY RESULTS\n' })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const run = ctx.git.run
    ctx.git.run = async (args, opts) =>
      args[0] === 'stash' && args[1] === 'pop' ? { stdout: '', stderr: 'error: simulated failure', exitCode: 1 } : run(args, opts)
    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: false })
    expect(r.notice).toBe('你在已删除的 assignment-01/data 原处新建的同名文件或文件夹已改名为 assignment-01/data（我的），以免合并时被覆盖')
    expect(read('assignment-01/data（我的）/result.csv')).toBe('MY RESULTS\n')
    expect(await stashSubjects()).toEqual(['On main: springsense-autostash'])
  })

  it('a case-only folder rename by the teacher makes no （我的） copies of tracked files', async () => {
    await fx.teacherCommit({ 'Lab1/Answer.md': 'template\n', 'Lab1/README.md': 'readme\n' }, 'Lab1')
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    await studentCommit({ 'Lab1/Answer.md': 'MY ANSWER\n' }, 'answer')
    const teacher = join(root, 'remote', 'teacher-work')
    await git(teacher, ['mv', 'Lab1', 'tmp-lab'])
    await git(teacher, ['mv', 'tmp-lab', 'lab1'])
    await git(teacher, ['commit', '-m', 'rename case'])
    await git(teacher, ['push', 'origin', 'HEAD:main'])
    expect(await syncCourse(ctx, course.id)).toEqual({ courseId: course.id, ok: true, newCommits: 1 })
    expect(await statusLines()).toEqual([])
    expect(readdirSync(course.localPath).flatMap((d) => (/^lab1$/i.test(d) ? readdirSync(join(course.localPath, d)) : [])).sort()).toEqual([
      'Answer.md',
      'README.md'
    ])
  })

  it('a save cannot land between the autostash and its restore', async () => {
    writeLocal(course, { 'assignment-01/README.md': 'my edit\n' })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const order: string[] = []
    let saving: Promise<void> | undefined
    const run = ctx.git.run
    ctx.git.run = async (args, opts) => {
      const r = await run(args, opts)
      if (args[0] === 'stash' && args[1] === 'push')
        saving = files.write(ctx, course.id, 'assignment-01/README.md', 'saved during sync\n').then(() => {
          order.push('save')
        })
      if (args[0] === 'stash' && args[1] === 'pop') order.push('pop')
      return r
    }
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, newCommits: 1 })
    await saving
    expect(order).toEqual(['pop', 'save'])
    expect(read('assignment-01/README.md')).toBe('saved during sync\n')
    expect(await stashSubjects()).toEqual([])
  })

  it('asideName finds a free name next to the file', () => {
    expect(asideName('a/answer.md', () => false)).toBe('a/answer（我的）.md')
    expect(asideName('a/answer.md', (p) => p === 'a/answer（我的）.md')).toBe('a/answer（我的 2）.md')
    expect(asideName('.DS_Store', () => false)).toBe('.DS_Store（我的）')
  })

  it('does not delete files created while the merge is running (no git clean)', async () => {
    writeLocal(course, { 'assignment-01/README.md': 'my edit\n', 'assignment-01/draft.md': 'draft' })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const run = ctx.git.run
    ctx.git.run = async (args, opts) => {
      const r = await run(args, opts)
      if (args[0] === 'stash' && args[1] === 'push') writeLocal(course, { 'assignment-01/assets/shot.png': 'PNG' })
      return r
    }
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, newCommits: 1 })
    expect(read('assignment-01/assets/shot.png')).toBe('PNG')
    expect(read('assignment-01/draft.md')).toBe('draft')
    expect(read('assignment-01/README.md')).toBe('my edit\n')
  })

  it('does not hold the course lock while fetching', async () => {
    const run = ctx.git.run
    let lockFreeDuringFetch: boolean | undefined
    ctx.git.run = async (args, opts) => {
      if (args[0] === 'fetch' && lockFreeDuringFetch === undefined)
        lockFreeDuringFetch = await Promise.race([
          ctx.withCourseLock(course.id, async () => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000))
        ])
      return run(args, opts)
    }
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    expect(lockFreeDuringFetch).toBe(true)
  })

  it('a blocked restore names the files, still merges when tracked files are clean, and can be retried', async () => {
    // 旧版本（-u）暂存了未跟踪的 answer.md；之后老师的同名文件已合并进来
    writeLocal(course, { 'assignment-03/answer.md': 'STUDENT WORK' })
    await pendingAutostash(true)
    await fx.teacherCommit({ 'assignment-03/answer.md': '# template' }, 'Publish 03')
    await git(course.localPath, ['fetch', 'upstream'])
    await git(course.localPath, ['merge', '--no-edit', 'upstream/main'])
    await fx.teacherCommit({ 'assignment-04/README.md': '# 作业 4' }, 'Publish 04')

    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: false, newCommits: 1 })
    expect(r.error).toContain('assignment-03/answer.md')
    expect(read('assignment-04/README.md')).toBe('# 作业 4') // 已跟踪文件是干净的：照常合并
    expect(read('assignment-03/answer.md')).toBe('# template') // 什么都没恢复
    expect(await stashSubjects()).toEqual(['On main: springsense-autostash'])
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ stashPending: true, state: { kind: 'error', message: r.error } })

    // 手动重试：仍然列出挡路的文件；把老师的文件改名后重试成功
    expect((await retryRestoreAutostash(ctx, course.id)).error).toContain('assignment-03/answer.md')
    await git(course.localPath, ['mv', 'assignment-03/answer.md', 'assignment-03/template.md'])
    expect(await retryRestoreAutostash(ctx, course.id)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(read('assignment-03/answer.md')).toBe('STUDENT WORK')
    expect(await stashSubjects()).toEqual([])
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ stashPending: false, state: { kind: 'ok' } })
  })

  it('files edited again during a merge conflict block the restore by name, without merging over them', async () => {
    await studentCommit({ 'assignment-02/README.md': 'student version\n' }, 'my edit')
    writeLocal(course, { 'README.md': 'local tweak\n' })
    await fx.teacherCommit({ 'assignment-02/README.md': 'teacher version\n' }, 'Teacher edit')
    expect((await syncCourse(ctx, course.id)).conflict?.kind).toBe('merge')
    writeLocal(course, { 'README.md': 'edited during the conflict\n' })
    await resolveConflict(ctx, course, 'assignment-02/README.md', 'mine')
    const done = await completeConflict(ctx, course)
    expect(done).toMatchObject({ ok: false })
    expect(done.error).toContain('README.md')
    expect(read('README.md')).toBe('edited during the conflict\n')

    // 老师又发布了新作业：照常 fetch，但已跟踪文件有改动，不再建第二份暂存、不合并
    const teacher = await fx.teacherCommit({ 'assignment-04/README.md': '# 作业 4' }, 'Publish 04')
    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: false, newCommits: 0 })
    expect(r.error).toContain('README.md')
    expect((await git(course.localPath, ['rev-parse', 'upstream/main'])).trim()).toBe(teacher)
    expect(existsSync(join(course.localPath, 'assignment-04'))).toBe(false)
    expect(await stashSubjects()).toEqual(['On main: springsense-autostash'])

    // 丢弃新的改动后恢复成功，之后的同步照常合并
    await git(course.localPath, ['checkout', '--', 'README.md'])
    expect(await retryRestoreAutostash(ctx, course.id)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(read('README.md')).toBe('local tweak\n')
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, newCommits: 1 })
    expect(read('assignment-04/README.md')).toBe('# 作业 4')
    expect(read('README.md')).toBe('local tweak\n')
    expect(await stashSubjects()).toEqual([])
  })

  it('a failed restore leaves no half-applied changes, so a retry can succeed', async () => {
    writeLocal(course, { 'assignment-01/README.md': 'my edit\n', 'assignment-01/new.md': 'new file' })
    await git(course.localPath, ['add', 'assignment-01/new.md'])
    await pendingAutostash()
    const run = ctx.git.run
    ctx.git.run = async (args, opts) => {
      if (args[0] === 'stash' && args[1] === 'pop') {
        // 修改已写入工作区，却报告失败
        await run(['stash', 'apply', args[2]], opts)
        return { stdout: '', stderr: 'error: simulated failure', exitCode: 1 }
      }
      return run(args, opts)
    }
    const r = await retryRestoreAutostash(ctx, course.id)
    expect(r).toMatchObject({ ok: false })
    expect(r.error).toContain('仍安全保存在暂存区')
    expect(read('assignment-01/README.md')).toBe(DEFAULT_COURSE_FILES['assignment-01/README.md'])
    expect(existsSync(join(course.localPath, 'assignment-01/new.md'))).toBe(false)
    expect(await stashSubjects()).toEqual(['On main: springsense-autostash'])

    ctx.git.run = run
    expect(await retryRestoreAutostash(ctx, course.id)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(read('assignment-01/README.md')).toBe('my edit\n')
    expect(read('assignment-01/new.md')).toBe('new file')
    expect(await stashSubjects()).toEqual([])
  })
})

describe('mergeIncoming from origin', () => {
  it('merges commits pushed from another computer', async () => {
    await fx.remoteStudentCommit({ 'assignment-01/answer.md': 'from laptop' }, 'answer from laptop')
    await studentCommit({ 'assignment-02/answer.md': 'from desktop' }, 'answer from desktop')
    writeLocal(course, { 'assignment-02/notes.md': 'uncommitted' })
    await git(course.localPath, ['fetch', 'origin'])
    const r = await ctx.withCourseLock(course.id, () => mergeIncoming(ctx, course, 'origin'))
    expect(r).toEqual({ courseId: course.id, ok: true, newCommits: 1 })
    expect((await git(course.localPath, ['log', '-1', '--format=%s'])).trim()).toBe('合并远端作业库的提交（origin/main）')
    expect(read('assignment-01/answer.md')).toBe('from laptop')
    expect(read('assignment-02/notes.md')).toBe('uncommitted')
    expect(await stashSubjects()).toEqual([])
  })

  it('is a no-op when origin has nothing new', async () => {
    await studentCommit({ 'assignment-02/answer.md': 'x' }, 'answer')
    const r = await ctx.withCourseLock(course.id, () => mergeIncoming(ctx, course, 'origin'))
    expect(r).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
  })

  it('never creates a second autostash while one is pending', async () => {
    writeLocal(course, { 'assignment-01/README.md': 'first\n' })
    await pendingAutostash()
    writeLocal(course, { 'assignment-02/README.md': 'second\n' })
    await fx.remoteStudentCommit({ 'assignment-01/answer.md': 'from laptop' }, 'answer from laptop')
    await git(course.localPath, ['fetch', 'origin'])
    const before = (await git(course.localPath, ['rev-parse', 'HEAD'])).trim()
    const r = await ctx.withCourseLock(course.id, () => mergeIncoming(ctx, course, 'origin'))
    expect(r).toMatchObject({ ok: false, newCommits: 0 })
    expect(r.error).toContain('请先恢复')
    expect(await stashSubjects()).toEqual(['On main: springsense-autostash'])
    expect(read('assignment-02/README.md')).toBe('second\n')
    expect((await git(course.localPath, ['rev-parse', 'HEAD'])).trim()).toBe(before)
  })

  it('reports conflicts with source origin', async () => {
    await fx.remoteStudentCommit({ 'assignment-01/answer.md': 'from laptop' }, 'answer from laptop')
    await studentCommit({ 'assignment-01/answer.md': 'from desktop' }, 'answer from desktop')
    await git(course.localPath, ['fetch', 'origin'])
    const r = await ctx.withCourseLock(course.id, () => mergeIncoming(ctx, course, 'origin'))
    expect(r.ok).toBe(false)
    expect(r.newCommits).toBe(1)
    expect(r.conflict).toMatchObject({
      kind: 'merge',
      source: 'origin',
      files: [{ path: 'assignment-01/answer.md', mineExists: true, incomingExists: true, baseExists: false, resolved: false }]
    })
  })
})

describe('「添加到 .gitignore」改了根目录的 .gitignore 之后同步', () => {
  it('老师没动 .gitignore：照常合并，加的规则留着；新建的 .gitignore 和老师新加的同名：改名挪开并说明', async () => {
    writeLocal(course, { 'assignment-01/data.csv': 'x' })
    await files.addToGitignore(ctx, course.id, 'assignment-01/data.csv')
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, newCommits: 1 })
    expect(read('.gitignore')).toBe('/assignment-01/data.csv\n')

    await fx.teacherCommit({ '.gitignore': '*.log\n' }, 'Add gitignore')
    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: true, newCommits: 1 })
    expect(r.notice).toContain('课程库新增的 .gitignore 与你未提交的文件同名，你的文件已改名为 .gitignore（我的）')
    expect(read('.gitignore')).toBe('*.log\n')
  })

  it('老师也在 .gitignore 末尾加了规则：两边加的都留下，不冲突（本地给 .gitignore 设了 merge=union，不提交）', async () => {
    await fx.teacherCommit({ '.gitignore': '*.log\n' }, 'Add gitignore')
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    writeLocal(course, { 'assignment-01/data.csv': 'x' })
    await files.addToGitignore(ctx, course.id, 'assignment-01/data.csv')
    expect(read('.git/info/attributes')).toBe('/.gitignore merge=union\n')
    await fx.teacherCommit({ '.gitignore': '*.log\n*.tmp\n' }, 'Ignore tmp')
    // 还没提交的规则：暂存 → 合并 → 恢复暂存
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, newCommits: 1 })
    expect(read('.gitignore')).toBe('*.log\n*.tmp\n/assignment-01/data.csv\n')
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, stashPending: false })

    // 规则跟着作业提交了（.DS_Store 一行也补上），老师之后又加了一条：合并照样不冲突
    writeLocal(course, { 'assignment-01/答案.md': 'a', 'assignment-01/.DS_Store': 'x' })
    await submit(ctx, course.id, { paths: ['assignment-01/答案.md', '.gitignore'], message: '交作业' })
    await fx.teacherCommit({ '.gitignore': '*.log\n*.tmp\n*.bak\n' }, 'Ignore bak')
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, newCommits: 1 })
    expect(read('.gitignore')).toBe('*.log\n*.tmp\n/assignment-01/data.csv\n.DS_Store\n*.bak\n')
    expect(read('.git/info/attributes')).toBe('/.gitignore merge=union\n')
    expect(await statusLines()).toEqual([])
  })

  it('你提交时新建了 .gitignore，老师之后也新建了一个：两边的规则合在一起，不冲突', async () => {
    writeLocal(course, { 'assignment-01/答案.md': 'a', 'assignment-01/.DS_Store': 'x' })
    await submit(ctx, course.id, { paths: ['assignment-01/答案.md'], message: '交作业' })
    await fx.teacherCommit({ '.gitignore': '*.log\n' }, 'Add gitignore')
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, newCommits: 1 })
    expect(read('.gitignore').split('\n').sort()).toEqual(['', '*.log', '.DS_Store'])
    expect(await statusLines()).toEqual([])
  })
})
