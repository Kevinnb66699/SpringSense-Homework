import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Course } from '@shared/types'
import { addCourse } from '../src/main/core/courses'
import { listFeedback, markFeedbackNotified, markFeedbackSeen, readFeedback } from '../src/main/core/feedback'
import { syncCourse } from '../src/main/core/sync'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, TEST_IDENTITY, type CourseFixture, type FileMap, type TestContext } from './helpers/fixtures'

const NOW = new Date('2026-10-31T08:00:00.000Z')
const GRADER = { name: 'Nanxi Kang', email: 'nanxi@school.example' }

let root = ''
let fx: CourseFixture
let ctx: TestContext
let course: Course

beforeEach(async () => {
  root = makeTempDir('feedback-')
  fx = await createCourseFixture(root)
  ctx = testContext(root, { now: () => NOW })
  course = await cloneFixtureCourse(ctx, fx)
})
afterEach(() => removeDir(root))

const authorEnv = (a: { name: string; email: string }): Record<string, string> => ({
  GIT_AUTHOR_NAME: a.name,
  GIT_AUTHOR_EMAIL: a.email,
  GIT_COMMITTER_NAME: a.name,
  GIT_COMMITTER_EMAIL: a.email
})

/** 直接往作业库（origin）推一次提交（老师批改，或者学生在别的地方推的） */
async function pushToOrigin(files: FileMap, message: string, author = GRADER): Promise<void> {
  const dir = join(root, 'remote', 'grader-work')
  if (!existsSync(dir)) await git(root, ['clone', fx.originBare, dir])
  else await git(dir, ['pull', '--no-rebase', 'origin', 'main'], authorEnv(author))
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel)
    if (content === null) rmSync(abs, { force: true })
    else {
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, content)
    }
  }
  await git(dir, ['add', '-A'])
  await git(dir, ['commit', '-m', message], authorEnv(author))
  await git(dir, ['push', 'origin', 'HEAD:main'])
}

const changedEvents = (): number => ctx.events.filter((e) => e.type === 'feedback-changed').length
const statusLines = async (): Promise<string[]> => (await git(course.localPath, ['status', '--porcelain', '--untracked-files=all'])).split('\n').filter(Boolean)

/** 第一次同步：已有的评语记为看过（不弹） */
async function baseline(): Promise<void> {
  expect((await syncCourse(ctx, course.id)).ok).toBe(true)
}

describe('老师的评语：检查', () => {
  it('老师推到作业库里的 feedback.md：同步后列出来（还没看过、没提示过），本地文件夹不动', async () => {
    await baseline()
    const before = changedEvents()
    await pushToOrigin({ 'assignment-01/feedback.md': '# 评语\n\n做得不错\n' }, 'update')
    const r = await syncCourse(ctx, course.id)
    expect(r).toEqual({ courseId: course.id, ok: true, newCommits: 0 })
    expect(changedEvents()).toBe(before + 1)

    const list = await listFeedback(ctx)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      courseId: course.id,
      courseName: '2026-TEST',
      path: 'assignment-01/feedback.md',
      dir: 'assignment-01',
      author: GRADER.name,
      subject: 'update',
      seen: false,
      notified: false
    })
    expect(list[0].blob).toBe((await git(fx.originBare, ['rev-parse', 'main:assignment-01/feedback.md'])).trim())
    // 读的是作业库上的版本；本地仓库里没有这个文件，也没有任何改动
    const content = '# 评语\n\n做得不错\n'
    expect(await readFeedback(ctx, course.id, 'assignment-01/feedback.md')).toEqual({ kind: 'text', content, size: Buffer.byteLength(content), blob: list[0].blob })
    expect(existsSync(join(course.localPath, 'assignment-01/feedback.md'))).toBe(false)
    expect(await statusLines()).toEqual([])

    // 再同步一次：没有新的变化，不再发事件
    await syncCourse(ctx, course.id)
    expect(changedEvents()).toBe(before + 1)
  })

  it('各种评语的文件名都认（不分大小写、带编号），别的名字要提交说明里提到评语才算', async () => {
    await baseline()
    await pushToOrigin(
      {
        'assignment-01/REVIEW.md': 'r',
        'assignment-01/Feedback-2.txt': 'f',
        'assignment-01/review_v2.md': 'v',
        'assignment-02/批改.md': 'p',
        'assignment-02/notes.md': '不是评语',
        'assignment-02/preview.md': '也不是'
      },
      'Add files'
    )
    await pushToOrigin({ 'assignment-02/comments.md': '写得很清楚' }, 'assignment-02 批改')
    await pushToOrigin({ 'assignment-02/data.csv': '1,2' }, 'Add preview images')
    await syncCourse(ctx, course.id)
    expect((await listFeedback(ctx)).map((f) => f.path).sort()).toEqual([
      'assignment-01/Feedback-2.txt',
      'assignment-01/REVIEW.md',
      'assignment-01/review_v2.md',
      'assignment-02/comments.md',
      'assignment-02/批改.md'
    ])
  })

  it('提交说明里写着 review：这次提交改到的文件都算（老师在你的答案里批注）', async () => {
    await baseline()
    await pushToOrigin({ 'intro_exam/answer.md': '我的答案\n\n> 老师：这里不对\n' }, 'intro exam review')
    await syncCourse(ctx, course.id)
    expect(await listFeedback(ctx)).toMatchObject([{ path: 'intro_exam/answer.md', dir: 'intro_exam', subject: 'intro exam review' }])
  })

  it('你自己提交的 REVIEWS.md 不算：按提交身份的邮箱、名字，或者 GitHub 用户名（含 noreply 邮箱）认出是你', async () => {
    ctx.config.update((c) => {
      c.github.login = 'kevin-gh'
    })
    await baseline()
    await pushToOrigin({ 'assignment-01/REVIEWS.md': '1' }, 'assignment-01 submission', { name: 'Kevin on laptop', email: TEST_IDENTITY.email.toUpperCase() })
    await pushToOrigin({ 'assignment-02/REVIEWS.md': '2' }, 'assignment-02 submission', { name: TEST_IDENTITY.name, email: 'other@example.com' })
    await pushToOrigin({ 'assignment-03/REVIEWS.md': '3' }, 'assignment-03 submission', { name: 'Kevin Fan', email: '12345+kevin-gh@users.noreply.github.com' })
    await pushToOrigin({ 'assignment-04/REVIEWS.md': '4' }, 'assignment-04 submission', { name: 'Kevin Fan', email: 'kevin-gh@users.noreply.github.com' })
    await pushToOrigin({ 'assignment-05/review.md': '5' }, 'review', { name: 'kevin-gh', email: 'k@elsewhere.example' })
    // 作业库的主人（fork 在你自己的账号下）也是你
    await pushToOrigin({ 'assignment-06/review.md': '6' }, 'review', { name: 'Someone', email: 'student@users.noreply.github.com' })
    await syncCourse(ctx, course.id)
    expect(await listFeedback(ctx)).toEqual([])
    // 老师推的同名文件照常算
    await pushToOrigin({ 'assignment-07/REVIEWS.md': '7' }, 'assignment-07')
    await syncCourse(ctx, course.id)
    expect((await listFeedback(ctx)).map((f) => f.path)).toEqual(['assignment-07/REVIEWS.md'])
  })

  it('合并进作业库的课程库提交（老师发布的题目）不算，哪怕叫 review.md', async () => {
    await baseline()
    await fx.teacherCommit({ 'assignment-03/review.md': '# 复习题\n' }, 'Add review questions')
    expect((await syncCourse(ctx, course.id)).newCommits).toBe(1)
    await git(course.localPath, ['push', 'origin', 'HEAD:main'])
    await syncCourse(ctx, course.id)
    expect(await listFeedback(ctx)).toEqual([])
  })

  it('删掉了的评语不列；隐藏文件夹（.github）里的不算', async () => {
    await baseline()
    await pushToOrigin({ 'assignment-01/feedback.md': 'a', '.github/feedback.yml': 'x: 1' }, 'feedback')
    await pushToOrigin({ 'assignment-01/feedback.md': null }, 'remove')
    await syncCourse(ctx, course.id)
    expect(await listFeedback(ctx)).toEqual([])
  })

  it('放在仓库根目录、中文和带空格的路径', async () => {
    await baseline()
    await pushToOrigin({ 'feedback.md': '总评', '作业 一/评语.md': '第一题很好', '作业 一/我的 答案.md': '批注' }, '作业一 点评')
    await syncCourse(ctx, course.id)
    const list = await listFeedback(ctx)
    expect(list.map((f) => [f.path, f.dir]).sort()).toEqual([
      ['feedback.md', ''],
      ['作业 一/我的 答案.md', '作业 一'],
      ['作业 一/评语.md', '作业 一']
    ])
    expect(await readFeedback(ctx, course.id, '作业 一/评语.md')).toMatchObject({ kind: 'text', content: '第一题很好' })
  })

  it('没有课程库的课：作业库的全部提交都看（老师最初的提交没有评语）', async () => {
    ctx.config.update((c) => {
      const x = c.courses.find((x) => x.id === course.id)!
      x.upstreamUrl = null
      x.upstreamSource = null
    })
    await git(course.localPath, ['remote', 'remove', 'upstream'])
    await baseline()
    await pushToOrigin({ 'assignment-01/feedback.md': '好' }, 'Add assignment-01 feedback')
    await syncCourse(ctx, course.id)
    expect(await listFeedback(ctx)).toMatchObject([{ path: 'assignment-01/feedback.md', seen: false }])
  })

  it('二进制、太大的评语不按文本读', async () => {
    await baseline()
    await pushToOrigin({ 'assignment-01/feedback.pdf': '%PDF\0binary', 'assignment-01/review.md': 'x'.repeat(5 * 1024 * 1024 + 1) }, 'feedback')
    await syncCourse(ctx, course.id)
    expect(await readFeedback(ctx, course.id, 'assignment-01/feedback.pdf')).toMatchObject({ kind: 'binary', size: 11 })
    expect(await readFeedback(ctx, course.id, 'assignment-01/review.md')).toMatchObject({ kind: 'large', size: 5 * 1024 * 1024 + 1 })
    // 不是评语的文件不给读
    await expect(readFeedback(ctx, course.id, 'assignment-01/README.md')).rejects.toThrow(/找不到这份评语/)
  })
})

describe('老师的评语：看过、提示过', () => {
  it('第一次检查（升级后、新添加的课）：已有的评语都记为看过、提示过，不弹', async () => {
    await pushToOrigin({ 'assignment-01/REVIEW.md': '旧的评语' }, 'assignment-1 review')
    await baseline()
    expect(await listFeedback(ctx)).toMatchObject([{ path: 'assignment-01/REVIEW.md', seen: true, notified: true }])
    const saved = JSON.parse(readFileSync(join(ctx.paths.userData, 'feedback.json'), 'utf8'))
    expect(saved.courses[course.id]).toMatchObject({ since: NOW.toISOString(), addedAt: course.addedAt })

    // 之后新来的照常提示
    await pushToOrigin({ 'assignment-02/feedback.md': '新的' }, 'Add assignment-02 feedback')
    await syncCourse(ctx, course.id)
    expect((await listFeedback(ctx)).map((f) => [f.path, f.seen, f.notified]).sort()).toEqual([
      ['assignment-01/REVIEW.md', true, true],
      ['assignment-02/feedback.md', false, false]
    ])
  })

  it('添加课程时就检查：作业库里已有的评语记为看过（不弹）', async () => {
    await pushToOrigin({ 'assignment-01/feedback.md': '旧的评语' }, 'feedback')
    // https://github.com/student/<repo>.git → 夹具里的裸库，不访问网络
    const gitconfig = join(root, 'gitconfig')
    writeFileSync(gitconfig, `[url "${join(root, 'remote')}/"]\n\tinsteadOf = https://github.com/student/\n`)
    const prev = process.env.GIT_CONFIG_GLOBAL
    process.env.GIT_CONFIG_GLOBAL = gitconfig
    try {
      const other = testContext(join(root, 'other'), { now: () => NOW })
      const added = await addCourse(other, { originUrl: 'https://github.com/student/origin', upstreamUrl: 'https://github.com/student/upstream' })
      const saved = JSON.parse(readFileSync(join(other.paths.userData, 'feedback.json'), 'utf8'))
      expect(Object.values(saved.courses[added.id].seen)).toHaveLength(1)
      expect(await listFeedback(other)).toMatchObject([{ courseId: added.id, path: 'assignment-01/feedback.md', seen: true, notified: true }])
    } finally {
      if (prev === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = prev
    }
  })

  it('第一次检查时什么都没有也记下来：之后来的第一份评语照样提示', async () => {
    await baseline()
    expect(JSON.parse(readFileSync(join(ctx.paths.userData, 'feedback.json'), 'utf8')).courses[course.id]).toMatchObject({ seen: {}, notified: {} })
    await pushToOrigin({ 'assignment-01/feedback.md': '第一份' }, 'feedback')
    await syncCourse(ctx, course.id)
    expect(await listFeedback(ctx)).toMatchObject([{ seen: false, notified: false }])
  })

  it('提示过的不再提示，看过的算看过；老师改了评语（新的版本）又算没看过、没提示过', async () => {
    await baseline()
    await pushToOrigin({ 'assignment-01/feedback.md': 'v1' }, 'feedback')
    await syncCourse(ctx, course.id)
    const [f] = await listFeedback(ctx)
    markFeedbackNotified(ctx, [{ courseId: course.id, path: f.path, blob: f.blob }])
    expect(await listFeedback(ctx)).toMatchObject([{ seen: false, notified: true }])
    markFeedbackSeen(ctx, course.id, f.path, f.blob)
    expect(await listFeedback(ctx)).toMatchObject([{ seen: true, notified: true }])

    // 换一个 ctx（重新打开应用）：记录还在
    const again = testContext(root, { now: () => NOW })
    expect(await listFeedback(again)).toMatchObject([{ seen: true, notified: true }])

    await pushToOrigin({ 'assignment-01/feedback.md': 'v2' }, 'update')
    await syncCourse(ctx, course.id)
    const [g] = await listFeedback(ctx)
    expect(g).toMatchObject({ path: f.path, seen: false, notified: false })
    expect(g.blob).not.toBe(f.blob)
    expect(await readFeedback(ctx, course.id, f.path)).toMatchObject({ content: 'v2', blob: g.blob })
  })

  it('最后改这份评语的是你自己（在里面写了回复又推送）：这个版本算看过', async () => {
    await baseline()
    await pushToOrigin({ 'assignment-01/feedback.md': '老师的评语' }, 'feedback')
    await pushToOrigin({ 'assignment-01/feedback.md': '老师的评语\n\n我的回复' }, 'reply', TEST_IDENTITY)
    await syncCourse(ctx, course.id)
    expect(await listFeedback(ctx)).toMatchObject([{ author: GRADER.name, seen: true, notified: true }])
  })

  it('移除后重新添加的课：重新从「已有的都算看过」开始', async () => {
    await baseline()
    await pushToOrigin({ 'assignment-01/feedback.md': 'a' }, 'feedback')
    await syncCourse(ctx, course.id)
    expect(await listFeedback(ctx)).toMatchObject([{ seen: false }])
    ctx.config.update((c) => {
      c.courses.find((x) => x.id === course.id)!.addedAt = '2026-10-30T00:00:00.000Z'
    })
    expect(await listFeedback(ctx)).toMatchObject([{ seen: true, notified: true }])
  })

  it('记录文件坏了：另存为 .bak，从「已有的都算看过」重新开始；不认识的字段原样写回去', async () => {
    const file = join(ctx.paths.userData, 'feedback.json')
    mkdirSync(ctx.paths.userData, { recursive: true })
    writeFileSync(file, '{not json')
    await pushToOrigin({ 'assignment-01/feedback.md': 'a' }, 'feedback')
    await baseline()
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe('{not json')
    expect(await listFeedback(ctx)).toMatchObject([{ seen: true }])

    const saved = JSON.parse(readFileSync(file, 'utf8'))
    saved.future = { x: 1 }
    saved.courses[course.id].futureField = 'keep'
    saved.courses['other__gone'] = { since: NOW.toISOString(), addedAt: NOW.toISOString(), seen: {}, notified: {} }
    writeFileSync(file, JSON.stringify(saved))
    const next = testContext(root, { now: () => NOW })
    await pushToOrigin({ 'assignment-02/feedback.md': 'b' }, 'feedback')
    await syncCourse(next, course.id)
    const [f] = (await listFeedback(next)).filter((x) => !x.seen)
    markFeedbackSeen(next, course.id, f.path, f.blob)
    const after = JSON.parse(readFileSync(file, 'utf8'))
    expect(after.future).toEqual({ x: 1 })
    expect(after.courses[course.id].futureField).toBe('keep')
    expect(after.courses['other__gone']).toBeTruthy()
    expect(after.courses[course.id].seen[f.path]).toBe(f.blob)
  })

  it('检查评语出错不影响同步', async () => {
    // 记录文件的位置是个文件夹：读不出来
    mkdirSync(join(ctx.paths.userData, 'feedback.json'), { recursive: true })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish 03')
    const r = await syncCourse(ctx, course.id)
    expect(r).toEqual({ courseId: course.id, ok: true, newCommits: 1 })
    expect(existsSync(join(course.localPath, 'assignment-03/README.md'))).toBe(true)
    expect(ctx.events.some((e) => e.type === 'feedback-changed')).toBe(false)
  })

  it('获取更新失败时不检查', async () => {
    await baseline()
    await pushToOrigin({ 'assignment-01/feedback.md': 'a' }, 'feedback')
    ctx.config.update((c) => {
      c.courses.find((x) => x.id === course.id)!.originUrl = join(root, 'missing.git')
    })
    await git(course.localPath, ['remote', 'set-url', 'origin', join(root, 'missing.git')])
    const before = changedEvents()
    expect((await syncCourse(ctx, course.id)).ok).toBe(false)
    expect(changedEvents()).toBe(before)
  })
})
