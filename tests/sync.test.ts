import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Course } from '@shared/types'
import { getCourseStatus } from '../src/main/core/courses'
import { mergeIncoming, syncCourse } from '../src/main/core/sync'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, writeLocal, type CourseFixture, type TestContext } from './helpers/fixtures'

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
const parents = async (rev = 'HEAD'): Promise<number> => (await git(course.localPath, ['rev-list', '--parents', '-n', '1', rev])).trim().split(' ').length - 1

async function studentCommit(files: Record<string, string>, message: string): Promise<void> {
  writeLocal(course, files)
  await git(course.localPath, ['add', '-A'])
  await git(course.localPath, ['commit', '-m', message])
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
    expect((await getCourseStatus(ctx, course.id)).unpushedCommits).toBe(3) // 学生提交 + 老师提交 + 合并提交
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

  it('only fetches origin when there is no course repo', async () => {
    ctx.config.update((c) => {
      c.courses[0].upstreamUrl = null
    })
    await git(course.localPath, ['remote', 'remove', 'upstream'])
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    await fx.remoteStudentCommit({ 'assignment-01/answer.md': 'from another computer' }, 'answer')
    const r = await syncCourse(ctx, course.id)
    expect(r).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(existsSync(join(course.localPath, 'assignment-03'))).toBe(false)
    expect((await git(course.localPath, ['rev-parse', 'origin/main'])).trim()).toBe((await git(fx.originBare, ['rev-parse', 'main'])).trim())
  })

  it('keeps the autostash safe when it cannot be restored', async () => {
    writeLocal(course, { 'assignment-03/README.md': 'my own file' })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const r = await syncCourse(ctx, course.id)
    expect(r.ok).toBe(false)
    expect(r.conflict).toBeUndefined()
    expect(r.error).toContain('你的修改仍安全保存在暂存区')
    expect(read('assignment-03/README.md')).toBe('# 作业 3')
    expect(await stashSubjects()).toEqual(['On main: springsense-autostash'])
    const status = await getCourseStatus(ctx, course.id)
    expect(status).toMatchObject({ stashPending: true, state: { kind: 'error' } })

    // 学生把冲突的文件挪开后再同步，暂存的修改恢复
    await git(course.localPath, ['mv', 'assignment-03/README.md', 'assignment-03/README-course.md'])
    await git(course.localPath, ['commit', '-m', 'move'])
    const again = await syncCourse(ctx, course.id)
    expect(again).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(read('assignment-03/README.md')).toBe('my own file')
    expect(await stashSubjects()).toEqual([])
    expect((await getCourseStatus(ctx, course.id)).stashPending).toBe(false)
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

  it('reports conflicts with source origin', async () => {
    await fx.remoteStudentCommit({ 'assignment-01/answer.md': 'from laptop' }, 'answer from laptop')
    await studentCommit({ 'assignment-01/answer.md': 'from desktop' }, 'answer from desktop')
    await git(course.localPath, ['fetch', 'origin'])
    const r = await ctx.withCourseLock(course.id, () => mergeIncoming(ctx, course, 'origin'))
    expect(r.ok).toBe(false)
    expect(r.newCommits).toBe(1)
    expect(r.conflict).toMatchObject({ kind: 'merge', source: 'origin', files: [{ path: 'assignment-01/answer.md', mineExists: true, incomingExists: true, resolved: false }] })
  })
})
