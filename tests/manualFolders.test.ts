// 手动添加的作业在课程作业库里的文件夹（#18）：文件夹名、第一次「打开」时建好（README、重名加 -2）、作业工作区里的作业信息和提交状态、
// 不算课程里的作业（看板上不多出一张卡片）、不能 AI 检查、改了课就不算了、删掉作业不删文件、热更新退回旧版本改过课
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MANUAL_NO_AI_CHECK, manualCards, manualFolderName, type ManualAssignment, type ManualAssignmentInput } from '@shared/manualAssignments'
import type { Course } from '@shared/types'
import { aiCheckPreview, runAiCheck } from '../src/main/core/aiCheck'
import { getAssignment, listAssignments, listManualFolders, reextractAssignment, setAssignmentOverride } from '../src/main/core/assignments'
import { UserError } from '../src/main/core/errors'
import {
  createManualAssignment,
  deleteManualAssignment,
  listManualAssignments,
  openManualFolder,
  setManualDone,
  updateManualAssignment
} from '../src/main/core/manualAssignments'
import { submit } from '../src/main/core/submit'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, writeLocal, type CourseFixture, type TestContext } from './helpers/fixtures'

/** 周一 9:00（本机时间）；每周四 21:00 截止的这一期 = 同一周的周四 */
const NOW = new Date(2026, 9, 26, 9)
const THURSDAY = new Date(2026, 9, 29, 21)
const STUDENT = { GIT_AUTHOR_NAME: 'Test Student', GIT_AUTHOR_EMAIL: 'student@example.com', GIT_COMMITTER_NAME: 'Test Student', GIT_COMMITTER_EMAIL: 'student@example.com' }

let root = ''
afterEach(() => removeDir(root))

async function setup(opts: { fetch?: typeof fetch } = {}): Promise<{ ctx: TestContext; course: Course; fx: CourseFixture }> {
  root = makeTempDir('manual-folder-')
  const fx = await createCourseFixture(root)
  const ctx = testContext(root, { now: () => NOW, fetch: opts.fetch })
  const course = await cloneFixtureCourse(ctx, fx)
  return { ctx, course, fx }
}

const weekly = (courseId: string | null, patch: Partial<ManualAssignmentInput> = {}): ManualAssignmentInput => ({
  title: '每周物理练习',
  note: '做完第 3 章习题',
  courseId,
  schedule: { kind: 'weekly', weekdays: [4], time: '21:00' },
  ...patch
})

describe('文件夹名', () => {
  it('去掉不能用的字符、开头的点和首尾空白，最多 80 个字；什么都不剩是空的', () => {
    expect(manualFolderName('  实验/报告: 第*1?次 "终稿" <a>|b\\c  ')).toBe('实验报告 第1次 终稿 abc')
    expect(manualFolderName('..隐藏的')).toBe('隐藏的')
    expect(manualFolderName(' . .git')).toBe('git')
    expect(manualFolderName('a\tb\nc')).toBe('abc')
    expect(manualFolderName('/:*?')).toBe('')
    expect(manualFolderName('作'.repeat(100))).toBe('作'.repeat(80))
    // 按字符截断，不把 emoji 截成半个
    expect(Array.from(manualFolderName('😀'.repeat(90)))).toHaveLength(80)
    expect(manualFolderName(`${'x'.repeat(79)} y`)).toBe('x'.repeat(79))
  })

  it('Windows 上不能用的名字（Git for Windows 也不让提交）：去掉结尾的点和空白，设备名后面加 -作业；处理过的再处理一遍不变', () => {
    expect(manualFolderName('Lab 3.')).toBe('Lab 3')
    expect(manualFolderName('期中复习... ')).toBe('期中复习')
    expect(manualFolderName(`${'x'.repeat(79)}.y`)).toBe('x'.repeat(79))
    expect(manualFolderName('CON')).toBe('CON-作业')
    expect(manualFolderName('nul')).toBe('nul-作业')
    expect(manualFolderName('aux.txt')).toBe('aux-作业.txt')
    expect(manualFolderName('Com1 .md')).toBe('Com1-作业 .md')
    expect(manualFolderName('lpt9.')).toBe('lpt9-作业')
    expect(manualFolderName('conin$')).toBe('conin$-作业')
    // 只是开头一样的不算
    for (const s of ['Console', 'CON 1', 'com10', 'auxiliary', 'nul-作业']) expect(manualFolderName(s)).toBe(s)
    for (const s of ['Lab 3.', 'CON', 'aux.txt', `${'x'.repeat(79)}.y`, `prn.${'长'.repeat(90)}`]) {
      const once = manualFolderName(s)
      expect(Array.from(once).length).toBeLessThanOrEqual(80)
      expect(manualFolderName(once)).toBe(once)
    }
  })

  it('新建、修改时记下填的名字（只在属于某门课时）；没填 = 打开时用作业名称', async () => {
    const { ctx, course } = await setup()
    expect(createManualAssignment(ctx, weekly(course.id)).folder).toBeUndefined()
    expect(createManualAssignment(ctx, weekly(course.id, { folder: ' 物理/周练 ' })).folder).toEqual({ courseId: course.id, dir: '物理周练', created: false })
    expect(createManualAssignment(ctx, weekly(null, { folder: '物理' })).folder).toBeUndefined()
    const m = createManualAssignment(ctx, weekly(course.id, { folder: '物理' }))
    expect(updateManualAssignment(ctx, m.id, weekly(course.id, { folder: '物理 2' })).folder?.dir).toBe('物理 2')
    // 没传：照原样；空的：不记（用作业名称）
    expect(updateManualAssignment(ctx, m.id, weekly(course.id)).folder?.dir).toBe('物理 2')
    expect(updateManualAssignment(ctx, m.id, weekly(course.id, { folder: '' })).folder).toBeUndefined()
  })
})

describe('打开：建好文件夹', () => {
  it('第一次打开：用作业名称建文件夹，里面放写着名称和说明的 README.md，记下来；通知界面', async () => {
    const { ctx, course } = await setup()
    const m = createManualAssignment(ctx, weekly(course.id))
    ctx.events.length = 0
    expect(await openManualFolder(ctx, m.id)).toEqual({ courseId: course.id, dir: '每周物理练习' })
    expect(readFileSync(join(course.localPath, '每周物理练习', 'README.md'), 'utf8')).toBe('# 每周物理练习\n\n做完第 3 章习题\n')
    expect(listManualAssignments(ctx)[0].folder).toEqual({ courseId: course.id, dir: '每周物理练习', created: true })
    expect(ctx.events.map((e) => e.type)).toEqual(expect.arrayContaining(['manual-assignments-changed', 'assignments-changed']))
    // 没有说明：README 只有标题
    const bare = createManualAssignment(ctx, weekly(course.id, { title: '口头报告', note: '' }))
    await openManualFolder(ctx, bare.id)
    expect(readFileSync(join(course.localPath, '口头报告', 'README.md'), 'utf8')).toBe('# 口头报告\n')
  })

  it('再打开还是同一个文件夹，不重写 README；被删掉了就重新建', async () => {
    const { ctx, course } = await setup()
    const m = createManualAssignment(ctx, weekly(course.id))
    const { dir } = await openManualFolder(ctx, m.id)
    const readme = join(course.localPath, dir, 'README.md')
    writeFileSync(readme, '# 我改过的\n')
    // 同时点两次
    const again = await Promise.all([openManualFolder(ctx, m.id), openManualFolder(ctx, m.id)])
    expect(again.map((r) => r.dir)).toEqual([dir, dir])
    expect(readFileSync(readme, 'utf8')).toBe('# 我改过的\n')
    removeDir(join(course.localPath, dir))
    expect((await openManualFolder(ctx, m.id)).dir).toBe(dir)
    expect(readFileSync(readme, 'utf8')).toBe('# 每周物理练习\n\n做完第 3 章习题\n')
  })

  it('重名加 -2、-3（不区分大小写）：老师的作业（包括还没合并进来的）、作业库（包括别的电脑推上去还没合并的）和本地已有的、别的手动作业的文件夹', async () => {
    const { ctx, course, fx } = await setup()
    const open = async (patch: Partial<ManualAssignmentInput>): Promise<string> => (await openManualFolder(ctx, createManualAssignment(ctx, weekly(course.id, patch)).id)).dir
    expect(await open({ title: 'assignment-01' })).toBe('assignment-01-2')
    expect(await open({ title: '另一个', folder: 'Assignment-01' })).toBe('Assignment-01-3')
    // 本地自己建的文件夹、仓库根目录的文件
    mkdirSync(join(course.localPath, '我的笔记'))
    expect(await open({ title: '我的笔记' })).toBe('我的笔记-2')
    expect(await open({ title: 'readme.MD' })).toBe('readme.MD-2')
    // 老师刚发布、还没合并到本地的
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3\n' }, 'Publish 03')
    await git(course.localPath, ['fetch', 'upstream'])
    expect(existsSync(join(course.localPath, 'assignment-03'))).toBe(false)
    expect(await open({ title: 'assignment-03' })).toBe('assignment-03-2')
    // 在别的电脑上推到作业库、这台电脑获取了还没合并的（不然下次同步两边的 README.md 冲突）
    await fx.remoteStudentCommit({ '实验报告/README.md': '# 实验报告\n' }, '别的电脑上建的')
    await git(course.localPath, ['fetch', 'origin'])
    expect(existsSync(join(course.localPath, '实验报告'))).toBe(false)
    expect(await open({ title: '实验报告' })).toBe('实验报告-2')
    // 别的手动作业的文件夹（被删掉了也不抢）
    const first = await open({ title: '周练' })
    removeDir(join(course.localPath, first))
    expect(await open({ title: '周练' })).toBe('周练-2')
    // 名称里全是不能用的字符
    expect(await open({ title: '???' })).toBe('我的作业')
    // 最长的名字加了 -2 也不超过 80 个字，下次读出来照样认
    mkdirSync(join(course.localPath, '长'.repeat(80)))
    expect(await open({ title: '长'.repeat(100) })).toBe(`${'长'.repeat(78)}-2`)
    expect(listManualAssignments(testContext(root, { now: () => NOW })).find((m) => m.title === '长'.repeat(100))?.folder).toEqual({
      courseId: course.id,
      dir: `${'长'.repeat(78)}-2`,
      created: true
    })
  })

  it('被作业库的 .gitignore 忽略的名字（放在里面的文件提交不了）也加 -2；怎么加都被忽略就说清楚', async () => {
    const { ctx, course } = await setup()
    writeFileSync(join(course.localPath, '.git', 'info', 'exclude'), 'data/\noutput*\n')
    const m = createManualAssignment(ctx, weekly(course.id, { title: 'data' }))
    expect((await openManualFolder(ctx, m.id)).dir).toBe('data-2')
    const out = createManualAssignment(ctx, weekly(course.id, { title: 'output' }))
    await expect(openManualFolder(ctx, out.id)).rejects.toThrow('作业库的 .gitignore 忽略了「output」这样的文件夹')
    expect(listManualAssignments(ctx).find((x) => x.id === out.id)?.folder).toBeUndefined()
    expect(existsSync(join(course.localPath, 'output'))).toBe(false)
  })

  it('建文件夹时（等 git 的这一会儿）别的修改都不丢：点完成、新建作业、改说明、别的课的作业也在建；改了课就不建', async () => {
    const { ctx, course } = await setup()
    const other = await cloneFixtureCourse(ctx, await createCourseFixture(join(root, 'b')), 'student__2026-OTHER')
    const a = createManualAssignment(ctx, weekly(course.id, { title: 'A' }))
    const b = createManualAssignment(ctx, weekly(course.id, { title: 'B' }))
    const c = createManualAssignment(ctx, weekly(other.id, { title: 'C' }))
    // git 慢（Windows 上常有一两百毫秒）：卡在 ls-tree，等测试放行
    const run = ctx.git.run.bind(ctx.git)
    const waiting: (() => void)[] = []
    let gated = true
    ctx.git.run = async (args, opts) => {
      if (gated && args[0] === 'ls-tree') await new Promise<void>((r) => waiting.push(r))
      return run(args, opts)
    }
    const until = async (n: number): Promise<void> => {
      while (waiting.length < n) await new Promise((r) => setTimeout(r, 5))
    }
    const release = (): void => {
      gated = false
      waiting.splice(0).forEach((r) => r())
    }
    const opening = [openManualFolder(ctx, a.id)]
    await until(1)
    opening.push(openManualFolder(ctx, c.id))
    await until(2)
    const cycle = manualCards(b, NOW)[0].cycle
    setManualDone(ctx, b.id, cycle, true)
    const d = createManualAssignment(ctx, weekly(course.id, { title: 'D' }))
    updateManualAssignment(ctx, a.id, weekly(course.id, { title: 'A', note: '改过的说明' }))
    release()
    expect((await Promise.all(opening)).map((r) => r.dir)).toEqual(['A', 'C'])
    for (const x of [ctx, testContext(root, { now: () => NOW })]) {
      const items = listManualAssignments(x)
      const byId = (id: string): ManualAssignment | undefined => items.find((i) => i.id === id)
      expect(byId(a.id)).toMatchObject({ note: '改过的说明', folder: { courseId: course.id, dir: 'A', created: true } })
      expect(byId(b.id)?.done[cycle]).toBeTruthy()
      expect(byId(c.id)?.folder).toEqual({ courseId: other.id, dir: 'C', created: true })
      expect(byId(d.id)).toBeDefined()
    }
    // README 按最新的写
    expect(readFileSync(join(course.localPath, 'A', 'README.md'), 'utf8')).toBe('# A\n\n改过的说明\n')

    // 等 git 的时候改成不属于任何课：不建，也不把课改回去
    gated = true
    const e = createManualAssignment(ctx, weekly(course.id, { title: 'E' }))
    const openingE = openManualFolder(ctx, e.id)
    await until(1)
    updateManualAssignment(ctx, e.id, weekly(null, { title: 'E' }))
    release()
    await expect(openingE).rejects.toThrow('这个作业刚改了属于哪门课')
    expect(listManualAssignments(ctx).find((i) => i.id === e.id)).toMatchObject({ courseId: null })
    expect(listManualAssignments(ctx).find((i) => i.id === e.id)?.folder).toBeUndefined()
    expect(existsSync(join(course.localPath, 'E'))).toBe(false)
  })

  it('建不了文件夹（作业库所在的地方不让写）：说清楚，技术细节放在详情里', async () => {
    const { ctx, course } = await setup()
    const m = createManualAssignment(ctx, weekly(course.id))
    chmodSync(course.localPath, 0o555)
    try {
      const err = await openManualFolder(ctx, m.id).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(UserError)
      expect((err as UserError).message).toBe('没能在作业库里建这个文件夹')
      expect((err as UserError).detail).toMatch(/EACCES|EPERM/)
    } finally {
      chmodSync(course.localPath, 0o755)
    }
    // 记下来了：下次打开照样是这个名字
    expect((await openManualFolder(ctx, m.id)).dir).toBe('每周物理练习')
    expect(existsSync(join(course.localPath, '每周物理练习', 'README.md'))).toBe(true)
  })

  it('不属于任何课、课已经移除、仓库还没下载到本地：说清楚', async () => {
    const { ctx, course } = await setup()
    await expect(openManualFolder(ctx, createManualAssignment(ctx, weekly(null)).id)).rejects.toThrow('这个作业不属于任何课')
    await expect(openManualFolder(ctx, 'm-none')).rejects.toThrow('找不到这个作业')
    const m = createManualAssignment(ctx, weekly(course.id))
    ctx.config.update((c) => {
      c.courses = c.courses.map((x) => ({ ...x, localPath: join(root, 'missing') }))
    })
    await expect(openManualFolder(ctx, m.id)).rejects.toThrow('还没有下载到本地')
    ctx.config.update((c) => {
      c.courses = []
    })
    await expect(openManualFolder(ctx, m.id)).rejects.toThrow('找不到该课程')
    expect(listManualAssignments(ctx).find((x) => x.id === m.id)?.folder).toBeUndefined()
  })
})

describe('作业工作区里的作业', () => {
  it('作业信息来自手动作业（截止时间是这一期的，不提取）；提交状态：没提交 → 提交了没推送 → 已提交 → 提交后有修改', async () => {
    const { ctx, course, fx } = await setup()
    const m = createManualAssignment(ctx, weekly(course.id))
    const { dir } = await openManualFolder(ctx, m.id)
    const key = `${course.id}/${dir}`
    let info = await getAssignment(ctx, key)
    expect(info).toMatchObject({
      key,
      courseId: course.id,
      dir,
      title: '每周物理练习',
      summary: '做完第 3 章习题',
      requirements: [],
      deadline: THURSDAY.toISOString(),
      deadlineSource: 'manual',
      extraction: 'skipped',
      hidden: false,
      manualId: m.id,
      status: 'editing',
      changedFiles: 1
    })
    expect(info?.time.ai).toBe('skipped')

    writeLocal(course, { [`${dir}/答案.md`]: '第一版\n' })
    await git(course.localPath, ['add', '-A'])
    await git(course.localPath, ['commit', '-m', '本地提交'], STUDENT)
    expect((await getAssignment(ctx, key))?.status).toBe('unpushed')

    // 提交面板的「提交并推送」：和老师的作业一样推到作业库
    writeLocal(course, { [`${dir}/答案.md`]: '第二版\n' })
    const r = await submit(ctx, course.id, { paths: [`${dir}/答案.md`], message: '交物理练习' })
    expect(r).toMatchObject({ committed: true, pushed: true })
    expect(await git(fx.originBare, ['show', `main:${dir}/答案.md`])).toBe('第二版\n')
    expect(await git(fx.originBare, ['show', `main:${dir}/README.md`])).toContain('# 每周物理练习')
    info = await getAssignment(ctx, key)
    expect(info?.status).toBe('submitted')
    expect(info?.lastSubmittedAt).not.toBeNull()
    expect((await listManualFolders(ctx)).map((a) => [a.manualId, a.status])).toEqual([[m.id, 'submitted']])

    writeLocal(course, { [`${dir}/答案.md`]: '第三版\n' })
    expect((await getAssignment(ctx, key))?.status).toBe('modified_after_submit')
  })

  it('不在课程的作业里（看板上不多一张卡片）；没有课程库的课（扫的是作业库）也一样', async () => {
    const { ctx, course } = await setup()
    const m = createManualAssignment(ctx, weekly(course.id))
    const { dir } = await openManualFolder(ctx, m.id)
    await submit(ctx, course.id, { paths: [`${dir}/README.md`], message: '建文件夹' })
    const dirs = async (): Promise<string[]> => (await listAssignments(ctx)).map((a) => a.dir).sort()
    expect(await dirs()).toEqual(['CODE', 'assignment-01', 'assignment-02'])

    ctx.config.update((c) => {
      c.courses = c.courses.map((x) => ({ ...x, upstreamUrl: null, upstreamSource: null }))
    })
    // 作业库（HEAD）里有这个文件夹了：照样不算课程里的作业
    expect(await git(course.localPath, ['ls-tree', '--name-only', 'HEAD'])).toContain(dir)
    expect(await dirs()).toEqual(['CODE', 'assignment-01', 'assignment-02'])
    expect((await getAssignment(ctx, `${course.id}/${dir}`))?.manualId).toBe(m.id)
    expect((await listManualFolders(ctx)).map((a) => a.dir)).toEqual([dir])
    // 删掉这个手动作业：文件夹留着，变回作业库里的普通文件夹
    deleteManualAssignment(ctx, m.id)
    expect(existsSync(join(course.localPath, dir, 'README.md'))).toBe(true)
    expect(await dirs()).toEqual(['CODE', 'assignment-01', 'assignment-02', dir].sort())
    expect(await listManualFolders(ctx)).toEqual([])
  })

  it('老师后来也发了同名的文件夹：那是老师的作业', async () => {
    const { ctx, course, fx } = await setup()
    const m = createManualAssignment(ctx, weekly(course.id, { title: 'lab' }))
    const { dir } = await openManualFolder(ctx, m.id)
    await fx.teacherCommit({ 'lab/README.md': '# 老师的实验\n' }, 'Publish lab')
    await git(course.localPath, ['fetch', 'upstream'])
    expect((await getAssignment(ctx, `${course.id}/${dir}`))?.manualId).toBeUndefined()
    expect((await listAssignments(ctx)).some((a) => a.dir === 'lab')).toBe(true)
    expect(await listManualFolders(ctx)).toEqual([])
  })

  it('不能 AI 检查、重新提取、改截止时间（说清楚是你自己添加的作业）；不发任何请求', async () => {
    const calls: string[] = []
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url))
      return new Response('{}', { status: 500 })
    }) as typeof fetch
    const { ctx, course } = await setup({ fetch: fetchImpl })
    ctx.config.update((c) => {
      c.deepseek.apiKeyEnc = ctx.secrets.encrypt('sk-test')
    })
    const { dir } = await openManualFolder(ctx, createManualAssignment(ctx, weekly(course.id)).id)
    writeLocal(course, { [`${dir}/答案.md`]: '答案\n' })
    const key = `${course.id}/${dir}`
    await expect(aiCheckPreview(ctx, key)).rejects.toThrow(MANUAL_NO_AI_CHECK)
    await expect(runAiCheck(ctx, key, { consent: true })).rejects.toThrow(MANUAL_NO_AI_CHECK)
    await expect(reextractAssignment(ctx, key)).rejects.toThrow('这是你自己添加的作业')
    await expect(setAssignmentOverride(ctx, key, { deadline: null })).rejects.toThrow('这是你自己添加的作业')
    expect(calls).toEqual([])
    expect(ctx.config.get().overrides[key]).toBeUndefined()
  })
})

describe('改了课、删掉、热更新退回旧版本', () => {
  it('改了课：不算原来的文件夹了（留在原来的作业库里）；建好了的不改名', async () => {
    const { ctx, course } = await setup()
    const other = await cloneFixtureCourse(ctx, await createCourseFixture(join(root, 'b')), 'student__2026-OTHER')
    const m = createManualAssignment(ctx, weekly(course.id))
    const { dir } = await openManualFolder(ctx, m.id)
    // 同一门课：填的名字不管用了
    expect(updateManualAssignment(ctx, m.id, weekly(course.id, { folder: '新名字' })).folder).toEqual({ courseId: course.id, dir, created: true })
    const moved = updateManualAssignment(ctx, m.id, weekly(other.id, { folder: '物理' }))
    expect(moved.folder).toEqual({ courseId: other.id, dir: '物理', created: false })
    expect(existsSync(join(course.localPath, dir, 'README.md'))).toBe(true)
    expect(await getAssignment(ctx, `${course.id}/${dir}`)).toBeNull()
    expect((await openManualFolder(ctx, m.id)).dir).toBe('物理')
    expect(existsSync(join(other.localPath, '物理', 'README.md'))).toBe(true)
    // 不属于任何课了
    expect(updateManualAssignment(ctx, m.id, weekly(null)).folder).toBeUndefined()
    expect(existsSync(join(other.localPath, '物理', 'README.md'))).toBe(true)
  })

  it('旧版本里改了课（文件夹原样留着、记的还是原来的课）：不算了；以后的版本在文件夹里加的字段留着', async () => {
    const { ctx, course } = await setup()
    const other = await cloneFixtureCourse(ctx, await createCourseFixture(join(root, 'b')), 'student__2026-OTHER')
    const m = createManualAssignment(ctx, weekly(course.id))
    await openManualFolder(ctx, m.id)
    const keep = createManualAssignment(ctx, weekly(course.id, { title: '另一个' }))
    await openManualFolder(ctx, keep.id)
    const file = join(ctx.paths.userData, 'manual-assignments.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    // 旧版本的修改是 { ...cur, ...填的内容 }：folder 原样留着，courseId 换了
    raw.items = raw.items.map((i: { id: string; folder: Record<string, unknown> }) =>
      i.id === m.id ? { ...i, courseId: other.id } : { ...i, folder: { ...i.folder, future: 1 } }
    )
    writeFileSync(file, JSON.stringify(raw))
    const a = testContext(root, { now: () => NOW })
    const items = listManualAssignments(a)
    expect(items.find((i) => i.id === m.id)?.folder).toBeUndefined()
    expect(items.find((i) => i.id === keep.id)?.folder).toEqual({ courseId: course.id, dir: '另一个', created: true, future: 1 })
    expect(await listManualFolders(a)).toHaveLength(1)
  })
})
