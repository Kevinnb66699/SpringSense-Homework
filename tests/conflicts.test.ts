import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Course, FileContent } from '@shared/types'
import { scanCourse } from '../src/main/core/assignments'
import { abortConflict, completeConflict, conflictVersions, getConflictState, markConflictResolved, resolveConflict } from '../src/main/core/conflicts'
import { getCourseStatus } from '../src/main/core/courses'
import { UserError } from '../src/main/core/errors'
import { localChanges, push, submit } from '../src/main/core/submit'
import { mergeIncoming, syncCourse } from '../src/main/core/sync'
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

const FILE = 'assignment-02/README.md'

let root = ''
let fx: CourseFixture
let ctx: TestContext
let course: Course

beforeEach(async () => {
  root = makeTempDir('conflicts-')
  fx = await createCourseFixture(root)
  ctx = testContext(root)
  course = await cloneFixtureCourse(ctx, fx)
})
afterEach(() => removeDir(root))

const cwd = (): string => course.localPath
const read = (p: string): string => readFileSync(join(cwd(), p), 'utf8')
const text = (c: FileContent | null): string | null => (c?.kind === 'text' ? c.content : null)
const stashSubjects = async (): Promise<string[]> => (await git(cwd(), ['stash', 'list', '--format=%s'])).split('\n').filter(Boolean)
const statusLines = async (): Promise<string[]> => (await git(cwd(), ['status', '--porcelain', '--untracked-files=all'])).split('\n').filter(Boolean).sort()
const headHas = async (p: string): Promise<boolean> => (await git(cwd(), ['ls-tree', '--name-only', 'HEAD', '--', p])).trim() === p

async function studentCommit(files: Record<string, string>, message: string): Promise<void> {
  writeLocal(course, files)
  await git(cwd(), ['add', '-A'])
  await git(cwd(), ['commit', '-m', message])
}

/** 学生已提交的改动与老师的改动冲突 → sync 进入 merge 冲突 */
async function committedConflict(): Promise<void> {
  await studentCommit({ [FILE]: 'student version\n' }, 'my edit')
  await fx.teacherCommit({ [FILE]: 'teacher version\n', 'assignment-03/README.md': '# 作业 3' }, 'Teacher edit')
  const r = await syncCourse(ctx, course.id)
  expect(r.ok).toBe(false)
  expect(r.conflict?.kind).toBe('merge')
}

describe('merge conflicts (committed changes)', () => {
  it('reports the conflict, then resolve(mine) + complete restores the autostash', async () => {
    await studentCommit({ [FILE]: 'student version\n' }, 'my edit')
    writeLocal(course, { 'assignment-01/notes.md': 'uncommitted notes', 'README.md': 'local tweak' })
    await fx.teacherCommit({ [FILE]: 'teacher version\n', 'assignment-03/README.md': '# 作业 3' }, 'Teacher edit')

    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: false, newCommits: 1 })
    expect(r.conflict).toEqual({
      courseId: course.id,
      kind: 'merge',
      source: 'upstream',
      files: [{ path: FILE, binary: false, mineExists: true, incomingExists: true, baseExists: true, resolved: false }]
    })
    // 只暂存已跟踪文件的修改；未跟踪文件留在工作区
    expect(read('README.md')).toBe('# 2026-TEST\n')
    expect(read('assignment-01/notes.md')).toBe('uncommitted notes')
    const status = await getCourseStatus(ctx, course.id)
    expect(status).toMatchObject({ state: { kind: 'conflict' }, stashPending: true })
    expect(ctx.config.get().courseState[course.id].lastError).toBeUndefined()

    const v = await conflictVersions(ctx, course, FILE)
    expect(text(v.mine)).toBe('student version\n')
    expect(text(v.incoming)).toBe('teacher version\n')
    expect(text(v.working)).toContain('<<<<<<< ')

    const state = await resolveConflict(ctx, course, FILE, 'mine')
    expect(state.files).toEqual([{ path: FILE, binary: false, mineExists: true, incomingExists: true, baseExists: true, resolved: true }])
    expect(read(FILE)).toBe('student version\n')
    const after = await conflictVersions(ctx, course, FILE)
    expect(after).toMatchObject({ mine: null, incoming: null, working: { kind: 'text', content: 'student version\n' } })

    expect(await completeConflict(ctx, course)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect((await git(cwd(), ['rev-list', '--parents', '-n', '1', 'HEAD'])).trim().split(' ')).toHaveLength(3)
    expect((await git(cwd(), ['log', '-1', '--format=%s'])).trim()).toContain('upstream/main')
    expect(read(FILE)).toBe('student version\n')
    expect(read('assignment-01/notes.md')).toBe('uncommitted notes')
    expect(read('README.md')).toBe('local tweak')
    expect(await stashSubjects()).toEqual([])
    expect(await getConflictState(ctx, course)).toBeNull()
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, stashPending: false, behindUpstream: 0, dirtyFiles: 2 })
    expect(ctx.config.get().courseState[course.id].conflict).toBeUndefined()
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, newCommits: 0 })
  })

  it('resolve(incoming) can be changed back to mine', async () => {
    await committedConflict()
    await resolveConflict(ctx, course, FILE, 'incoming')
    expect(read(FILE)).toBe('teacher version\n')
    const state = await resolveConflict(ctx, course, FILE, 'mine')
    expect(state.files[0].resolved).toBe(true)
    expect(read(FILE)).toBe('student version\n')
    await resolveConflict(ctx, course, FILE, 'incoming')
    expect((await completeConflict(ctx, course)).ok).toBe(true)
    expect(await statusLines()).toEqual([])
    expect((await git(cwd(), ['show', `HEAD:${FILE}`])).toString()).toBe('teacher version\n')
  })

  it('manual edit must remove conflict markers before markResolved', async () => {
    await committedConflict()
    await expect(markConflictResolved(ctx, course, FILE)).rejects.toThrow('文件里还有冲突标记')
    writeFileSync(join(cwd(), FILE), 'merged by hand\n')
    const state = await markConflictResolved(ctx, course, FILE)
    expect(state.files[0].resolved).toBe(true)
    await completeConflict(ctx, course)
    expect((await git(cwd(), ['show', `HEAD:${FILE}`])).toString()).toBe('merged by hand\n')
    expect(await statusLines()).toEqual([])
  })

  it('complete refuses while files are unresolved; unknown paths are rejected', async () => {
    await committedConflict()
    await expect(completeConflict(ctx, course)).rejects.toThrow('还有 1 个文件没有处理')
    await expect(conflictVersions(ctx, course, 'assignment-01/README.md')).rejects.toThrow(UserError)
    await expect(resolveConflict(ctx, course, '../../etc/passwd', 'mine')).rejects.toThrow(UserError)
    // 有冲突时 sync 不再 fetch
    await fx.teacherCommit({ 'assignment-04/README.md': '# 作业 4' }, 'Publish 04')
    const before = (await git(cwd(), ['rev-parse', 'upstream/main'])).trim()
    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: false, newCommits: 0, error: '有尚未解决的冲突', conflict: { kind: 'merge' } })
    expect((await git(cwd(), ['rev-parse', 'upstream/main'])).trim()).toBe(before)
  })

  it('abort returns to the pre-merge state and restores uncommitted changes', async () => {
    await studentCommit({ [FILE]: 'student version\n' }, 'my edit')
    const mine = (await git(cwd(), ['rev-parse', 'HEAD'])).trim()
    writeLocal(course, { 'README.md': 'local tweak', 'assignment-01/draft.md': 'draft' })
    await fx.teacherCommit({ [FILE]: 'teacher version\n' }, 'Teacher edit')
    expect((await syncCourse(ctx, course.id)).conflict?.kind).toBe('merge')

    expect(await abortConflict(ctx, course)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect((await git(cwd(), ['rev-parse', 'HEAD'])).trim()).toBe(mine)
    expect(read(FILE)).toBe('student version\n')
    expect(read('README.md')).toBe('local tweak')
    expect(read('assignment-01/draft.md')).toBe('draft')
    expect(await stashSubjects()).toEqual([])
    expect(await getConflictState(ctx, course)).toBeNull()
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, stashPending: false, behindUpstream: 1 })
  })

  /** 合并冲突，且合并前改名挪开了两个文件：与老师新文件同名的未跟踪答案、删除已跟踪文件后在原处建的文件夹 */
  async function conflictWithMovedFiles(): Promise<void> {
    await studentCommit({ [FILE]: 'student version\n', 'assignment-01/data': 'placeholder\n' }, 'my edit')
    rmSync(join(cwd(), 'assignment-01/data'))
    writeLocal(course, { 'assignment-01/data/result.csv': 'MY RESULTS\n', 'assignment-02/answer.md': 'MY ANSWER\n' })
    await fx.teacherCommit({ [FILE]: 'teacher version\n', 'assignment-02/answer.md': '# template\n' }, 'Teacher edit')
    const r = await syncCourse(ctx, course.id)
    expect(r.conflict?.kind).toBe('merge')
    expect(r.notice).toBe(
      '课程库新增的 assignment-02/answer.md 与你未提交的文件同名，你的文件已改名为 assignment-02/answer（我的）.md；' +
        '你在已删除的 assignment-01/data 原处新建的同名文件或文件夹已改名为 assignment-01/data（我的），以免合并时被覆盖'
    )
    expect(read('assignment-01/data（我的）/result.csv')).toBe('MY RESULTS\n')
    expect(read('assignment-02/answer（我的）.md')).toBe('MY ANSWER\n')
  }

  it('abort renames the files moved aside for the merge back', async () => {
    await conflictWithMovedFiles()
    expect(await abortConflict(ctx, course)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(read('assignment-02/answer.md')).toBe('MY ANSWER\n')
    expect(read('assignment-01/data/result.csv')).toBe('MY RESULTS\n')
    expect(await statusLines()).toEqual([' D assignment-01/data', '?? assignment-01/data/result.csv', '?? assignment-02/answer.md'])
    expect(await stashSubjects()).toEqual([])
    expect(ctx.config.get().courseState[course.id].movedAside).toBeUndefined()
  })

  it('abort reports files it cannot rename back', async () => {
    await conflictWithMovedFiles()
    // 冲突期间又改了被暂存删除的文件：恢复暂存被挡住，它的位置仍被占用
    writeLocal(course, { 'assignment-01/data': 'edited during the conflict\n' })
    const r = await abortConflict(ctx, course)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('assignment-01/data')
    expect(r.notice).toBe('这些文件的原位置已被占用，没能改回原名：assignment-01/data（我的）（原名 assignment-01/data）')
    expect(read('assignment-01/data（我的）/result.csv')).toBe('MY RESULTS\n')
    expect(read('assignment-02/answer.md')).toBe('MY ANSWER\n')
  })

  it('complete renames back what the merge left free; colliding files keep their new name', async () => {
    await conflictWithMovedFiles()
    await resolveConflict(ctx, course, FILE, 'mine')
    expect(await completeConflict(ctx, course)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(read('assignment-01/data/result.csv')).toBe('MY RESULTS\n')
    expect(read('assignment-02/answer.md')).toBe('# template\n')
    expect(read('assignment-02/answer（我的）.md')).toBe('MY ANSWER\n')
    expect(await stashSubjects()).toEqual([])
    expect(ctx.config.get().courseState[course.id].movedAside).toBeUndefined()
  })

  it('teacher deleted a file the student modified', async () => {
    await studentCommit({ 'assignment-01/README.md': 'my notes in the readme\n' }, 'edit readme')
    await fx.teacherCommit({ 'assignment-01/README.md': null }, 'Remove assignment 01 readme')
    const r = await syncCourse(ctx, course.id)
    expect(r.conflict?.files).toEqual([{ path: 'assignment-01/README.md', binary: false, mineExists: true, incomingExists: false, baseExists: true, resolved: false }])
    const v = await conflictVersions(ctx, course, 'assignment-01/README.md')
    expect(text(v.mine)).toBe('my notes in the readme\n')
    expect(v.incoming).toBeNull()

    await resolveConflict(ctx, course, 'assignment-01/README.md', 'incoming')
    expect(existsSync(join(cwd(), 'assignment-01/README.md'))).toBe(false)
    // 改变主意：保留我的
    await resolveConflict(ctx, course, 'assignment-01/README.md', 'mine')
    expect(read('assignment-01/README.md')).toBe('my notes in the readme\n')
    await completeConflict(ctx, course)
    expect(await headHas('assignment-01/README.md')).toBe(true)
    expect(await statusLines()).toEqual([])
  })

  it('accepting a deletion removes the file from the merge', async () => {
    await studentCommit({ 'assignment-01/README.md': 'my notes in the readme\n' }, 'edit readme')
    await fx.teacherCommit({ 'assignment-01/README.md': null }, 'Remove assignment 01 readme')
    await syncCourse(ctx, course.id)
    await resolveConflict(ctx, course, 'assignment-01/README.md', 'incoming')
    await completeConflict(ctx, course)
    expect(await headHas('assignment-01/README.md')).toBe(false)
    expect(await statusLines()).toEqual([])
  })

  it('a file moved along with the teacher’s folder rename is not "deleted by the course"', async () => {
    await studentCommit({ 'assignment-01/answer.md': 'my answer\n' }, 'answer')
    await fx.teacherCommit({ 'assignment-01/README.md': null, 'hw01/README.md': DEFAULT_COURSE_FILES['assignment-01/README.md'] }, 'Rename folder')
    const r = await syncCourse(ctx, course.id)
    expect(r.conflict?.files).toEqual([{ path: 'hw01/answer.md', binary: false, mineExists: true, incomingExists: false, baseExists: false, resolved: false }])
    // 传入的一方并没有删除它：选"采用传入的"也保留
    const state = await resolveConflict(ctx, course, 'hw01/answer.md', 'incoming')
    expect(state.files[0].resolved).toBe(true)
    expect(read('hw01/answer.md')).toBe('my answer\n')
    expect((await completeConflict(ctx, course)).ok).toBe(true)
    expect(await headHas('hw01/answer.md')).toBe(true)
    expect(await statusLines()).toEqual([])
  })

  it('detects binary conflicts and returns their data', async () => {
    await fx.teacherCommit({ 'assignment-01/figure.bin': 'PNG\0base' }, 'Add figure')
    await syncCourse(ctx, course.id)
    await studentCommit({ 'assignment-01/figure.bin': 'PNG\0student' }, 'my figure')
    await fx.teacherCommit({ 'assignment-01/figure.bin': 'PNG\0teacher' }, 'New figure')
    const r = await syncCourse(ctx, course.id)
    expect(r.conflict?.files).toEqual([{ path: 'assignment-01/figure.bin', binary: true, mineExists: true, incomingExists: true, baseExists: true, resolved: false }])
    const v = await conflictVersions(ctx, course, 'assignment-01/figure.bin')
    expect(v.mine?.kind).toBe('binary')
    expect(Buffer.from((v.mine as { data: Uint8Array }).data).toString()).toBe('PNG\0student')
    expect(Buffer.from((v.incoming as { data: Uint8Array }).data).toString()).toBe('PNG\0teacher')
    await resolveConflict(ctx, course, 'assignment-01/figure.bin', 'incoming')
    expect((await completeConflict(ctx, course)).ok).toBe(true)
    expect(read('assignment-01/figure.bin')).toBe('PNG\0teacher')
  })
})

describe('stash conflicts (uncommitted changes)', () => {
  it('keeps my version as an uncommitted change and drops only our stash', async () => {
    writeLocal(course, { 'README.md': 'stashed by me' })
    await git(cwd(), ['stash', 'push', '-m', 'my own stash'])
    writeLocal(course, { [FILE]: 'student draft\n', 'assignment-02/answer.md': 'answer' })
    await fx.teacherCommit({ [FILE]: 'teacher version\n' }, 'Teacher edit')

    const r = await syncCourse(ctx, course.id)
    expect(r.ok).toBe(false)
    expect(r.conflict).toEqual({
      courseId: course.id,
      kind: 'stash',
      source: 'upstream',
      files: [{ path: FILE, binary: false, mineExists: true, incomingExists: true, baseExists: true, resolved: false }]
    })
    // 课程更新已合并（快进）
    expect((await git(cwd(), ['rev-parse', 'HEAD'])).trim()).toBe((await git(cwd(), ['rev-parse', 'upstream/main'])).trim())
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'conflict' }, stashPending: true })
    const v = await conflictVersions(ctx, course, FILE)
    expect(text(v.mine)).toBe('student draft\n')
    expect(text(v.incoming)).toBe('teacher version\n')
    await expect(abortConflict(ctx, course)).rejects.toThrow('这类冲突不能放弃')

    await resolveConflict(ctx, course, FILE, 'mine')
    // 已解决的文件仍留在列表里（来自保存的冲突记录）
    expect((await getConflictState(ctx, course))?.files).toEqual([{ path: FILE, binary: false, mineExists: true, incomingExists: true, baseExists: true, resolved: true }])
    expect(await completeConflict(ctx, course)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })

    expect(read(FILE)).toBe('student draft\n')
    expect(read('assignment-02/answer.md')).toBe('answer')
    expect(await statusLines()).toEqual([` M ${FILE}`, '?? assignment-02/answer.md'])
    expect(await stashSubjects()).toEqual(['On main: my own stash'])
    expect(await getConflictState(ctx, course)).toBeNull()
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, stashPending: false, dirtyFiles: 2 })
  })

  it('choosing the course version discards my change to that file', async () => {
    writeLocal(course, { [FILE]: 'student draft\n' })
    await fx.teacherCommit({ [FILE]: 'teacher version\n' }, 'Teacher edit')
    expect((await syncCourse(ctx, course.id)).conflict?.kind).toBe('stash')
    await resolveConflict(ctx, course, FILE, 'incoming')
    await completeConflict(ctx, course)
    expect(read(FILE)).toBe('teacher version\n')
    expect(await statusLines()).toEqual([])
    expect(await stashSubjects()).toEqual([])
  })

  it('uncommitted edit vs teacher deletion', async () => {
    writeLocal(course, { 'assignment-01/README.md': 'my uncommitted notes\n' })
    await fx.teacherCommit({ 'assignment-01/README.md': null }, 'Remove assignment 01 readme')
    const r = await syncCourse(ctx, course.id)
    expect(r.conflict).toMatchObject({ kind: 'stash', files: [{ path: 'assignment-01/README.md', mineExists: true, incomingExists: false, resolved: false }] })
    await resolveConflict(ctx, course, 'assignment-01/README.md', 'mine')
    await completeConflict(ctx, course)
    // 课程里已删除，我的版本作为未跟踪文件保留
    expect(read('assignment-01/README.md')).toBe('my uncommitted notes\n')
    expect(await statusLines()).toEqual(['?? assignment-01/README.md'])
    expect(await stashSubjects()).toEqual([])
  })

  it('an untracked answer survives when the course adds a file with the same name', async () => {
    writeLocal(course, { [FILE]: 'student draft\n', 'assignment-02/assignment-02.md': 'MY FULL ANSWER' })
    await fx.teacherCommit({ [FILE]: 'teacher fix\n', 'assignment-02/assignment-02.md': '# template' }, 'Teacher')
    const r = await syncCourse(ctx, course.id)
    expect(r.conflict).toMatchObject({ kind: 'stash', files: [{ path: FILE }] })
    expect(r.notice).toContain('assignment-02/assignment-02（我的）.md')
    await resolveConflict(ctx, course, FILE, 'mine')
    expect(await completeConflict(ctx, course)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(read('assignment-02/assignment-02（我的）.md')).toBe('MY FULL ANSWER')
    expect(read('assignment-02/assignment-02.md')).toBe('# template')
    expect(read(FILE)).toBe('student draft\n')
    expect(await stashSubjects()).toEqual([])
  })

  it('completing never drops untracked files an old (-u) autostash failed to restore', async () => {
    // 旧版本的情形：-u 暂存后合并，pop 既有冲突、又因同名文件没能恢复未跟踪文件
    writeLocal(course, { [FILE]: 'student draft\n', 'assignment-02/assignment-02.md': 'MY FULL ANSWER' })
    await git(cwd(), ['stash', 'push', '--include-untracked', '-m', 'springsense-autostash'])
    await fx.teacherCommit({ [FILE]: 'teacher fix\n', 'assignment-02/assignment-02.md': '# template' }, 'Teacher')
    await git(cwd(), ['fetch', 'upstream'])
    await git(cwd(), ['merge', '--no-edit', 'upstream/main'])
    await expect(git(cwd(), ['stash', 'pop'])).rejects.toThrow('could not restore untracked files')
    ctx.config.update((c) => {
      c.courseState[course.id] = { stashPending: true, conflict: { kind: 'stash', source: 'upstream', files: [FILE] } }
    })

    await resolveConflict(ctx, course, FILE, 'mine')
    const r = await completeConflict(ctx, course)
    expect(r).toMatchObject({ ok: true })
    expect(r.notice).toContain('assignment-02/assignment-02（我的）.md')
    expect(read('assignment-02/assignment-02（我的）.md')).toBe('MY FULL ANSWER')
    expect(read('assignment-02/assignment-02.md')).toBe('# template')
    expect(await stashSubjects()).toEqual([])
  })

  it('a merge conflict followed by a stash conflict', async () => {
    await studentCommit({ [FILE]: 'student version\n' }, 'my edit')
    writeLocal(course, { 'assignment-01/README.md': 'uncommitted edit\n' })
    await fx.teacherCommit({ [FILE]: 'teacher version\n', 'assignment-01/README.md': 'teacher readme\n' }, 'Teacher edits')
    expect((await syncCourse(ctx, course.id)).conflict?.kind).toBe('merge')
    await resolveConflict(ctx, course, FILE, 'mine')
    const r = await completeConflict(ctx, course)
    expect(r.ok).toBe(false)
    expect(r.conflict).toMatchObject({ kind: 'stash', source: 'upstream', files: [{ path: 'assignment-01/README.md', resolved: false }] })
    await resolveConflict(ctx, course, 'assignment-01/README.md', 'mine')
    expect((await completeConflict(ctx, course)).ok).toBe(true)
    expect(read('assignment-01/README.md')).toBe('uncommitted edit\n')
    expect(await statusLines()).toEqual([' M assignment-01/README.md'])
    expect(await stashSubjects()).toEqual([])
  })
})

describe('conflicts with my own remote homework repo (origin)', () => {
  const ANSWER = 'assignment-01/answer.md'

  /** 别的电脑推送的提交与本地提交冲突（submit 推送被拒后 mergeIncoming('origin') 的情形） */
  async function originConflict(): Promise<void> {
    await fx.remoteStudentCommit({ [ANSWER]: 'from laptop\n' }, 'answer from laptop')
    await studentCommit({ [ANSWER]: 'from desktop\n' }, 'answer from desktop')
    await git(cwd(), ['fetch', 'origin'])
    const r = await ctx.withCourseLock(course.id, () => mergeIncoming(ctx, course, 'origin'))
    expect(r.conflict).toMatchObject({ kind: 'merge', source: 'origin' })
  }

  it('complete commits the merge and pushes it to origin', async () => {
    await originConflict()
    await resolveConflict(ctx, course, ANSWER, 'mine')
    expect(await completeConflict(ctx, course)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect((await git(fx.originBare, ['rev-parse', 'main'])).trim()).toBe((await git(cwd(), ['rev-parse', 'HEAD'])).trim())
    expect(read(ANSWER)).toBe('from desktop\n')
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, unpushedCommits: 0 })
  })

  it('completing a stash conflict caused by the pre-push merge pushes the submission', async () => {
    await fx.remoteStudentCommit({ 'assignment-01/README.md': 'web edit\n' }, 'edit on the web')
    writeLocal(course, { 'assignment-01/README.md': 'local edit\n', [ANSWER]: 'answer\n' })
    const r = await submit(ctx, course.id, { paths: [ANSWER], message: 'answer' })
    expect(r).toMatchObject({ committed: true, pushed: false, conflict: { kind: 'stash', source: 'origin' } })
    await resolveConflict(ctx, course, 'assignment-01/README.md', 'mine')
    expect(await completeConflict(ctx, course)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect((await git(fx.originBare, ['rev-parse', 'main'])).trim()).toBe((await git(cwd(), ['rev-parse', 'HEAD'])).trim())
    expect(read('assignment-01/README.md')).toBe('local edit\n')
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, unpushedCommits: 0, stashPending: false })
  })

  it('a failed push is reported, the merge itself is complete', async () => {
    await originConflict()
    // 没有保存的冲突记录时，按 MERGE_HEAD 判断来源
    ctx.config.update((c) => {
      delete c.courseState[course.id].conflict
    })
    expect(await getConflictState(ctx, course)).toMatchObject({ kind: 'merge', source: 'origin', files: [{ path: ANSWER, resolved: false }] })
    await resolveConflict(ctx, course, ANSWER, 'incoming')
    await git(cwd(), ['remote', 'set-url', 'origin', join(root, 'nowhere.git')])
    const r = await completeConflict(ctx, course)
    expect(r.ok).toBe(true)
    expect(r.error).toBeTruthy()
    // 推送的 git 原始输出带到 detail（"查看详情"）
    expect(r.detail).toMatch(/^\$ git push origin [\s\S]*nowhere\.git/)
    expect(await getConflictState(ctx, course)).toBeNull()
    expect(read(ANSWER)).toBe('from laptop\n')
  })
})

describe('my unpushed work around a sync conflict (course card, submit panel, remove dialog)', () => {
  const statusOf = async (dir: string): Promise<string | undefined> => (await scanCourse(ctx, course)).find((a) => a.info.dir === dir)?.info.status

  it('a merge carrying my hand-written resolution is mine and unpushed until pushed; the teacher files the merge brings in are not my changes', async () => {
    await studentCommit({ [FILE]: 'student version\n' }, 'my edit')
    expect((await push(ctx, course.id)).pushed).toBe(true)
    await fx.teacherCommit({ [FILE]: 'teacher version\n', 'assignment-01/README.md': '# 作业 1\n\n老师改了\n', 'assignment-03/README.md': '# 作业 3' }, 'Teacher edit')
    writeLocal(course, { 'notes.txt': '随手记\n' })
    expect((await syncCourse(ctx, course.id)).conflict?.kind).toBe('merge')

    // 冲突中：只列冲突的文件和我自己的新文件，合并带进来的老师的两个文件不算我改的
    const during = await localChanges(ctx, course)
    expect(during.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual([`conflicted ${FILE}`, 'untracked notes.txt'])
    expect(during.totalFiles).toBe(2)
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'conflict' }, dirtyFiles: 2, myUnpushedCommits: 0 })

    writeFileSync(join(cwd(), FILE), 'student version + my new answer\n')
    await markConflictResolved(ctx, course, FILE)
    expect(await localChanges(ctx, course)).toMatchObject({ totalFiles: 1 })
    expect(await completeConflict(ctx, course)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })

    // 合并提交里的新答案只在这台电脑上：算我的、没推送（老师的提交不算）
    const merge = (await git(cwd(), ['rev-parse', 'HEAD'])).trim()
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, unpushedCommits: 2, myUnpushedCommits: 1, dirtyFiles: 1 })
    expect(await localChanges(ctx, course)).toMatchObject({
      totalCommits: 1,
      commits: [{ sha: merge, subject: expect.stringContaining('合并课程库更新') }],
      pushDir: 'assignment-02'
    })
    expect(await statusOf('assignment-02')).toBe('unpushed')
    expect(await statusOf('assignment-01')).toBe('not_submitted')

    expect((await push(ctx, course.id)).pushed).toBe(true)
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ unpushedCommits: 0, myUnpushedCommits: 0 })
    expect(await localChanges(ctx, course)).toMatchObject({ commits: [], totalCommits: 0 })
    expect(await statusOf('assignment-02')).toBe('submitted')
  })

  it('a clean merge (even of a file we both changed) and keeping one side of a conflict are not mine', async () => {
    const lines = (first: string, last: string): string => `${first}\n\n## 规则\n- 截止时间：本周日 21:00\n${last}\n`
    await studentCommit({ [FILE]: lines('# 作业 2', '- 我的答案') }, 'my answer')
    expect((await push(ctx, course.id)).pushed).toBe(true)
    // 老师改第一行、我改最后一行：git 自动合并
    await fx.teacherCommit({ [FILE]: lines('# 作业 2（修订）', '- 提交单个 Markdown 文件，命名 assignment-02.md') }, 'Teacher title')
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, newCommits: 1 })
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ unpushedCommits: 2, myUnpushedCommits: 0 })
    expect(await localChanges(ctx, course)).toMatchObject({ commits: [], totalCommits: 0, pushDir: null })
    expect(await statusOf('assignment-02')).toBe('submitted')

    // 冲突时整个保留我的：作业库里已经是我的版本
    await fx.teacherCommit({ [FILE]: lines('# 作业 2（修订）', '- 老师又改了这一行') }, 'Teacher last line')
    expect((await syncCourse(ctx, course.id)).conflict?.kind).toBe('merge')
    await resolveConflict(ctx, course, FILE, 'mine')
    expect((await completeConflict(ctx, course)).ok).toBe(true)
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ myUnpushedCommits: 0 })
    expect(await statusOf('assignment-02')).toBe('submitted')
  })
})
