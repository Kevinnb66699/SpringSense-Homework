// 同步也合并作业库（origin）：老师直接推到学生作业库里的评语、批注合并到本地，之后推送是快进；终端里 git pull 用合并（pull.rebase=false）
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Course } from '@shared/types'
import { completeConflict, conflictVersions, resolveConflict } from '../src/main/core/conflicts'
import { addCourse, getCourseStatus, relocateCourse } from '../src/main/core/courses'
import { listFeedback, readFeedback } from '../src/main/core/feedback'
import { push } from '../src/main/core/submit'
import { syncCourse } from '../src/main/core/sync'
import {
  cloneFixtureCourse,
  createCourseFixture,
  git,
  makeTempDir,
  removeDir,
  testContext,
  TEST_IDENTITY,
  writeLocal,
  type CourseFixture,
  type FileMap,
  type TestContext
} from './helpers/fixtures'

const NOW = new Date('2026-11-03T08:00:00.000Z')
const GRADER = { name: 'Nanxi Kang', email: 'nanxi@school.example' }
const ANSWER = 'assignment-01/answer.md'

let root = ''
let fx: CourseFixture
let ctx: TestContext
let course: Course
let gitconfig = ''
let prevGlobal: string | undefined

const authorEnv = (a: { name: string; email: string }): Record<string, string> => ({
  GIT_AUTHOR_NAME: a.name,
  GIT_AUTHOR_EMAIL: a.email,
  GIT_COMMITTER_NAME: a.name,
  GIT_COMMITTER_EMAIL: a.email
})

beforeEach(async () => {
  root = makeTempDir('sync-origin-')
  fx = await createCourseFixture(root)
  // 电脑上的全局配置换成这里的（没有 pull.rebase）；https://github.com/student/<repo> 指到夹具里的裸库，不访问网络
  gitconfig = join(root, 'gitconfig')
  writeFileSync(gitconfig, `[url "${join(root, 'remote')}/"]\n\tinsteadOf = https://github.com/student/\n`)
  prevGlobal = process.env.GIT_CONFIG_GLOBAL
  process.env.GIT_CONFIG_GLOBAL = gitconfig
  ctx = testContext(root, { now: () => NOW })
  course = await cloneFixtureCourse(ctx, fx)
})
afterEach(() => {
  if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL
  else process.env.GIT_CONFIG_GLOBAL = prevGlobal
  removeDir(root)
})

const cwd = (): string => course.localPath
const read = (p: string): string => readFileSync(join(cwd(), p), 'utf8')
const rev = async (dir: string, ref: string): Promise<string> => (await git(dir, ['rev-parse', ref])).trim()
const head = (): Promise<string> => rev(cwd(), 'HEAD')
const originMain = (): Promise<string> => rev(fx.originBare, 'main')
const parents = async (ref = 'HEAD'): Promise<number> => (await git(cwd(), ['rev-list', '--parents', '-n', '1', ref])).trim().split(' ').length - 1
const subject = async (ref = 'HEAD'): Promise<string> => (await git(cwd(), ['log', '-1', '--format=%s', ref])).trim()
const stashSubjects = async (): Promise<string[]> => (await git(cwd(), ['stash', 'list', '--format=%s'])).split('\n').filter(Boolean)
const statusLines = async (): Promise<string[]> => (await git(cwd(), ['status', '--porcelain', '--untracked-files=all'])).split('\n').filter(Boolean).sort()
const isAncestor = async (a: string, b: string): Promise<boolean> =>
  git(cwd(), ['merge-base', '--is-ancestor', a, b]).then(
    () => true,
    () => false
  )
/** 这个仓库自己的配置里的 pull.rebase；没有为 null */
const localPullRebase = async (dir = cwd()): Promise<string | null> =>
  git(dir, ['config', '--local', '--get', 'pull.rebase']).then(
    (out) => out.trim(),
    () => null
  )
const lines = (n: number, change: Record<number, string> = {}): string => Array.from({ length: n }, (_, i) => change[i] ?? `第 ${i + 1} 行`).join('\n') + '\n'

/** 老师直接往学生的作业库（origin）推一次提交（批改、写评语），用另一个 clone */
async function teacherPushesToOrigin(files: FileMap, message: string): Promise<string> {
  const dir = join(root, 'remote', 'grader-work')
  if (!existsSync(dir)) await git(root, ['clone', fx.originBare, dir])
  else await git(dir, ['pull', '--no-rebase', 'origin', 'main'], authorEnv(GRADER))
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel)
    if (content === null) rmSync(abs, { force: true })
    else {
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, content)
    }
  }
  await git(dir, ['add', '-A'])
  await git(dir, ['commit', '-m', message], authorEnv(GRADER))
  await git(dir, ['push', 'origin', 'HEAD:main'])
  return rev(dir, 'HEAD')
}

/** 学生在这台电脑上提交（还没推送） */
async function studentCommit(files: FileMap, message: string): Promise<string> {
  writeLocal(course, files)
  await git(cwd(), ['add', '-A'])
  await git(cwd(), ['commit', '-m', message], authorEnv(TEST_IDENTITY))
  return head()
}

/** 学生交过 answer.md（推到了作业库），之后老师才在上面批注 */
async function submitted(): Promise<void> {
  await studentCommit({ [ANSWER]: lines(6) }, '交作业 1')
  await git(cwd(), ['push', 'origin', 'HEAD:main'])
}

/** 记下这次调用里访问网络的 git 命令（fetch / push） */
function recordNetwork(): { cmds: string[]; stop(): void } {
  const run = ctx.git.run
  const cmds: string[] = []
  ctx.git.run = async (args, opts) => {
    if (opts.network) cmds.push(args[0])
    return run(args, opts)
  }
  return {
    cmds,
    stop: () => {
      ctx.git.run = run
    }
  }
}

describe('同步合并作业库（origin）', () => {
  it('老师推到作业库的评语：手动刷新快进到本地（文件在，HEAD 就是作业库的分支，没有合并提交）', async () => {
    const teacher = await teacherPushesToOrigin({ 'assignment-01/feedback.md': '做得不错\n' }, 'assignment-01 feedback')
    expect((await getCourseStatus(ctx, course.id)).behindOrigin).toBe(0) // 还没获取
    expect(await syncCourse(ctx, course.id)).toEqual({ courseId: course.id, ok: true, newCommits: 1, originCommits: 1 })
    expect(read('assignment-01/feedback.md')).toBe('做得不错\n')
    expect(await head()).toBe(teacher)
    expect(await head()).toBe(await originMain())
    expect(await parents()).toBe(1)
    expect(await statusLines()).toEqual([])
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, behindOrigin: 0, unpushedCommits: 0, myUnpushedCommits: 0 })
    // 再同步：没有新的
    expect(await syncCourse(ctx, course.id)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
  })

  it('本地有还没推送的提交、作业库上有老师的提交：合并提交（不改写你的提交），之后推送是快进', async () => {
    const mine = await studentCommit({ 'assignment-02/answer.md': '我的答案\n' }, '答案 2')
    const teacher = await teacherPushesToOrigin({ 'assignment-01/REVIEW.md': '批改意见\n' }, 'review')
    expect(await syncCourse(ctx, course.id)).toEqual({ courseId: course.id, ok: true, newCommits: 1, originCommits: 1 })
    expect(await parents()).toBe(2)
    expect(await rev(cwd(), 'HEAD^1')).toBe(mine)
    expect(await rev(cwd(), 'HEAD^2')).toBe(teacher)
    expect(await subject()).toBe('合并远端作业库的提交（origin/main）')
    expect((await git(cwd(), ['log', '-1', '--format=%ae'])).trim()).toBe(TEST_IDENTITY.email)
    expect(read('assignment-01/REVIEW.md')).toBe('批改意见\n')
    expect(read('assignment-02/answer.md')).toBe('我的答案\n')
    // 合并提交是干净的合并，不算你还没推送的；你的答案算
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ behindOrigin: 0, unpushedCommits: 2, myUnpushedCommits: 1 })

    const net = recordNetwork()
    try {
      expect(await push(ctx, course.id)).toMatchObject({ pushed: true })
    } finally {
      net.stop()
    }
    // 没被拒绝：不用再获取、合并
    expect(net.cmds).toEqual(['push'])
    expect(await originMain()).toBe(await head())
    expect(await isAncestor(mine, 'HEAD')).toBe(true)
  })

  it('没提交的修改和老师改的是同一个文件（不同的行）：定时刷新不动它、卡片上说作业库有新提交；手动刷新暂存、合并、恢复', async () => {
    await submitted()
    writeLocal(course, { [ANSWER]: lines(6, { 5: '我补充的' }) })
    await teacherPushesToOrigin({ [ANSWER]: lines(6, { 1: '> 老师：这里不对' }) }, 'intro review')
    const before = await head()

    expect(await syncCourse(ctx, course.id, { cautiousMerge: true })).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(await head()).toBe(before)
    expect(read(ANSWER)).toBe(lines(6, { 5: '我补充的' }))
    expect(await stashSubjects()).toEqual([])
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, behindOrigin: 1, behindUpstream: 0, dirtyFiles: 1 })

    expect(await syncCourse(ctx, course.id)).toEqual({ courseId: course.id, ok: true, newCommits: 1, originCommits: 1 })
    expect(await head()).toBe(await originMain())
    expect(read(ANSWER)).toBe(lines(6, { 1: '> 老师：这里不对', 5: '我补充的' }))
    expect(await statusLines()).toEqual([` M ${ANSWER}`])
    expect(await stashSubjects()).toEqual([])
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, behindOrigin: 0, stashPending: false })
  })

  it('没提交的修改和老师改的是同一行：定时刷新跳过；手动刷新恢复时进入冲突（来自作业库），你的修改一直都在，解决完不推送', async () => {
    await submitted()
    const mineText = lines(6, { 1: '我改的第 2 行' })
    writeLocal(course, { [ANSWER]: mineText })
    const teacher = await teacherPushesToOrigin({ [ANSWER]: lines(6, { 1: '> 老师：这里不对' }) }, 'intro review')

    expect(await syncCourse(ctx, course.id, { cautiousMerge: true, deferMerge: () => false })).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(read(ANSWER)).toBe(mineText)
    expect((await getCourseStatus(ctx, course.id)).behindOrigin).toBe(1)

    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: false, conflict: { kind: 'stash', source: 'origin', files: [{ path: ANSWER, resolved: false }] } })
    expect(await head()).toBe(teacher)
    expect(ctx.config.get().courseState[course.id]).toMatchObject({ stashPending: true, conflict: { kind: 'stash', source: 'origin', refresh: true } })
    // 你的修改在暂存里，也在冲突页「你未提交的修改」那一栏
    expect(await stashSubjects()).toEqual(['On main: springsense-autostash'])
    const versions = await conflictVersions(ctx, course, ANSWER)
    expect(versions.mine).toEqual({ kind: 'text', content: mineText })
    expect(versions.incoming).toEqual({ kind: 'text', content: lines(6, { 1: '> 老师：这里不对' }) })

    await resolveConflict(ctx, course, ANSWER, 'mine')
    const net = recordNetwork()
    try {
      expect(await completeConflict(ctx, course)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    } finally {
      net.stop()
    }
    expect(net.cmds).toEqual([])
    expect(read(ANSWER)).toBe(mineText)
    expect(await statusLines()).toEqual([` M ${ANSWER}`])
    expect(await stashSubjects()).toEqual([])
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, stashPending: false, behindOrigin: 0 })
  })

  it('真正的冲突（两边都提交了同一行）：定时刷新跳过；手动刷新进入合并冲突（来自作业库），这次不合并课程库；解决完不推送，下次刷新再合并课程库', async () => {
    await submitted()
    await studentCommit({ [ANSWER]: lines(6, { 1: '我改的第 2 行' }) }, '改答案')
    const teacher = await teacherPushesToOrigin({ [ANSWER]: lines(6, { 1: '> 老师：这里不对' }) }, 'intro review')

    // merge-tree 预演出冲突：定时刷新不合并（工作区是干净的）
    expect(await syncCourse(ctx, course.id, { cautiousMerge: true })).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect((await getCourseStatus(ctx, course.id)).behindOrigin).toBe(1)

    const published = await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({
      ok: false,
      newCommits: 1,
      conflict: { kind: 'merge', source: 'origin', files: [{ path: ANSWER, mineExists: true, incomingExists: true, resolved: false }] }
    })
    expect(ctx.config.get().courseState[course.id]?.conflict).toMatchObject({ kind: 'merge', source: 'origin', refresh: true })
    // 课程库获取到了，但没有合并
    expect(await rev(cwd(), 'upstream/main')).toBe(published)
    expect(await isAncestor(published, 'HEAD')).toBe(false)
    expect(existsSync(join(cwd(), 'assignment-03'))).toBe(false)
    expect((await getCourseStatus(ctx, course.id)).state.kind).toBe('conflict')

    await resolveConflict(ctx, course, ANSWER, 'mine')
    const net = recordNetwork()
    try {
      expect(await completeConflict(ctx, course)).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    } finally {
      net.stop()
    }
    expect(net.cmds).toEqual([])
    expect(await originMain()).toBe(teacher)
    expect(read(ANSWER)).toBe(lines(6, { 1: '我改的第 2 行' }))
    expect(await isAncestor(teacher, 'HEAD')).toBe(true)
    // 你改答案的提交还没推送（整个选了你这边的合并提交不算你写的内容）
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ state: { kind: 'ok' }, behindOrigin: 0, behindUpstream: 1, unpushedCommits: 2, myUnpushedCommits: 1 })

    expect(await syncCourse(ctx, course.id)).toEqual({ courseId: course.id, ok: true, newCommits: 1 })
    expect(read('assignment-03/README.md')).toBe('# 作业 3')
    expect(await push(ctx, course.id)).toMatchObject({ pushed: true })
    expect(await originMain()).toBe(await head())
  })

  it('一次刷新里先合并作业库、再合并课程库：提交数加在一起，另记作业库的', async () => {
    const teacher = await teacherPushesToOrigin({ 'assignment-01/feedback.md': '做得不错\n' }, 'feedback')
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const order: string[] = []
    const run = ctx.git.run
    ctx.git.run = async (args, opts) => {
      if (args.includes('merge') && !args.includes('--abort')) order.push(args[args.length - 1])
      return run(args, opts)
    }
    expect(await syncCourse(ctx, course.id)).toEqual({ courseId: course.id, ok: true, newCommits: 2, originCommits: 1 })
    ctx.git.run = run
    expect(order).toEqual(['origin/main', 'upstream/main'])
    expect(read('assignment-01/feedback.md')).toBe('做得不错\n')
    expect(read('assignment-03/README.md')).toBe('# 作业 3')
    // 作业库是快进的，课程库的合并提交在它上面
    expect(await subject()).toBe('合并课程库更新（upstream/main）')
    expect(await rev(cwd(), 'HEAD^1')).toBe(teacher)
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ behindOrigin: 0, behindUpstream: 0 })
    expect(await push(ctx, course.id)).toMatchObject({ pushed: true })
    expect(await originMain()).toBe(await head())
  })

  it('作业库合并时你的文件挡路：改名挪开，说明和课程库的连在一起', async () => {
    writeLocal(course, { 'assignment-01/feedback.md': '我自己的笔记\n', 'assignment-01/README.md': '没提交的修改\n' })
    await teacherPushesToOrigin({ 'assignment-01/feedback.md': '老师的评语\n' }, 'feedback')
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const r = await syncCourse(ctx, course.id)
    expect(r).toEqual({
      courseId: course.id,
      ok: true,
      newCommits: 2,
      originCommits: 1,
      notice: '远端作业库里的 assignment-01/feedback.md 与你未提交的文件同名，你的文件已改名为 assignment-01/feedback（我的）.md'
    })
    expect(read('assignment-01/feedback.md')).toBe('老师的评语\n')
    expect(read('assignment-01/feedback（我的）.md')).toBe('我自己的笔记\n')
    expect(read('assignment-01/README.md')).toBe('没提交的修改\n')
    expect(await stashSubjects()).toEqual([])
  })

  it('还有没恢复的自动暂存：不建第二份暂存，作业库也不合并；定时刷新连试都不试', async () => {
    writeLocal(course, { 'assignment-01/README.md': '暂存起来的修改\n' })
    await git(cwd(), ['stash', 'push', '-m', 'springsense-autostash'])
    ctx.config.update((c) => {
      c.courseState[course.id] = { stashPending: true }
    })
    // 暂存之后这个文件又被改了：恢复被挡住；已跟踪文件不干净，合并要暂存
    writeLocal(course, { 'assignment-01/README.md': '之后又改的\n' })
    await teacherPushesToOrigin({ 'assignment-02/feedback.md': '评语\n' }, 'feedback')
    const before = await head()

    expect(await syncCourse(ctx, course.id, { cautiousMerge: true })).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: false, newCommits: 0 })
    expect(r.error).toContain('assignment-01/README.md')
    expect(await head()).toBe(before)
    expect(existsSync(join(cwd(), 'assignment-02/feedback.md'))).toBe(false)
    expect(await stashSubjects()).toEqual(['On main: springsense-autostash'])
    expect(read('assignment-01/README.md')).toBe('之后又改的\n')
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ stashPending: true, behindOrigin: 1 })
  })
})

describe('终端里的 git pull 用合并（pull.rebase=false）', () => {
  it('之前添加的课：同步时写进仓库自己的配置（只写一次）；全局配置不动', async () => {
    expect(await localPullRebase()).toBeNull()
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    expect(await localPullRebase()).toBe('false')
    expect(readFileSync(gitconfig, 'utf8')).not.toContain('pull')

    // 已经设过：再同步不再写
    const run = ctx.git.run
    const writes: string[][] = []
    ctx.git.run = async (args, opts) => {
      if (args[0] === 'config' && args.includes('pull.rebase') && !args.includes('--get')) writes.push(args)
      return run(args, opts)
    }
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    ctx.git.run = run
    expect(writes).toEqual([])
  })

  it('你自己设过的（这个仓库里，或电脑上的全局配置里）不改', async () => {
    await git(cwd(), ['config', 'pull.rebase', 'true'])
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    expect(await localPullRebase()).toBe('true')

    await git(cwd(), ['config', '--unset', 'pull.rebase'])
    appendFileSync(gitconfig, '[pull]\n\trebase = merges\n')
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    expect(await localPullRebase()).toBeNull()
    expect(readFileSync(gitconfig, 'utf8')).toContain('rebase = merges')
  })

  it('添加课程时写上：新下载的、复用电脑上已有的仓库（你设过的不改）、换成已有的文件夹', async () => {
    const fresh = await addCourse(ctx, { originUrl: 'https://github.com/student/origin', upstreamUrl: 'https://github.com/student/upstream' })
    expect(await localPullRebase(fresh.localPath)).toBe('false')

    // 复用你自己 clone 的仓库
    const other = testContext(join(root, 'other'), { now: () => NOW })
    const mine = join(root, 'mine', 'origin')
    mkdirSync(dirname(mine), { recursive: true })
    await git(root, ['clone', 'https://github.com/student/origin', mine])
    const reused = await addCourse(other, { originUrl: 'https://github.com/student/origin', upstreamUrl: 'https://github.com/student/upstream', localPath: mine })
    expect(reused.reused).toBe(true)
    expect(await localPullRebase(mine)).toBe('false')

    // 换位置：换成另一份已有的仓库
    const moved = join(root, 'moved', 'origin')
    mkdirSync(dirname(moved), { recursive: true })
    await git(root, ['clone', 'https://github.com/student/origin', moved])
    await relocateCourse(other, reused.id, moved)
    expect(await localPullRebase(moved)).toBe('false')

    // 复用的仓库里你设了变基：不改
    const third = testContext(join(root, 'third'), { now: () => NOW })
    const rebasing = join(root, 'rebasing', 'origin')
    mkdirSync(dirname(rebasing), { recursive: true })
    await git(root, ['clone', 'https://github.com/student/origin', rebasing])
    await git(rebasing, ['config', 'pull.rebase', 'true'])
    await addCourse(third, { originUrl: 'https://github.com/student/origin', upstreamUrl: 'https://github.com/student/upstream', localPath: rebasing })
    expect(await localPullRebase(rebasing)).toBe('true')
  })

  it('同步之后在终端里 git pull：作业库上又有老师的新提交、本地也有你的提交，也直接合并，不问要不要变基', async () => {
    await teacherPushesToOrigin({ 'assignment-01/feedback.md': '评语\n' }, 'feedback')
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, originCommits: 1 })
    await studentCommit({ 'assignment-02/answer.md': '答案\n' }, '答案 2')
    await teacherPushesToOrigin({ 'assignment-02/REVIEW.md': '批改\n' }, 'review')
    await git(cwd(), ['pull'], authorEnv(TEST_IDENTITY))
    expect(await parents()).toBe(2)
    expect(read('assignment-02/REVIEW.md')).toBe('批改\n')
    expect(read('assignment-02/answer.md')).toBe('答案\n')
  })
})

describe('合并到本地之后，老师的评语照样认得出来', () => {
  it('快进合并后、你又提交推送之后：还是老师的评语（没看过），内容照常能读', async () => {
    expect((await syncCourse(ctx, course.id)).ok).toBe(true) // 第一次检查：已有的都算看过
    await teacherPushesToOrigin({ 'assignment-01/feedback.md': '# 评语\n\n做得不错\n' }, 'Add assignment-01 feedback')
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, originCommits: 1 })
    expect(existsSync(join(cwd(), 'assignment-01/feedback.md'))).toBe(true)
    let list = await listFeedback(ctx)
    expect(list).toMatchObject([{ path: 'assignment-01/feedback.md', author: GRADER.name, seen: false, notified: false }])
    const blob = list[0].blob

    await studentCommit({ 'assignment-01/answer.md': '答案\n' }, '交作业 1')
    expect(await push(ctx, course.id)).toMatchObject({ pushed: true })
    await syncCourse(ctx, course.id)
    list = await listFeedback(ctx)
    expect(list).toMatchObject([{ path: 'assignment-01/feedback.md', author: GRADER.name, blob, seen: false, notified: false }])
    expect(await readFeedback(ctx, course.id, 'assignment-01/feedback.md')).toMatchObject({ kind: 'text', content: '# 评语\n\n做得不错\n', blob })
  })

  it('合并提交带进来的评语（你本地也有提交）：推送后还是老师的，不算你改过', async () => {
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    await studentCommit({ 'assignment-02/answer.md': '答案\n' }, '答案 2')
    await teacherPushesToOrigin({ 'assignment-01/REVIEW.md': '批改意见\n' }, 'assignment-01 review')
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, originCommits: 1 })
    expect(await parents()).toBe(2)
    expect(await push(ctx, course.id)).toMatchObject({ pushed: true })
    await syncCourse(ctx, course.id)
    expect(await listFeedback(ctx)).toMatchObject([{ path: 'assignment-01/REVIEW.md', author: GRADER.name, subject: 'assignment-01 review', seen: false }])
  })
})
