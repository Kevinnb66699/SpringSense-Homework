import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AssignmentInfo, Course, SyncResult } from '@shared/types'
import { createAppApi } from '../src/main/api/app'
import { createUpdater } from '../src/main/core/updater'
import {
  extractionFailures,
  getAssignment,
  listAssignments,
  reextractAssignment,
  scanCourse,
  scanCourseAssignments,
  scheduleExtraction,
  setAssignmentOverride
} from '../src/main/core/assignments'
import type { AppContext } from '../src/main/core/context'
import { refreshAll } from '../src/main/core/refresh'
import {
  cloneFixtureCourse,
  createCourseFixture,
  DEFAULT_COURSE_FILES,
  git,
  makeTempDir,
  removeDir,
  testContext,
  writeLocal,
  type TestContext
} from './helpers/fixtures'

/** 不带热更新的 app 接口（测试里没有启动器） */
function appApi(ctx: AppContext): ReturnType<typeof createAppApi> {
  const current = { code: '0.0.0', shell: '0.0.0', source: 'dev' as const }
  return createAppApi(ctx, createUpdater({ ctx, current, shell: null, hotRoot: join(ctx.paths.userData, 'hot'), shellOut: null, base: null, relaunch: () => {} }))
}

const ID = 'student__2026-TEST'
const fixedNow = (iso: string) => (): Date => new Date(iso)

function byDir(list: AssignmentInfo[]): Record<string, AssignmentInfo> {
  return Object.fromEntries(list.map((a) => [a.dir, a]))
}

function setKey(ctx: AppContext, key: string | null = 'sk-test'): void {
  ctx.config.update((c) => {
    c.deepseek.apiKeyEnc = key ? ctx.secrets.encrypt(key) : null
  })
}

/**
 * 假 DeepSeek：从 user 消息里读出文件夹名，按 handler 返回；记录并发数。
 * 预计用时的请求（estimate.ts，在后台和提取分开进行）单独记在 estimates 里，按 estimate 返回，不算进 calls 和并发数
 */
function fakeDeepseek(handler: (dir: string) => Promise<unknown> | unknown, estimate: (dir: string) => Promise<unknown> | unknown = () => ({ minutes: 90, basis: '两道题' })) {
  const state = { calls: [] as string[], estimates: [] as string[], inflight: 0, maxInflight: 0 }
  const fetchImpl = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] }
    const dir = /文件夹：(.+)/.exec(body.messages[1].content)?.[1] ?? ''
    if (body.messages[0].content.includes('用时估计')) {
      state.estimates.push(dir)
      const r = await estimate(dir)
      if (r instanceof Response) return r
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(r) } }] }), { status: 200 })
    }
    state.calls.push(dir)
    state.inflight++
    state.maxInflight = Math.max(state.maxInflight, state.inflight)
    try {
      const r = await handler(dir)
      if (r instanceof Response) return r
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(r) } }] }), { status: 200 })
    } finally {
      state.inflight--
    }
  }
  return { fetch: fetchImpl as typeof fetch, state }
}

/** 夹具的 git() 默认以老师身份提交；学生自己的提交用这个身份 */
const STUDENT = { GIT_AUTHOR_NAME: 'Test Student', GIT_AUTHOR_EMAIL: 'student@example.com', GIT_COMMITTER_NAME: 'Test Student', GIT_COMMITTER_EMAIL: 'student@example.com' }

const commitLocal = async (course: Course, message: string, date: string): Promise<void> => {
  await git(course.localPath, ['add', '-A'])
  await git(course.localPath, ['commit', '-m', message], { ...STUDENT, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date })
}

describe('scanCourseAssignments', () => {
  let root = ''
  afterEach(() => removeDir(root))

  it('课程库顶层文件夹 = 作业；无 Key 时用规则结果', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root, { ...DEFAULT_COURSE_FILES, '.github/ci.yml': 'x' })
    const ctx = testContext(root, { now: fixedNow('2026-09-25T12:00:00+08:00') })
    await cloneFixtureCourse(ctx, fx, ID)

    const list = await listAssignments(ctx)
    expect(list.map((a) => a.dir)).toEqual(['assignment-02', 'assignment-01', 'CODE'])
    const a = byDir(list)
    expect(a['assignment-01']).toMatchObject({
      key: `${ID}/assignment-01`,
      courseId: ID,
      courseName: '2026-TEST',
      title: '作业 1',
      deadline: '2026-09-29T21:00:00+08:00',
      deadlineSource: 'regex',
      isAssignment: true,
      hidden: false,
      archived: false,
      publishedAt: '2026-09-20T10:00:00+08:00',
      updatedAt: '2026-09-20T10:00:00+08:00',
      status: 'not_submitted',
      lastSubmittedAt: null,
      changedFiles: 0,
      category: 'ongoing',
      extraction: 'skipped'
    })
    // 发布于 9 月 20 日（周日），"本周日 21:00" 就是当天，已过
    expect(a['assignment-02']).toMatchObject({
      deadline: '2026-09-20T21:00:00+08:00',
      deadlineText: '截止时间：本周日 21:00',
      requirements: ['提交单个 Markdown 文件，命名 assignment-02.md'],
      category: 'ongoing'
    })
    expect(a.CODE).toMatchObject({ isAssignment: false, hidden: true, deadline: null, deadlineSource: null, category: 'ongoing' })
  })

  it('发布/更新时间、README 取课程库版本、学生自建目录不算作业', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root, { now: fixedNow('2026-09-25T12:00:00+08:00') })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    await fx.teacherCommit({ 'assignment-01/data.csv': '1,2\n' }, 'Update 01', '2026-09-22T09:00:00+08:00')
    await fx.teacherCommit({ 'assignment-03/讲义 说明.md': '# Assignment 3：牛顿定律\n\n- 截止：10月1日\n' }, 'Publish 03', '2026-09-24T08:00:00+08:00')
    await git(course.localPath, ['fetch', 'upstream'])
    writeLocal(course, { 'my-notes/a.md': 'mine', 'assignment-01/README.md': '# 我改掉了截止时间\n' })

    const a = byDir(await scanCourseAssignments(ctx, course))
    expect(Object.keys(a).sort()).toEqual(['CODE', 'assignment-01', 'assignment-02', 'assignment-03'])
    expect(a['assignment-01']).toMatchObject({
      publishedAt: '2026-09-20T10:00:00+08:00',
      updatedAt: '2026-09-22T09:00:00+08:00',
      deadline: '2026-09-29T21:00:00+08:00',
      status: 'editing',
      changedFiles: 1
    })
    // 没有 README 时取第一个 .md；尚未合并进本地也能看到
    expect(a['assignment-03']).toMatchObject({
      title: '牛顿定律',
      deadline: '2026-10-01T23:59:00+08:00',
      publishedAt: '2026-09-24T08:00:00+08:00'
    })
  })

  it('提交状态：未开始 → 编辑中 → 待推送 → 已提交 → 提交后有修改；合并课程更新不算未推送', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root, { now: fixedNow('2026-09-25T12:00:00+08:00') })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    const status = async (dir: string): Promise<AssignmentInfo | null> => getAssignment(ctx, `${ID}/${dir}`)

    expect(await status('assignment-01')).toMatchObject({ status: 'not_submitted', category: 'ongoing' })
    writeLocal(course, { 'assignment-01/答案 1.md': '# 答案' })
    expect(await status('assignment-01')).toMatchObject({ status: 'editing', changedFiles: 1, category: 'ongoing' })
    await commitLocal(course, '提交 assignment-01', '2026-09-23T20:41:00+08:00')
    expect(await status('assignment-01')).toMatchObject({ status: 'unpushed', changedFiles: 0, category: 'ongoing' })
    await git(course.localPath, ['push', 'origin', 'HEAD:main'])
    expect(await status('assignment-01')).toMatchObject({ status: 'submitted', lastSubmittedAt: '2026-09-23T20:41:00+08:00', category: 'history' })
    writeLocal(course, { 'assignment-01/答案 1.md': '# 答案（修改）' })
    expect(await status('assignment-01')).toMatchObject({ status: 'modified_after_submit', changedFiles: 1, category: 'ongoing' })
    expect((await status('assignment-02'))?.status).toBe('not_submitted')

    // 老师发布新作业，本地合并后尚未推送：新作业不应显示为"待推送"
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3\n' }, 'Publish 03', '2026-09-24T08:00:00+08:00')
    await git(course.localPath, ['fetch', 'upstream'])
    await git(course.localPath, ['merge', '--no-edit', 'upstream/main'])
    expect((await status('assignment-03'))?.status).toBe('not_submitted')
    expect((await status('assignment-01'))?.status).toBe('modified_after_submit')
  })

  it('Finder 放进作业文件夹的 .DS_Store 不算改动（不会变成编辑中）', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root, { now: fixedNow('2026-09-25T12:00:00+08:00') })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    writeLocal(course, { 'assignment-01/.DS_Store': 'x', 'assignment-01/图片/Thumbs.db': 'x' })
    expect(await getAssignment(ctx, `${ID}/assignment-01`)).toMatchObject({ status: 'not_submitted', changedFiles: 0 })
  })

  it('安全撤回后回到未提交；课程库的更新还没进作业库时不算提交', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root, { now: fixedNow('2026-09-25T12:00:00+08:00') })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    const status = async (dir: string): Promise<AssignmentInfo | null> => getAssignment(ctx, `${ID}/${dir}`)

    writeLocal(course, { 'assignment-01/answer.md': '# 答案' })
    await commitLocal(course, '提交 assignment-01', '2026-09-23T20:41:00+08:00')
    await git(course.localPath, ['push', 'origin', 'HEAD:main'])
    expect(await status('assignment-01')).toMatchObject({ status: 'submitted', lastSubmittedAt: '2026-09-23T20:41:00+08:00' })

    const at = '2026-09-24T09:00:00+08:00'
    await git(course.localPath, ['revert', '--no-edit', 'HEAD'], { ...STUDENT, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at })
    expect((await status('assignment-01'))?.status).toBe('unpushed')
    await git(course.localPath, ['push', 'origin', 'HEAD:main'])
    expect(await status('assignment-01')).toMatchObject({ status: 'not_submitted', lastSubmittedAt: null })

    // 老师修改作业 2、发布作业 3：未合并、合并了但未推送，都不算学生提交过
    await fx.teacherCommit({ 'assignment-02/README.md': '# 作业 2（更新）\n', 'assignment-03/README.md': '# 作业 3\n' }, 'Update', '2026-09-24T10:00:00+08:00')
    await git(course.localPath, ['fetch', 'upstream'])
    expect((await status('assignment-02'))?.status).toBe('not_submitted')
    expect((await status('assignment-03'))?.status).toBe('not_submitted')
    await git(course.localPath, ['merge', '--no-edit', 'upstream/main'])
    expect((await status('assignment-02'))?.status).toBe('not_submitted')
    expect((await status('assignment-03'))?.status).toBe('not_submitted')
    await git(course.localPath, ['push', 'origin', 'HEAD:main'])
    expect((await status('assignment-03'))?.status).toBe('not_submitted')
  })

  it('没有课程库（upstream）时按提交身份的邮箱识别提交，也能识别未推送', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root, { now: fixedNow('2026-09-25T12:00:00+08:00') })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    await git(course.localPath, ['remote', 'remove', 'upstream'])
    ctx.config.update((c) => {
      c.courses = c.courses.map((x) => ({ ...x, upstreamUrl: null, upstreamSource: null }))
    })
    const status = async (dir: string): Promise<AssignmentInfo | null> => getAssignment(ctx, `${ID}/${dir}`)

    // 老师的提交（作业库 fork 自课程库）不算
    expect(await status('assignment-01')).toMatchObject({ status: 'not_submitted', lastSubmittedAt: null })
    writeLocal(course, { 'assignment-01/answer.md': '# 答案' })
    await commitLocal(course, '提交 assignment-01', '2026-09-23T20:41:00+08:00')
    expect((await status('assignment-01'))?.status).toBe('unpushed')
    await git(course.localPath, ['push', 'origin', 'HEAD:main'])
    expect(await status('assignment-01')).toMatchObject({ status: 'submitted', lastSubmittedAt: '2026-09-23T20:41:00+08:00' })
    expect((await status('assignment-02'))?.status).toBe('not_submitted')
  })

  it('相对截止时间以截止时间那一行写入课程库的时间为基准（不是文件夹发布时间）', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root, { now: fixedNow('2026-10-14T12:00:00+08:00') })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    // 老师先放了数据，两周后才发布 README
    await fx.teacherCommit({ 'assignment-03/data.csv': '1,2\n' }, 'Data', '2026-09-29T10:00:00+08:00')
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3\n\n截止时间：本周日 21:00\n' }, 'Publish 03', '2026-10-13T09:00:00+08:00')
    await git(course.localPath, ['fetch', 'upstream'])
    expect(await getAssignment(ctx, `${ID}/assignment-03`)).toMatchObject({
      publishedAt: '2026-09-29T10:00:00+08:00',
      updatedAt: '2026-10-13T09:00:00+08:00',
      deadline: '2026-10-18T21:00:00+08:00',
      category: 'ongoing'
    })
  })

  it('老师之后改 README 别处不挪动截止时间；改了截止时间那一行才以修改时间为基准', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root, {
      ...DEFAULT_COURSE_FILES,
      'assignment-04/README.md': '# 作业 4\n\n截止时间：10月16日 21:00\n',
      'assignment-05/README.md': '# 作业 5\n\n周五前做完\n'
    })
    const ctx = testContext(root, { now: fixedNow('2026-11-25T12:00:00+08:00') })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    const logS: string[][] = []
    const run = ctx.git.run.bind(ctx.git)
    ctx.git.run = (args, opts) => {
      if (args.some((a) => a.startsWith('-S'))) logS.push(args)
      return run(args, opts)
    }
    const scan = async (dir: string) => (await scanCourse(ctx, course, dir))[0]

    // 周一发布"本周日 21:00"（= 10-11），下周二老师修了个错别字
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3\n\n- 截止时间：本周日 21:00\n- 提交 answer.md\n' }, 'Publish 03', '2026-10-05T09:00:00+08:00')
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3：万有引力\n\n- 截止时间：本周日 21:00\n- 提交 answer.md\n' }, 'Fix typo', '2026-10-13T09:00:00+08:00')
    // 期末老师给已结束的作业加上参考答案链接：没写年份的截止时间不能跳到明年
    await fx.teacherCommit({ 'assignment-04/README.md': '# 作业 4\n\n截止时间：10月16日 21:00\n\n参考答案见 solution.md\n' }, 'Solutions', '2026-11-20T10:00:00+08:00')
    await git(course.localPath, ['fetch', 'upstream'])

    let a3 = await scan('assignment-03')
    expect(a3.input.deadlineWrittenAt).toBe('2026-10-05T09:00:00+08:00')
    expect(a3.info).toMatchObject({ deadline: '2026-10-11T21:00:00+08:00', updatedAt: '2026-10-13T09:00:00+08:00', category: 'ongoing' })
    const a4 = await scan('assignment-04')
    expect(a4.input.deadlineWrittenAt).toBe('2026-09-20T10:00:00+08:00')
    expect(a4.info).toMatchObject({ deadline: '2026-10-16T21:00:00+08:00', category: 'ongoing' })
    // 没有写截止时间的行：退回 README 最后修改时间
    expect((await scan('assignment-05')).input.deadlineWrittenAt).toBe('2026-09-20T10:00:00+08:00')

    // 同一个 README 版本只查一次 git log
    const calls = logS.length
    expect(calls).toBeGreaterThan(0)
    await scan('assignment-03')
    await listAssignments(ctx)
    expect(logS.length).toBe(calls + 2) // listAssignments 里只有 assignment-01、02 是第一次查

    // 改的是截止时间那一行本身：以这次修改为基准（10-20 周二所在周的周日）
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3：万有引力\n\n- 截止时间：本周日 21:00（延期一周）\n- 提交 answer.md\n' }, 'Extend', '2026-10-20T09:00:00+08:00')
    await git(course.localPath, ['fetch', 'upstream'])
    a3 = await scan('assignment-03')
    expect(a3.input.deadlineWrittenAt).toBe('2026-10-20T09:00:00+08:00')
    expect(a3.info.deadline).toBe('2026-10-25T21:00:00+08:00')
  })

  it('合并进行中：合并带进来的已暂存改动不算学生的改动', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root, { now: fixedNow('2026-09-25T12:00:00+08:00') })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    await fx.teacherCommit({ 'assignment-01/data.csv': '1,2\n', 'assignment-02/README.md': '# 作业 2（更新）\n' }, 'Update', '2026-09-24T10:00:00+08:00')
    await git(course.localPath, ['fetch', 'upstream'])
    writeLocal(course, { 'assignment-02/notes.md': '我的笔记' })
    await git(course.localPath, ['merge', '--no-commit', '--no-ff', 'upstream/main'])
    expect(existsSync(join(course.localPath, '.git', 'MERGE_HEAD'))).toBe(true)
    const a = byDir(await scanCourseAssignments(ctx, course))
    expect(a['assignment-01']).toMatchObject({ status: 'not_submitted', changedFiles: 0 })
    expect(a['assignment-02']).toMatchObject({ status: 'editing', changedFiles: 1 })
  })

  it('getAssignment 的 key 校验；未 clone 的课程为空', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root)
    const course = await cloneFixtureCourse(ctx, fx, ID)
    writeLocal(course, { 'my-notes/a.md': 'mine' })
    expect((await getAssignment(ctx, `${ID}/assignment-02`))?.title).toBe('作业 2')
    expect(await getAssignment(ctx, `${ID}/my-notes`)).toBeNull()
    expect(await getAssignment(ctx, `${ID}/assignment-02/README.md`)).toBeNull()
    expect(await getAssignment(ctx, 'nobody__x/assignment-02')).toBeNull()
    expect(await getAssignment(ctx, 'assignment-02')).toBeNull()
    expect(await scanCourseAssignments(ctx, { ...course, localPath: join(root, 'missing') })).toEqual([])
  })
})

describe('setAssignmentOverride', () => {
  let root = ''
  afterEach(() => removeDir(root))

  it('整体替换手动设置，{} 删除', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root, { now: fixedNow('2026-09-25T12:00:00+08:00') })
    await cloneFixtureCourse(ctx, fx, ID)
    const key = `${ID}/assignment-01`

    expect((await getAssignment(ctx, key))?.override).toEqual({})
    let a = await setAssignmentOverride(ctx, key, { deadline: '2026-10-30T21:00:00+08:00' })
    expect(a).toMatchObject({ deadline: '2026-10-30T21:00:00+08:00', deadlineSource: 'manual', category: 'ongoing' })
    expect(a.override).toEqual({ deadline: '2026-10-30T21:00:00+08:00' })
    expect(ctx.events).toContainEqual({ type: 'assignments-changed' })

    a = await setAssignmentOverride(ctx, key, { deadline: null })
    expect(a).toMatchObject({ deadline: null, deadlineSource: 'manual', category: 'ongoing' })

    a = await setAssignmentOverride(ctx, key, { archived: true, title: '我的标题' })
    expect(a).toMatchObject({ deadline: '2026-09-29T21:00:00+08:00', deadlineSource: 'regex', archived: true, category: 'history', title: '我的标题' })
    expect(a.override).toEqual({ archived: true, title: '我的标题' })

    a = await setAssignmentOverride(ctx, `${ID}/CODE`, { hidden: false })
    expect(a).toMatchObject({ hidden: false, isAssignment: false })

    a = await setAssignmentOverride(ctx, key, {})
    expect(a.override).toEqual({})
    expect(ctx.config.get().overrides[key]).toBeUndefined()
    expect((await getAssignment(ctx, key))?.archived).toBe(false)

    await expect(setAssignmentOverride(ctx, `${ID}/nope`, { hidden: true })).rejects.toThrow('找不到该作业')
    await expect(setAssignmentOverride(ctx, key, { deadline: '下周' })).rejects.toThrow('截止时间格式不正确')
  })
})

describe('AI 提取状态', () => {
  let root = ''
  afterEach(() => removeDir(root))

  it('pending / failed / done / skipped', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ds = fakeDeepseek((dir) => ({ is_assignment: dir !== 'CODE', title: `AI-${dir}`, summary: '摘要', requirements: [], deadline: '2026-10-11T21:00:00+08:00', deadline_text: '原文' }))
    const ctx = testContext(root, { fetch: ds.fetch, now: fixedNow('2026-09-25T12:00:00+08:00') })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    setKey(ctx)

    // 只扫描不触发后台提取
    let a = byDir(await scanCourseAssignments(ctx, course))
    expect(a['assignment-01']).toMatchObject({ extraction: 'pending', deadline: '2026-09-29T21:00:00+08:00', deadlineSource: 'regex' })

    extractionFailures(ctx).set(`${ID}/assignment-02`, 'DeepSeek 请求过于频繁')
    a = byDir(await scanCourseAssignments(ctx, course))
    expect(a['assignment-02']).toMatchObject({ extraction: 'failed', extractionError: 'DeepSeek 请求过于频繁' })

    const info = await reextractAssignment(ctx, `${ID}/assignment-01`)
    expect(info).toMatchObject({ extraction: 'done', title: 'AI-assignment-01', summary: '摘要', deadline: '2026-10-11T21:00:00+08:00', deadlineSource: 'ai', deadlineText: '原文' })
    expect(ds.state.calls).toEqual(['assignment-01'])

    // 去掉 Key：已缓存的仍是 done，其余退回规则
    setKey(ctx, null)
    a = byDir(await listAssignments(ctx))
    expect(a['assignment-01'].extraction).toBe('done')
    expect(a['assignment-02'].extraction).toBe('skipped')
    expect(a['assignment-02']).not.toHaveProperty('extractionError')
  })

  it('列表里有 pending 时自动在后台提取（单个任务、并发 3），失败的不会被列表刷新反复重试；换 Key 后重试', async () => {
    root = makeTempDir()
    const files = { ...DEFAULT_COURSE_FILES }
    for (const n of [3, 4, 5, 6]) files[`assignment-0${n}/README.md`] = `# 作业 ${n}\n`
    const fx = await createCourseFixture(root, files)
    let failDir = 'assignment-04'
    const ds = fakeDeepseek(async (dir) => {
      await new Promise((r) => setTimeout(r, 20))
      if (dir === failDir) return new Response('busy', { status: 429 })
      return { is_assignment: dir !== 'CODE', title: `AI-${dir}`, summary: null, requirements: [], deadline: null, deadline_text: null }
    })
    const ctx = testContext(root, { fetch: ds.fetch, now: fixedNow('2026-09-25T12:00:00+08:00') })
    await cloneFixtureCourse(ctx, fx, ID)
    setKey(ctx)

    // 例如刚在设置里填好 Key：看板拉列表时看到 pending，自动开始提取
    let a = byDir(await listAssignments(ctx))
    expect(a['assignment-01'].extraction).toBe('pending')
    const job = scheduleExtraction(ctx)
    expect(scheduleExtraction(ctx)).toBe(job)
    await job
    expect(ds.state.calls.sort()).toEqual(['CODE', 'assignment-01', 'assignment-02', 'assignment-03', 'assignment-04', 'assignment-05', 'assignment-06'])
    expect(ds.state.maxInflight).toBe(3)
    expect(ctx.events).toContainEqual({ type: 'assignments-changed' })

    a = byDir(await listAssignments(ctx))
    expect(a['assignment-01']).toMatchObject({ extraction: 'done', title: 'AI-assignment-01' })
    expect(a['assignment-04']).toMatchObject({ extraction: 'failed', extractionError: 'DeepSeek 请求过于频繁' })
    await scheduleExtraction(ctx)
    expect(ds.state.calls).toHaveLength(7)

    // 换了 Key：之前的失败作废，自动重试
    failDir = ''
    setKey(ctx, 'sk-new')
    a = byDir(await listAssignments(ctx))
    expect(a['assignment-04'].extraction).toBe('pending')
    await scheduleExtraction(ctx)
    expect(ds.state.calls).toHaveLength(8)
    expect(byDir(await listAssignments(ctx))['assignment-04']).toMatchObject({ extraction: 'done', title: 'AI-assignment-04' })
    await scheduleExtraction(ctx)
  })
})

describe('refreshAll', () => {
  let root = ''
  afterEach(() => removeDir(root))

  const okSync = (calls: string[] = []) => async (_ctx: AppContext, courseId: string): Promise<SyncResult> => {
    calls.push(courseId)
    return { courseId, ok: true, newCommits: 0 }
  }

  it('没有课程时也会更新刷新状态', async () => {
    root = makeTempDir()
    const ctx = testContext(root, { now: fixedNow('2026-10-16T10:00:00+08:00') })
    expect(await refreshAll(ctx, okSync())).toEqual([])
    expect(ctx.runtime.refresh).toEqual({ running: false, lastAt: '2026-10-16T02:00:00.000Z', results: [] })
    expect(ctx.config.get().lastRefreshAt).toBe('2026-10-16T02:00:00.000Z')
    const states = ctx.events.filter((e) => e.type === 'refresh-state')
    expect(states.map((e) => e.type === 'refresh-state' && e.state.running)).toEqual([true, false])
  })

  it('串行同步每门课、合并重复调用、统计失败（冲突不算失败）', async () => {
    root = makeTempDir()
    const ctx: TestContext = testContext(root, { now: fixedNow('2026-10-16T10:00:00+08:00') })
    const course = (id: string): Course => ({
      id,
      name: id,
      originUrl: '',
      protocol: 'https',
      owner: 'o',
      repo: id,
      upstreamUrl: null,
      upstreamSource: null,
      branch: 'main',
      upstreamBranch: 'main',
      localPath: join(root, id),
      addedAt: ''
    })
    ctx.config.update((c) => {
      c.courses = [course('a'), course('b'), course('c')]
    })
    const calls: string[] = []
    const sync = async (_ctx: AppContext, courseId: string): Promise<SyncResult> => {
      calls.push(courseId)
      if (courseId === 'b') throw new Error('网络连接失败，请检查网络后重试')
      if (courseId === 'c') return { courseId, ok: false, newCommits: 0, conflict: { courseId, kind: 'merge', source: 'upstream', files: [] } }
      return { courseId, ok: true, newCommits: 2 }
    }
    const p1 = refreshAll(ctx, sync)
    const p2 = refreshAll(ctx, sync)
    expect(p2).toBe(p1)
    expect(ctx.runtime.refresh.running).toBe(true)
    const results = await p1
    expect(calls).toEqual(['a', 'b', 'c'])
    expect(results.map((r) => [r.courseId, r.ok, r.error])).toEqual([
      ['a', true, undefined],
      ['b', false, '网络连接失败，请检查网络后重试'],
      ['c', false, undefined]
    ])
    expect(ctx.runtime.refresh).toEqual({ running: false, lastAt: '2026-10-16T02:00:00.000Z', lastError: '1 门课同步失败', results })
    // 结束事件带上每门课的结果（启动时的自动刷新没有调用方，渲染进程靠它显示 notice / 冲突 / 失败）
    const last = ctx.events.filter((e) => e.type === 'refresh-state').at(-1)
    expect(last?.type === 'refresh-state' && last.state.results).toEqual(results)
    expect(await appApi(ctx).getRefreshState()).toMatchObject({ running: false, results })
    expect(ctx.events.filter((e) => e.type === 'assignments-changed').length).toBeGreaterThanOrEqual(3)
    const progress = ctx.events.flatMap((e) => (e.type === 'refresh-state' ? [e.state.progress ?? null] : []))
    expect(progress).toEqual([{ done: 0, total: 3 }, { done: 1, total: 3 }, { done: 2, total: 3 }, { done: 3, total: 3 }, null])
    // 结束后可以再次刷新
    const p3 = refreshAll(ctx, sync)
    expect(p3).not.toBe(p1)
    await p3
  })

  it('有 Key 时以并发 3 提取所有 pending（含隐藏的），失败下次重试', async () => {
    root = makeTempDir()
    const files = { ...DEFAULT_COURSE_FILES }
    for (const n of [3, 4, 5, 6]) files[`assignment-0${n}/README.md`] = `# 作业 ${n}\n`
    const fx = await createCourseFixture(root, files)
    let failDir = 'assignment-04'
    const ds = fakeDeepseek(async (dir) => {
      await new Promise((r) => setTimeout(r, 30))
      if (dir === failDir) return new Response('busy', { status: 429 })
      return { is_assignment: dir !== 'CODE', title: `AI-${dir}`, summary: null, requirements: [], deadline: null, deadline_text: null }
    })
    const ctx = testContext(root, { fetch: ds.fetch, now: fixedNow('2026-09-25T12:00:00+08:00') })
    await cloneFixtureCourse(ctx, fx, ID)
    setKey(ctx)

    const syncCalls: string[] = []
    await refreshAll(ctx, okSync(syncCalls))
    expect(syncCalls).toEqual([ID])
    expect(ds.state.calls.sort()).toEqual(['CODE', 'assignment-01', 'assignment-02', 'assignment-03', 'assignment-04', 'assignment-05', 'assignment-06'])
    expect(ds.state.maxInflight).toBe(3)
    let a = byDir(await listAssignments(ctx))
    expect(a['assignment-01']).toMatchObject({ extraction: 'done', title: 'AI-assignment-01', deadline: null, deadlineSource: null })
    expect(a.CODE).toMatchObject({ extraction: 'done', hidden: true })
    expect(a['assignment-04']).toMatchObject({ extraction: 'failed', extractionError: 'DeepSeek 请求过于频繁' })

    failDir = ''
    ds.state.calls = []
    await refreshAll(ctx, okSync())
    expect(ds.state.calls).toEqual(['assignment-04'])
    a = byDir(await listAssignments(ctx))
    expect(a['assignment-04']).toMatchObject({ extraction: 'done', title: 'AI-assignment-04' })
  })

  it('定时刷新（retryFailedExtractions: false）不重试提取失败的作业，新作业照常提取；手动刷新加入进行中的定时刷新时照常重试', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root, { ...DEFAULT_COURSE_FILES, 'assignment-03/README.md': '# 作业 3\n' })
    const ds = fakeDeepseek((dir) => {
      if (dir === 'assignment-02') return new Response('{"error":{"message":"Insufficient Balance"}}', { status: 402 })
      return { is_assignment: dir !== 'CODE', title: `AI-${dir}`, summary: null, requirements: [], deadline: null, deadline_text: null }
    })
    const ctx = testContext(root, { fetch: ds.fetch, now: fixedNow('2026-09-25T12:00:00+08:00') })
    await cloneFixtureCourse(ctx, fx, ID)
    setKey(ctx)
    await refreshAll(ctx, okSync())
    expect(ds.state.calls).toContain('assignment-02')
    expect(byDir(await listAssignments(ctx))['assignment-02']).toMatchObject({ extraction: 'failed' })

    // 定时刷新：失败的不再发给 AI；同步进来的新作业照常提取
    ds.state.calls = []
    const course = ctx.config.course(ID)!
    await fx.teacherCommit({ 'assignment-04/README.md': '# 作业 4\n' }, 'Publish 04', '2026-09-25T09:00:00+08:00')
    await git(course.localPath, ['fetch', 'upstream'])
    await git(course.localPath, ['merge', '--no-edit', 'upstream/main'])
    await refreshAll(ctx, okSync(), { retryFailedExtractions: false })
    expect(ds.state.calls).toEqual(['assignment-04'])
    expect(byDir(await listAssignments(ctx))['assignment-02']).toMatchObject({ extraction: 'failed' })
    await refreshAll(ctx, okSync(), { retryFailedExtractions: false })
    expect(ds.state.calls).toEqual(['assignment-04'])

    // 定时刷新进行中又点了「刷新」（或打开了窗口）：同一次刷新，失败的照常重试
    const timed = refreshAll(ctx, okSync(), { retryFailedExtractions: false })
    expect(refreshAll(ctx, okSync())).toBe(timed)
    await timed
    expect(ds.state.calls).toEqual(['assignment-04', 'assignment-02'])
  })

  it('定时刷新谨慎合并（cautiousMerge）；途中又来了一次普通刷新，剩下的课程照常合并', async () => {
    root = makeTempDir()
    const ctx = testContext(root)
    ctx.config.update((c) => {
      c.courses = [{ id: 'a' }, { id: 'b' }] as Course[]
    })
    const seen: [string, boolean | undefined, boolean][] = []
    const sync = async (_ctx: AppContext, courseId: string, opts?: { cautiousMerge?: boolean; deferMerge?(): boolean }): Promise<SyncResult> => {
      seen.push([courseId, opts?.cautiousMerge, !!opts?.deferMerge])
      // 真的同步会先等网络：这时这次刷新已经登记为进行中，新来的普通刷新加入它
      if (seen.length === 1) {
        await Promise.resolve()
        void refreshAll(ctx, sync)
      }
      return { courseId, ok: true, newCommits: 0 }
    }
    await refreshAll(ctx, sync, { cautiousMerge: true, deferMerge: () => false })
    expect(seen).toEqual([['a', true, true], ['b', false, false]])
  })
})

describe('app api', () => {
  let root = ''
  afterEach(() => removeDir(root))

  it('revealReposRoot：先建好目录再打开', async () => {
    root = makeTempDir()
    const opened: string[] = []
    const ctx = testContext(root)
    ctx.shell.openPath = async (p) => {
      opened.push(p)
    }
    expect(existsSync(ctx.paths.repos)).toBe(false)
    await appApi(ctx).revealReposRoot()
    expect(existsSync(ctx.paths.repos)).toBe(true)
    expect(opened).toEqual([ctx.paths.repos])
  })

  it('openExternal 只允许网页和邮件链接；getRefreshState', async () => {
    root = makeTempDir()
    const opened: string[] = []
    const ctx = testContext(root)
    ctx.shell.openExternal = async (url) => {
      opened.push(url)
    }
    const api = appApi(ctx)
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'hwfile://repo/c/a.md', 'http:foo', '//example.com', 42])
      await expect(api.openExternal(bad as string)).rejects.toThrow('只能打开网页或邮件链接')
    await api.openExternal('https://github.com/settings/tokens')
    await api.openExternal('http://example.com')
    await api.openExternal('mailto:t@example.com')
    expect(opened).toEqual(['https://github.com/settings/tokens', 'http://example.com/', 'mailto:t@example.com'])
    expect(await api.getRefreshState()).toEqual({ running: false, lastAt: null })
  })
})
