// AI 工具能做的事（main/core/agentOps.ts）：只认 allowlist 里的、参数按 schema 检查、路径不出作业文件夹（..、绝对路径、符号链接、.git）、
// 写文件记进文件栏的撤销历史（⌘Z）、编辑器里没保存的不碰、提交推到（本地的）作业库、刷新、备忘和手动作业；回复里没有 Token / Key
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentError, type AgentAssignment, type AgentAssignmentDetail, type AgentFileContent, type AgentFileList, type AgentManual, type AgentMemo, type AgentRefreshResult, type AgentSubmitResult } from '@shared/agent'
import { AGENT_TOOLS } from '@shared/agentTools'
import type { Course } from '@shared/types'
import { agentRedactor, agentTime, createAgentHandler, courseCode } from '../src/main/core/agentOps'
import { createAgentServer } from '../src/main/core/agentServer'
import { withWorktreeLock } from '../src/main/core/context'
import { peek, redo, undo } from '../src/main/core/fileHistory'
import { openManualFolder } from '../src/main/core/manualAssignments'
import { restoreMemo } from '../src/main/core/memos'
import { AgentClient } from '../src/agent/client'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, type CourseFixture, type TestContext } from './helpers/fixtures'
import { mkdtempSync } from 'node:fs'

const A = 'assignment-01'
let root: string
let fx: CourseFixture
let ctx: TestContext
let course: Course
let dirty: string[]
/** 应用的窗口看不看得到 */
let shown: boolean
let handle: (op: string, args?: unknown) => Promise<unknown>

beforeEach(async () => {
  root = makeTempDir('agent-ops-')
  fx = await createCourseFixture(root)
  ctx = testContext(root)
  course = await cloneFixtureCourse(ctx, fx)
  dirty = []
  shown = true
  const h = createAgentHandler(ctx, { unsavedFiles: (id) => (id === course.id ? dirty : []), windowShown: () => shown, version: '0.0.0-test' })
  handle = (op, args = {}) => h(op, args)
})
afterEach(() => removeDir(root))

const local = (rel: string): string => join(course.localPath, A, rel)
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
  } catch (err) {
    return err instanceof AgentError ? err.code : `other:${(err as Error).message}`
  }
  return 'ok'
}
const messageOf = async (p: Promise<unknown>): Promise<string> => p.then(() => '', (err: Error) => err.message)

describe('allowlist 和参数', () => {
  it('只做表里的操作：不认识的（包括原型上的名字）一律 unknown_op；ping 回版本', async () => {
    for (const op of ['nope', '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'files.write', 'app.refreshAll', 'settings.get']) expect(await codeOf(handle(op))).toBe('unknown_op')
    expect(await handle('ping')).toEqual({ app: 'SpringSense Homework', version: '0.0.0-test', protocol: 1 })
  })

  it('参数按 schema 检查：缺的、多的、类型不对、太长的都是 invalid_args', async () => {
    expect(await codeOf(handle('get_assignment', {}))).toBe('invalid_args')
    expect(await messageOf(handle('get_assignment', {}))).toBe('缺少参数「assignment」')
    expect(await codeOf(handle('get_assignment', { assignment: 'TEST/assignment-01', extra: 1 }))).toBe('invalid_args')
    expect(await codeOf(handle('get_assignment', { assignment: 1 }))).toBe('invalid_args')
    expect(await codeOf(handle('list_assignments', { include_history: 'yes' }))).toBe('invalid_args')
    expect(await codeOf(handle('add_memo', { title: 'x'.repeat(201) }))).toBe('invalid_args')
    expect(await codeOf(handle('add_manual_assignment', { title: 'x', weekdays: [7], time: '21:00' }))).toBe('invalid_args')
    expect(await codeOf(handle('add_manual_assignment', { title: 'x', weekdays: [1], time: '25:00' }))).toBe('invalid_args')
    expect(await codeOf(handle('list_courses', 'x'))).toBe('invalid_args')
  })

  it('每个工具都有处理：表里的名字和 handler 对得上', async () => {
    for (const t of AGENT_TOOLS) expect(await codeOf(handle(t.name, { __never__: 1 }))).toBe('invalid_args')
  })
})

describe('查看', () => {
  it('课程、作业（默认只有进行中的、不含隐藏的）、作业说明、文件', async () => {
    const courses = (await handle('list_courses')) as { code: string; repo: string; state: string }[]
    expect(courses).toEqual([expect.objectContaining({ code: 'TEST', id: course.id, repo: 'student/2026-TEST', state: 'ok', localPath: course.localPath })])
    const list = (await handle('list_assignments')) as AgentAssignment[]
    expect(list.map((a) => a.name).sort()).toEqual(['TEST/assignment-01', 'TEST/assignment-02'])
    expect(list[0]).toMatchObject({ course: 'TEST', status: 'not_submitted', submitted: false, category: 'ongoing', manual: false })
    expect(await codeOf(handle('list_assignments', { course: 'NOPE' }))).toBe('not_found')
    expect(((await handle('list_assignments', { course: '2026-TEST' })) as unknown[]).length).toBe(2)

    const show = (await handle('get_assignment', { assignment: 'TEST/assignment-01' })) as AgentAssignmentDetail
    expect(show.readme).toContain('截止时间：2026 年 9 月 29 日')
    // 相对作业文件夹（read_file 直接能用）
    expect(show.readmePath).toBe('README.md')
    expect(show.readmeTruncated).toBe(false)
    expect(((await handle('read_file', { assignment: A, path: show.readmePath! })) as { content: string }).content).toContain('截止时间')
    expect(show.deadline).toBe('2026-09-29T21:00:00+08:00')
    expect(show.deadlineSource).toBe('readme')
    expect(show.localFolder).toBe(join(course.localPath, A))

    writeFileSync(local('答案.md'), '# 答案\n')
    mkdirSync(local('src'))
    writeFileSync(local('src/main.py'), 'print(1)\n')
    const files = (await handle('list_files', { assignment: A })) as AgentFileList
    expect(files.files).toEqual(
      expect.arrayContaining([
        { path: 'README.md', size: expect.any(Number) },
        { path: '答案.md', size: 9, gitStatus: 'untracked' },
        { path: 'src/main.py', size: 9, gitStatus: 'untracked' }
      ])
    )
    const read = (await handle('read_file', { assignment: A, path: '答案.md' })) as AgentFileContent
    expect(read).toEqual({ assignment: 'TEST/assignment-01', path: '答案.md', kind: 'text', content: '# 答案\n', size: 9, offset: 0, truncated: false })
  })

  it('作业怎么叫：课程代号/文件夹、id、作业库名/文件夹、唯一的文件夹名或标题；找不到时列出能用的', async () => {
    for (const ref of [`TEST/${A}`, `${course.id}/${A}`, `2026-TEST/${A}`, A, 'test/ASSIGNMENT-01', '作业 1'])
      expect(((await handle('get_assignment', { assignment: ref })) as AgentAssignment).name).toBe(`TEST/${A}`)
    const msg = await messageOf(handle('get_assignment', { assignment: 'assignment-99' }))
    expect(msg).toMatch(/找不到作业「assignment-99」。可以用的有：.*TEST\/assignment-01/)
  })

  it('两门课有同名的文件夹：只写文件夹名时说不止一个（连 id 一起列出来）', async () => {
    const fx2 = await createCourseFixture(join(root, 'second'))
    await cloneFixtureCourse(ctx, fx2, 'student__2026-OTHER')
    expect(await codeOf(handle('get_assignment', { assignment: A }))).toBe('ambiguous')
    expect(await messageOf(handle('get_assignment', { assignment: A }))).toContain(`OTHER/assignment-01（id student__2026-OTHER/${A}）`)
    expect(((await handle('get_assignment', { assignment: `OTHER/${A}` })) as AgentAssignment).id).toBe(`student__2026-OTHER/${A}`)
  })

  it('两门课的代号一样（2025-TEST 和 2026-TEST）：作业的名字用作业库名区分，每个名字都只指一个、都能用', async () => {
    const fx2 = await createCourseFixture(join(root, 'second'))
    await cloneFixtureCourse(ctx, fx2, 'student__2025-TEST')
    ctx.config.update((c) => {
      c.courses.find((x) => x.id === 'student__2025-TEST')!.repo = '2025-TEST'
    })
    const names = ((await handle('list_assignments')) as AgentAssignment[]).map((a) => a.name)
    expect(names).toEqual(expect.arrayContaining([`2026-TEST/${A}`, `2025-TEST/${A}`]))
    expect(new Set(names).size).toBe(names.length)
    expect(((await handle('list_courses')) as { code: string }[]).map((c) => c.code).sort()).toEqual(['2025-TEST', '2026-TEST'])
    for (const name of names) expect(((await handle('get_assignment', { assignment: name })) as AgentAssignment).name).toBe(name)
    // 只写代号：两门都是，说不止一个，给 id
    expect(await messageOf(handle('get_assignment', { assignment: `TEST/${A}` }))).toMatch(/不止一个作业.*id student__2025-TEST\/assignment-01/)
  })

  it('作业按截止时间排：建好了文件夹的手动作业也排在对的位置（不是都在最后）', async () => {
    const m = (await handle('add_manual_assignment', { title: '早交的', course: 'TEST', deadline: '2026-01-01T21:00:00+08:00' })) as AgentManual
    await openManualFolder(ctx, m.id)
    const list = (await handle('list_assignments', { include_history: true })) as AgentAssignment[]
    expect(list[0]).toMatchObject({ folder: '早交的', manual: true })
    const ongoing = list.filter((a) => a.category === 'ongoing' && a.deadline).map((a) => Date.parse(a.deadline!))
    expect(ongoing).toEqual([...ongoing].sort((a, b) => a - b))
  })

  it('文件多：list_files 一次列 300 个（AI 工具一次收不了太多），total 是一共多少个，offset = nextOffset 接着列；limit 最多 2000', async () => {
    mkdirSync(local('data'))
    for (let i = 0; i < 400; i++) writeFileSync(local(`data/${String(i).padStart(3, '0')}.csv`), 'x')
    const first = (await handle('list_files', { assignment: A })) as AgentFileList
    expect(first.files).toHaveLength(300)
    expect(first).toMatchObject({ total: 401, truncated: true, nextOffset: 300 })
    const rest = (await handle('list_files', { assignment: A, offset: first.nextOffset })) as AgentFileList
    expect(rest).toMatchObject({ total: 401, truncated: false })
    expect(rest.nextOffset).toBeUndefined()
    expect(new Set([...first.files, ...rest.files].map((f) => f.path)).size).toBe(401)
    expect(((await handle('list_files', { assignment: A, limit: 2000 })) as AgentFileList).files).toHaveLength(401)
    expect(await codeOf(handle('list_files', { assignment: A, limit: 2001 }))).toBe('invalid_args')
    expect(await codeOf(handle('list_files', { assignment: A, limit: 0 }))).toBe('invalid_args')
  })

  it('作业说明太长：截到 12000 个字、readmeTruncated，用 read_file 读 readmePath（分两次）是全文', async () => {
    await fx.teacherCommit({ 'assignment-03/README.md': `# 作业 3\n\n${'很长的说明。'.repeat(3000)}\n最后：交到 answer.md\n` }, '发布作业 3')
    await handle('refresh_courses')
    const show = (await handle('get_assignment', { assignment: 'TEST/assignment-03' })) as AgentAssignmentDetail
    expect(show).toMatchObject({ readmeTruncated: true, readmePath: 'README.md' })
    expect(show.readme).not.toContain('交到 answer.md')
    type Text = Extract<AgentFileContent, { kind: 'text' }>
    const p1 = (await handle('read_file', { assignment: 'TEST/assignment-03', path: show.readmePath! })) as Text
    const p2 = (await handle('read_file', { assignment: 'TEST/assignment-03', path: show.readmePath!, offset: p1.nextOffset })) as Text
    expect(p2.truncated).toBe(false)
    expect(p1.content + p2.content).toContain('交到 answer.md')
  })

  it('读：长文件分几次读（默认一次 40 KB，AI 工具一次收不了太多），offset = nextOffset 接着读；不截半个字；max_bytes 最多 1 MB；二进制只给大小', async () => {
    const text = `${'字'.repeat(400_000)}a😀${'b'.repeat(100)}`
    writeFileSync(local('big.txt'), text)
    type Text = Extract<AgentFileContent, { kind: 'text' }>
    const first = (await handle('read_file', { assignment: A, path: 'big.txt' })) as Text
    expect(first).toMatchObject({ offset: 0, truncated: true, size: Buffer.byteLength(text) })
    expect(Buffer.byteLength(first.content)).toBeLessThanOrEqual(40 * 1024)
    expect(Buffer.byteLength(first.content)).toBeGreaterThan(40 * 1024 - 4)
    expect(first.content).not.toContain('\uFFFD')
    expect(first.nextOffset).toBe(Buffer.byteLength(first.content))
    // 一直读到最后：拼起来就是整个文件
    let all = first.content
    let next = first.nextOffset
    let parts = 1
    while (next !== undefined) {
      const part = (await handle('read_file', { assignment: A, path: 'big.txt', offset: next, max_bytes: 300_000 })) as Text
      expect(part.offset).toBe(next)
      expect(part.content).not.toContain('\uFFFD')
      all += part.content
      next = part.nextOffset
      parts++
    }
    expect(all).toBe(text)
    expect(parts).toBe(5)
    // 一次最多 1 MB（命令行用这个）
    const max = (await handle('read_file', { assignment: A, path: 'big.txt', max_bytes: 1024 * 1024 })) as Text
    expect(Buffer.byteLength(max.content)).toBeGreaterThan(1024 * 1024 - 4)
    expect(max.truncated).toBe(true)
    expect(await codeOf(handle('read_file', { assignment: A, path: 'big.txt', max_bytes: 1024 * 1024 + 1 }))).toBe('invalid_args')
    expect(await codeOf(handle('read_file', { assignment: A, path: 'big.txt', offset: -1 }))).toBe('invalid_args')
    expect(await codeOf(handle('read_file', { assignment: A, path: 'big.txt', offset: 1.5 }))).toBe('invalid_args')
    // offset 在一个字的中间（AI 自己算错了）：从下一个字开始，offset 说从哪开始的
    const mid = (await handle('read_file', { assignment: A, path: 'big.txt', offset: 1 })) as Text
    expect(mid).toMatchObject({ offset: 3 })
    expect(mid.content.startsWith('字')).toBe(true)
    // 最后：没有了；超过文件大小：说文件多大
    expect(await handle('read_file', { assignment: A, path: 'big.txt', offset: first.size })).toMatchObject({ content: '', offset: first.size, truncated: false })
    expect(await messageOf(handle('read_file', { assignment: A, path: 'big.txt', offset: first.size + 1 }))).toContain(`${first.size} 字节`)
    // 截在一个 4 字节的字（😀）中间：这次不要它，下次从它开始
    writeFileSync(local('emoji.txt'), `${'a'.repeat(1022)}😀b`)
    const e1 = (await handle('read_file', { assignment: A, path: 'emoji.txt', max_bytes: 1024 })) as Text
    expect(e1).toMatchObject({ content: 'a'.repeat(1022), truncated: true, nextOffset: 1022 })
    expect(await handle('read_file', { assignment: A, path: 'emoji.txt', offset: 1022, max_bytes: 1024 })).toMatchObject({ content: '😀b', truncated: false })
    expect(await codeOf(handle('read_file', { assignment: A, path: 'emoji.txt', max_bytes: 100 }))).toBe('invalid_args')
    writeFileSync(local('a.png'), Buffer.from([0x89, 0x50, 0, 0, 1]))
    expect(await handle('read_file', { assignment: A, path: 'a.png' })).toEqual({ assignment: 'TEST/assignment-01', path: 'a.png', kind: 'binary', size: 5 })
    // 是不是二进制按整个文件的开头看：从中间读（那一段里没有 0）也是二进制
    writeFileSync(local('b.pdf'), Buffer.concat([Buffer.from([0x25, 0x50, 0, 0]), Buffer.alloc(2000, 0x41)]))
    expect(await handle('read_file', { assignment: A, path: 'b.pdf', offset: 100 })).toEqual({ assignment: 'TEST/assignment-01', path: 'b.pdf', kind: 'binary', size: 2004 })
    expect(await codeOf(handle('read_file', { assignment: A, path: 'none.md' }))).toBe('not_found')
  })
})

describe('路径不出作业文件夹', () => {
  it('..、绝对路径、反斜杠、.git、文件夹本身都不行', async () => {
    for (const path of ['../README.md', 'a/../../README.md', '/etc/passwd', 'C:\\x', 'a\\b', '.git/config', 'x/.GIT/y', '.', './'])
      for (const op of ['read_file', 'write_file', 'delete_file'])
        expect(await codeOf(handle(op, { assignment: A, path, ...(op === 'write_file' ? { content: 'x' } : {}) }))).toBe('invalid_args')
  })

  it('符号链接：经过它读到外面、写到外面、写到别的作业都不行', async () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync(outside, local('out'))
    symlinkSync(join(outside, 'secret.txt'), local('link.txt'))
    symlinkSync(join(course.localPath, 'assignment-02'), local('other'))
    expect(await codeOf(handle('read_file', { assignment: A, path: 'out/secret.txt' }))).toBe('failed')
    expect(await codeOf(handle('read_file', { assignment: A, path: 'link.txt' }))).toBe('failed')
    expect(await codeOf(handle('read_file', { assignment: A, path: 'other/README.md' }))).toBe('failed')
    expect(await codeOf(handle('write_file', { assignment: A, path: 'out/new.txt', content: 'x' }))).toBe('failed')
    expect(await codeOf(handle('write_file', { assignment: A, path: 'link.txt', content: 'x' }))).toBe('failed')
    expect(await codeOf(handle('write_file', { assignment: A, path: 'other/README.md', content: 'x' }))).toBe('failed')
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('secret')
    expect(existsSync(join(outside, 'new.txt'))).toBe(false)
    expect(readFileSync(join(course.localPath, 'assignment-02/README.md'), 'utf8')).toContain('作业 2')
  })

  it('写的内容最多 2 MB', async () => {
    expect(await codeOf(handle('write_file', { assignment: A, path: 'x.md', content: '字'.repeat(700_000) }))).toBe('invalid_args')
  })
})

describe('写文件、删除：记进文件栏的撤销历史', () => {
  it('新建：文件写好（上级文件夹一起建），撤销历史里是「新建」，⌘Z 拿走、⇧⌘Z 放回；界面上提示', async () => {
    const r = await handle('write_file', { assignment: A, path: 'notes/答案.md', content: '# 1\n' })
    expect(r).toEqual({ assignment: 'TEST/assignment-01', path: 'notes/答案.md', created: true, bytes: 4 })
    expect(readFileSync(local('notes/答案.md'), 'utf8')).toBe('# 1\n')
    const step = peek(ctx, course.id, A).undo!
    expect(step).toMatchObject({ kind: 'create', names: ['答案.md'], holding: [`${A}/notes/答案.md`] })
    expect(ctx.events).toContainEqual({ type: 'agent-activity', text: 'AI 工具新建了「答案.md」（assignment-01），在文件栏里按 ⌘Z 可以撤销', tone: 'success', open: { courseId: course.id, dir: A } })
    await undo(ctx, course.id, A, step.id)
    expect(existsSync(local('notes/答案.md'))).toBe(false)
    await redo(ctx, course.id, A, peek(ctx, course.id, A).redo!.id)
    expect(readFileSync(local('notes/答案.md'), 'utf8')).toBe('# 1\n')
  })

  it('改已有的：换成新的（权限照旧），撤销历史里是「修改」，⌘Z 换回原来的、⇧⌘Z 再换成新的', async () => {
    writeFileSync(local('run.sh'), 'echo old\n')
    chmodSync(local('run.sh'), 0o755)
    const r = await handle('write_file', { assignment: A, path: 'run.sh', content: 'echo new\n' })
    expect(r).toMatchObject({ created: false })
    expect(readFileSync(local('run.sh'), 'utf8')).toBe('echo new\n')
    expect(statSync(local('run.sh')).mode & 0o777).toBe(0o755)
    const step = peek(ctx, course.id, A).undo!
    expect(step).toMatchObject({ kind: 'edit', names: ['run.sh'] })
    const back = await undo(ctx, course.id, A, step.id)
    expect(back).toMatchObject({ kind: 'edit', removed: [`${A}/run.sh`], restored: [`${A}/run.sh`], failed: [] })
    expect(readFileSync(local('run.sh'), 'utf8')).toBe('echo old\n')
    await redo(ctx, course.id, A, peek(ctx, course.id, A).redo!.id)
    expect(readFileSync(local('run.sh'), 'utf8')).toBe('echo new\n')
  })

  it('编辑器里没保存的文件（或文件夹里有没保存的）：不写、不删，说清楚原因', async () => {
    writeFileSync(local('答案.md'), 'disk\n')
    dirty = [`${A}/答案.md`]
    expect(await codeOf(handle('write_file', { assignment: A, path: '答案.md', content: 'ai\n' }))).toBe('unsaved')
    expect(await messageOf(handle('write_file', { assignment: A, path: '答案.md', content: 'ai\n' }))).toMatch(/「答案.md」在 SpringSense Homework 的编辑器里还有没保存的修改，没有改它。请先在应用里保存（⌘S）/)
    expect(readFileSync(local('答案.md'), 'utf8')).toBe('disk\n')
    expect(await codeOf(handle('delete_file', { assignment: A, path: '答案.md' }))).toBe('unsaved')
    mkdirSync(local('sub'))
    writeFileSync(local('sub/x.md'), 'x')
    dirty = [`${A}/sub/x.md`]
    expect(await codeOf(handle('delete_file', { assignment: A, path: 'sub' }))).toBe('unsaved')
    expect(existsSync(local('sub/x.md'))).toBe(true)
    // 别的文件不受影响
    expect(await codeOf(handle('write_file', { assignment: A, path: 'other.md', content: 'ok' }))).toBe('ok')
  })

  it('没保存的文件：路径不分大小写、不分 Unicode 写法（macOS 的磁盘上 Answer.md 就是 answer.md）', async () => {
    writeFileSync(local('answer.md'), 'disk\n')
    dirty = [`${A}/answer.md`]
    expect(await codeOf(handle('write_file', { assignment: A, path: 'Answer.md', content: 'ai\n' }))).toBe('unsaved')
    expect(await codeOf(handle('delete_file', { assignment: A, path: 'ANSWER.md' }))).toBe('unsaved')
    expect(readFileSync(local('answer.md'), 'utf8')).toBe('disk\n')
    // é：编辑器报上来的是分开写的（e + ◌́），AI 给的是一个字
    writeFileSync(local('caf\u00e9.md'), 'disk\n')
    dirty = [`${A}/cafe\u0301.md`]
    expect(await codeOf(handle('write_file', { assignment: A, path: 'caf\u00e9.md', content: 'ai\n' }))).toBe('unsaved')
  })

  it('等工作区锁（刷新、同步）的时候学生开始改这个文件了：拿到锁后再查一次，不写、不删', async () => {
    writeFileSync(local('答案.md'), 'disk\n')
    // 数一数查了几次：两个操作开头那次都查过了（那时还没有没保存的）再让学生开始改
    let checks = 0
    const h = createAgentHandler(ctx, {
      unsavedFiles: () => {
        checks++
        return dirty
      },
      windowShown: () => true,
      version: 't'
    })
    let release!: () => void
    const busy = withWorktreeLock(ctx, course.id, () => new Promise<void>((r) => (release = r)))
    const write = codeOf(h('write_file', { assignment: A, path: '答案.md', content: 'ai\n' }))
    const del = codeOf(h('delete_file', { assignment: A, path: '答案.md' }))
    await expect.poll(() => checks, { timeout: 10_000 }).toBe(2)
    dirty = [`${A}/答案.md`]
    release()
    await busy
    expect(await write).toBe('unsaved')
    expect(await del).toBe('unsaved')
    expect(readFileSync(local('答案.md'), 'utf8')).toBe('disk\n')
  })

  it('删除：先放着，⌘Z 放回来；没有的说找不到', async () => {
    writeFileSync(local('草稿.md'), 'draft')
    expect(await handle('delete_file', { assignment: A, path: '草稿.md' })).toEqual({ assignment: 'TEST/assignment-01', path: '草稿.md' })
    expect(existsSync(local('草稿.md'))).toBe(false)
    const step = peek(ctx, course.id, A).undo!
    expect(step.kind).toBe('delete')
    await undo(ctx, course.id, A, step.id)
    expect(readFileSync(local('草稿.md'), 'utf8')).toBe('draft')
    expect(await codeOf(handle('delete_file', { assignment: A, path: 'none.md' }))).toBe('not_found')
  })
})

describe('提交、刷新', () => {
  it('提交：作业文件夹里的改动 commit + push 到作业库（本地的裸仓库），默认的提交说明和提交面板一样；界面上提示', async () => {
    await handle('write_file', { assignment: A, path: '答案.md', content: '# 答案\n' })
    writeFileSync(local('b.md'), 'b')
    writeFileSync(join(course.localPath, 'README.md'), 'outside change')
    const r = (await handle('submit_assignment', { assignment: A })) as AgentSubmitResult
    expect(r).toMatchObject({ assignment: 'TEST/assignment-01', committed: true, pushed: true, conflict: false, message: '提交 assignment-01：新增 2 个文件' })
    expect(r.files.sort()).toEqual([`${A}/b.md`, `${A}/答案.md`])
    const remote = await git(fx.originBare, ['log', '-1', '--format=%s', '--name-only', 'main'])
    expect(remote).toContain('提交 assignment-01：新增 2 个文件')
    expect(remote).toContain(`${A}/答案.md`)
    // 作业文件夹外的不提交
    expect(remote).not.toContain('README.md\n')
    expect(ctx.events).toContainEqual(expect.objectContaining({ type: 'agent-activity', text: 'AI 工具提交了 assignment-01（2 个文件）', tone: 'success' }))
    // 交了之后就是已提交、在历史作业里
    expect(((await handle('list_assignments', { include_history: true })) as AgentAssignment[]).find((a) => a.folder === A)).toMatchObject({ status: 'submitted', submitted: true, category: 'history' })
    expect(await codeOf(handle('submit_assignment', { assignment: A }))).toBe('failed')
    expect(await messageOf(handle('submit_assignment', { assignment: A }))).toContain('没有要提交的改动')
    // 窗口看得到：不发系统通知
    expect(ctx.notifications).toEqual([])
  })

  it('提交了没推送上去：再提交一次就是重试推送（和「重试推送」一样），推上去了老师才看得到', async () => {
    writeFileSync(local('a.md'), 'a')
    await git(course.localPath, ['remote', 'set-url', 'origin', join(root, 'gone.git')])
    const failed = (await handle('submit_assignment', { assignment: A })) as AgentSubmitResult
    expect(failed).toMatchObject({ committed: true, pushed: false, pushError: expect.any(String) })
    expect(ctx.events).toContainEqual(expect.objectContaining({ type: 'agent-activity', tone: 'warning', important: true }))
    expect(((await handle('list_assignments', { include_history: true })) as AgentAssignment[]).find((a) => a.folder === A)?.status).toBe('unpushed')
    await git(course.localPath, ['remote', 'set-url', 'origin', fx.originBare])
    const retried = (await handle('submit_assignment', { assignment: A })) as AgentSubmitResult
    expect(retried).toMatchObject({ retriedPush: true, files: [], committed: false, pushed: true })
    expect((await git(fx.originBare, ['log', '-1', '--format=%s', 'main'])).trim()).toBe(failed.message)
    expect(ctx.events).toContainEqual(expect.objectContaining({ text: 'AI 工具推送了 assignment-01 上次没推送上去的提交', important: true }))
    // 都推上去了：再提交就是没有改动
    expect(await messageOf(handle('submit_assignment', { assignment: A }))).toContain('没有要提交的改动')
  })

  it('窗口看不到（关掉了、在后台打开还没显示）：提交、删除还发系统通知（点了打开那个作业）；写文件这种不发', async () => {
    shown = false
    await handle('write_file', { assignment: A, path: 'a.md', content: 'a' })
    expect(ctx.notifications).toEqual([])
    await handle('submit_assignment', { assignment: A })
    expect(ctx.notifications).toEqual([{ title: 'AI 工具', body: 'AI 工具提交了 assignment-01（1 个文件）', open: { courseId: course.id, dir: A } }])
    expect(ctx.events).toContainEqual({
      type: 'agent-activity',
      text: 'AI 工具提交了 assignment-01（1 个文件）',
      tone: 'success',
      open: { courseId: course.id, dir: A },
      important: true
    })
    await handle('delete_file', { assignment: A, path: 'a.md' })
    expect(ctx.notifications.map((n) => n.body)).toEqual(['AI 工具提交了 assignment-01（1 个文件）', 'AI 工具删除了「a.md」（assignment-01），在文件栏里按 ⌘Z 可以撤销'])
  })

  it('提交：自己写的提交说明；有没保存的文件时不提交', async () => {
    writeFileSync(local('a.md'), 'a')
    dirty = [`${A}/a.md`]
    expect(await codeOf(handle('submit_assignment', { assignment: A }))).toBe('unsaved')
    dirty = []
    expect(await handle('submit_assignment', { assignment: A, message: '  第一题  ' })).toMatchObject({ message: '第一题', pushed: true })
    expect((await git(fx.originBare, ['log', '-1', '--format=%s', 'main'])).trim()).toBe('第一题')
  })

  it('刷新：和顶栏的刷新一样合并老师的更新，说出新的作业', async () => {
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3\n\n截止时间：2099 年 1 月 1 日 21:00\n' }, '发布作业 3')
    const r = await handle('refresh_courses')
    expect(r).toEqual({ courses: [{ course: 'TEST', ok: true, newCommits: 1, conflict: false }], newAssignments: ['TEST/assignment-03'] })
    expect(existsSync(join(course.localPath, 'assignment-03/README.md'))).toBe(true)
    expect(ctx.events).toContainEqual(expect.objectContaining({ type: 'agent-activity', text: 'AI 工具刷新了课程，发现 1 个新作业' }))
  })

  it('刷新：编辑器里有没保存的修改时不替学生保存、不暂存、不合并，只下载老师的更新（heldBack，说为什么）；保存了再刷新照常合并', async () => {
    let saves = 0
    ctx.shell.saveEdits = async () => {
      saves++
      return true
    }
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3\n\n截止时间：2099 年 1 月 1 日 21:00\n' }, '发布作业 3')
    writeFileSync(local('a.md'), '磁盘上的')
    dirty = [`${A}/a.md`]
    const held = (await handle('refresh_courses')) as AgentRefreshResult
    // 看板上的作业按课程库读：下载了就看得到新作业，只是文件夹还没合并进来
    expect(held).toEqual({ courses: [{ course: 'TEST', ok: true, newCommits: 0, conflict: false, heldBack: true }], newAssignments: ['TEST/assignment-03'], note: expect.stringContaining('没保存') })
    expect(saves).toBe(0)
    expect(existsSync(join(course.localPath, 'assignment-03'))).toBe(false)
    expect(readFileSync(local('a.md'), 'utf8')).toBe('磁盘上的')
    expect(ctx.events).toContainEqual(expect.objectContaining({ type: 'agent-activity', text: 'AI 工具刷新了课程，发现 1 个新作业；编辑器里有没保存的修改，1 门课的更新只下载了、还没合并' }))
    dirty = []
    expect(await handle('refresh_courses')).toEqual({ courses: [{ course: 'TEST', ok: true, newCommits: 1, conflict: false }], newAssignments: [] })
    expect(existsSync(join(course.localPath, 'assignment-03/README.md'))).toBe(true)
  })
})

describe('备忘和手动作业', () => {
  it('备忘：添加（提醒时间可以不带时区）、列出、修改、完成、删除；id 可以只写开头', async () => {
    const m = (await handle('add_memo', { title: '交实验报告', content: '第 3 章', remind_at: '2099-01-02 08:30' })) as AgentMemo
    expect(m).toMatchObject({ title: '交实验报告', content: '第 3 章', done: false, remindAt: new Date(2099, 0, 2, 8, 30).toISOString() })
    expect(((await handle('list_memos')) as AgentMemo[]).map((x) => x.id)).toEqual([m.id])
    // remind_at ""：不提醒了（null 不收：参数只有一种类型）
    expect(await messageOf(handle('update_memo', { id: m.id, remind_at: null }))).toContain('要清掉写 ""')
    expect(await handle('update_memo', { id: m.id.slice(0, 6), title: '交报告', remind_at: '' })).toMatchObject({ title: '交报告', remindAt: null })
    expect(await handle('set_memo_done', { id: m.id })).toMatchObject({ done: true })
    expect(await handle('set_memo_done', { id: m.id, done: false })).toMatchObject({ done: false })
    await handle('delete_memo', { id: m.id })
    expect(await handle('list_memos')).toEqual([])
    expect(await codeOf(handle('delete_memo', { id: m.id }))).toBe('not_found')
    // 删掉的备忘：提示里带着它，可以撤销（和在备忘录里删一样）
    expect(ctx.events).toContainEqual({ type: 'agent-activity', text: 'AI 工具删除了备忘「交报告」', tone: 'success', important: true, undoMemo: m.id })
    await restoreMemo(ctx, m.id)
    expect(((await handle('list_memos')) as AgentMemo[]).map((x) => x.title)).toEqual(['交报告'])
    expect(await codeOf(handle('add_memo', { title: 'x', remind_at: '明天' }))).toBe('invalid_args')
    expect(ctx.events.filter((e) => e.type === 'agent-activity').map((e) => (e as { text: string }).text)).toEqual([
      'AI 工具添加了备忘「交实验报告」',
      'AI 工具修改了备忘「交报告」',
      'AI 工具把备忘「交报告」标成了已完成',
      'AI 工具把备忘「交报告」改回了没完成',
      'AI 工具删除了备忘「交报告」'
    ])
  })

  it('手动作业：一次性 / 每周、属于哪门课、完成这一期（只有一期能选时不用写 cycle）、修改、删除', async () => {
    const once = (await handle('add_manual_assignment', { title: '读书笔记', note: '第一章', course: 'TEST', deadline: '2099-01-01T21:00:00+08:00' })) as AgentManual
    expect(once).toMatchObject({ title: '读书笔记', note: '第一章', course: 'TEST', schedule: { kind: 'once', deadline: '2099-01-01T13:00:00.000Z' }, folder: null })
    expect(once.cycles).toEqual([{ cycle: expect.any(String), deadline: '2099-01-01T13:00:00.000Z', state: 'current' }])
    expect(await handle('set_manual_assignment_done', { id: once.id })).toMatchObject({ cycles: [expect.objectContaining({ state: 'done' })] })
    expect(await handle('set_manual_assignment_done', { id: once.id, done: false })).toMatchObject({ cycles: [expect.objectContaining({ state: 'current' })] })
    const weekly = (await handle('add_manual_assignment', { title: '周练', weekdays: [1, 3], time: '21:00' })) as AgentManual
    expect(weekly).toMatchObject({ course: null, schedule: { kind: 'weekly', weekdays: [1, 3], time: '21:00', timeZone: null }, scheduleText: '每周一、周三 21:00' })
    expect(await handle('update_manual_assignment', { id: weekly.id, title: '周练 2', course: 'TEST' })).toMatchObject({ title: '周练 2', course: 'TEST', scheduleText: '每周一、周三 21:00' })
    expect(await handle('update_manual_assignment', { id: weekly.id, course: '', deadline: '2099-02-01 08:00' })).toMatchObject({ course: null, schedule: { kind: 'once' } })
    expect(await codeOf(handle('add_manual_assignment', { title: 'x' }))).toBe('invalid_args')
    expect(await codeOf(handle('add_manual_assignment', { title: 'x', deadline: '2099-01-01 08:00', weekdays: [1], time: '08:00' }))).toBe('invalid_args')
    expect(await codeOf(handle('add_manual_assignment', { title: 'x', weekdays: [1] }))).toBe('invalid_args')
    expect(((await handle('list_manual_assignments')) as AgentManual[]).map((m) => m.title).sort()).toEqual(['周练 2', '读书笔记'])
    await handle('delete_manual_assignment', { id: once.id })
    expect(((await handle('list_manual_assignments')) as AgentManual[]).map((m) => m.title)).toEqual(['周练 2'])
  })
})

describe('不把 Token、Key 交出去', () => {
  it('应用里存着的 GitHub Token、AI Key、免费 AI 的设备编号：经过服务的回复里一个都没有（连作业文件里写着的也换成 ***）', async () => {
    const token = 'ghp_PLANTEDtoken0123456789abcdef'
    const key = 'sk-PLANTEDdeepseek987654321'
    ctx.config.update((c) => {
      c.github.tokenEnc = ctx.secrets.encrypt(token)
      c.github.login = 'student'
      c.deepseek.apiKeyEnc = ctx.secrets.encrypt(key)
      c.deepseek.relayDevice = 'dev-PLANTED-relay-device'
    })
    writeFileSync(local('leak.md'), `token: ${token}\nkey: ${key}\n`)
    const sockRoot = mkdtempSync('/tmp/ssa-')
    const sock = join(sockRoot, 's.sock')
    const h = createAgentHandler(ctx, { unsavedFiles: () => [], windowShown: () => true, version: 't' })
    const server = createAgentServer({ path: sock, handle: h, redact: agentRedactor(ctx), log: () => {} })
    await server.listen()
    const client = new AgentClient(() => ({ socket: sock, launch: null }))
    const outputs: string[] = []
    const record = async (op: string, args: Record<string, unknown> = {}): Promise<void> => {
      try {
        outputs.push(JSON.stringify(await client.call(op, args)))
      } catch (err) {
        outputs.push((err as Error).message)
      }
    }
    try {
      for (const t of AGENT_TOOLS.filter((x) => x.annotations.readOnlyHint)) await record(t.name, t.name.includes('assignment') && t.name !== 'list_assignments' && t.name !== 'list_manual_assignments' ? { assignment: A } : {})
      await record('read_file', { assignment: A, path: 'leak.md' })
      await record('get_assignment', { assignment: token })
      await record('ping')
    } finally {
      await server.close()
      removeDir(sockRoot)
    }
    const all = outputs.join('\n')
    expect(all).toContain('***')
    for (const secret of [token, key, 'dev-PLANTED-relay-device', ctx.config.get().github.tokenEnc!, Buffer.from(`x-access-token:${token}`).toString('base64')]) expect(all).not.toContain(secret)
  })
})

describe('小工具', () => {
  it('课程代号去掉年份；时间：带时区的照算，不带的按这台电脑的时间，别的不收', () => {
    expect(courseCode('me__2026-CSF')).toBe('CSF')
    expect(courseCode('me__PHY1')).toBe('PHY1')
    expect(agentTime('2026-11-20T21:00:00+08:00', 't')).toBe('2026-11-20T13:00:00.000Z')
    expect(agentTime('2026-11-20T13:00Z', 't')).toBe('2026-11-20T13:00:00.000Z')
    expect(agentTime('2026-11-20 21:00', 't')).toBe(new Date(2026, 10, 20, 21, 0).toISOString())
    for (const bad of ['2026-11-20', '2026-02-30 08:00', 'tomorrow', '2026-11-20 25:00']) expect(() => agentTime(bad, '截止时间')).toThrow(/截止时间的格式不对/)
  })
})
