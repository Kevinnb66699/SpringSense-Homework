// 作业用时：AI 预计用时（estimate.ts，后台进行、按内容缓存）、你自己的预计和实际用时（assignmentTime.ts，单独的小文件）
import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssignmentInfo } from '@shared/types'
import { createAssignmentsApi } from '../src/main/api/assignments'
import { addSpentTime, MAX_TIME_CHUNK_MS, setEstimateMinutes, timeRecord } from '../src/main/core/assignmentTime'
import {
  estimateFailures,
  listAssignments,
  reextractAssignment,
  scheduleEstimates,
  scheduleExtraction,
  setAssignmentEstimate
} from '../src/main/core/assignments'
import type { AppContext } from '../src/main/core/context'
import { attachedFiles, buildEstimateMessage, cachedEstimate, estimateAssignment, estimateCacheKey, normalizeEstimate } from '../src/main/core/estimate'
import type { ExtractInput } from '../src/main/core/extractor'
import { refreshAll } from '../src/main/core/refresh'
import { cloneFixtureCourse, createCourseFixture, DEFAULT_COURSE_FILES, git, makeTempDir, removeDir, testContext, writeLocal } from './helpers/fixtures'

const ID = 'student__2026-TEST'

interface Body {
  model: string
  temperature?: number
  response_format?: unknown
  messages: { role: string; content: string }[]
}

/** 假的 AI：按系统提示词分辨是提取还是预计用时；文件夹名从 user 消息里读 */
function fakeAi(opts: { estimate?: (dir: string) => unknown; extract?: (dir: string) => Promise<unknown> | unknown } = {}) {
  const state = { estimates: [] as string[], extractions: [] as string[], bodies: [] as Body[] }
  const fn = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as Body
    const dir = /文件夹：(.+)/.exec(body.messages[1].content)?.[1] ?? ''
    const isEstimate = body.messages[0].content.includes('用时估计')
    ;(isEstimate ? state.estimates : state.extractions).push(dir)
    if (isEstimate) state.bodies.push(body)
    const r = await (isEstimate
      ? (opts.estimate?.(dir) ?? { minutes: 120, basis: ' 3 道计算题 ' })
      : (opts.extract?.(dir) ?? { is_assignment: dir !== 'CODE', title: `AI-${dir}`, summary: null, requirements: [], deadline: null, deadline_text: null }))
    if (r instanceof Response) return r
    return Response.json({ choices: [{ message: { content: JSON.stringify(r) } }] })
  }
  return { fetch: fn as typeof fetch, state }
}

function setKey(ctx: AppContext, key: string | null = 'sk-test'): void {
  ctx.config.update((c) => {
    c.deepseek.apiKeyEnc = key ? ctx.secrets.encrypt(key) : null
  })
}

const byDir = (list: AssignmentInfo[]): Record<string, AssignmentInfo> => Object.fromEntries(list.map((a) => [a.dir, a]))

const INPUT: ExtractInput = {
  courseName: '2026-PHY1',
  dir: 'assignment-02',
  readme: '# 作业 2\n\n1. 推导开普勒第三定律\n2. 计算同步卫星的轨道半径\n',
  files: ['assignment-02/README.md', 'assignment-02/data.csv'],
  publishedAt: '2026-10-01T09:00:00+08:00',
  deadlineWrittenAt: null,
  now: '2026-10-16T02:00:00.000Z'
}

let root = ''
afterEach(() => removeDir(root))

describe('estimateAssignment', () => {
  it('请求：当前供应商、JSON 模式、README 和文件列表；结果按内容缓存（课程名、时间变化不重新估计），force 跳过缓存', async () => {
    root = makeTempDir()
    const ai = fakeAi()
    const ctx = testContext(root, { fetch: ai.fetch })
    setKey(ctx)
    expect(await estimateAssignment(ctx, INPUT)).toEqual({ minutes: 120, basis: '3 道计算题' })
    const body = ai.state.bodies[0]
    expect(body.model).toBe('deepseek-flash')
    expect(body.temperature).toBe(0)
    expect(body.response_format).toEqual({ type: 'json_object' })
    expect(body.messages[0].content).toContain('JSON')
    expect(body.messages[1].content).toContain('课程：2026-PHY1')
    expect(body.messages[1].content).toContain('assignment-02/data.csv')
    expect(body.messages[1].content).toContain('2. 计算同步卫星的轨道半径')

    expect(await estimateAssignment(ctx, { ...INPUT, courseName: '物理', now: '2026-11-01T00:00:00Z', deadlineWrittenAt: '2026-10-02T00:00:00Z' })).toEqual({ minutes: 120, basis: '3 道计算题' })
    expect(ai.state.estimates).toHaveLength(1)
    // README 变了才重新估
    expect(cachedEstimate(ctx, { ...INPUT, readme: '# 改过了' })).toBeNull()
    await estimateAssignment(ctx, INPUT, { force: true })
    expect(ai.state.estimates).toHaveLength(2)

    // 缓存写在磁盘上：重启应用后还在
    expect(existsSync(join(ctx.paths.cache, 'estimates.json'))).toBe(true)
    const again = testContext(root)
    expect(cachedEstimate(again, INPUT)).toEqual({ minutes: 120, basis: '3 道计算题' })
  })

  it('没有 Key 时报错，不发请求', async () => {
    root = makeTempDir()
    const ai = fakeAi()
    const ctx = testContext(root, { fetch: ai.fetch })
    await expect(estimateAssignment(ctx, INPUT)).rejects.toThrow('请先在设置里填写 DeepSeek API Key')
    expect(ai.state.estimates).toHaveLength(0)
  })

  it('整理模型给的分钟数：字符串数字取整，不合理的当作估不出来', () => {
    expect(normalizeEstimate({ minutes: '45.6', basis: '一道题' })).toEqual({ minutes: 46, basis: '一道题' })
    expect(normalizeEstimate({ minutes: 0, basis: 'x' })).toEqual({ minutes: null, basis: null })
    expect(normalizeEstimate({ minutes: 100 * 60 + 1 })).toEqual({ minutes: null, basis: null })
    expect(normalizeEstimate({ minutes: null, basis: null })).toEqual({ minutes: null, basis: null })
    expect(normalizeEstimate({ minutes: '两小时' })).toEqual({ minutes: null, basis: null })
    expect(normalizeEstimate({ minutes: 30, basis: 'a'.repeat(100) }).basis).toHaveLength(60)
  })

  it('分项估计：每项 数量 × 每个的分钟数由程序加总；空数组 = 看不出工作量；没有 items、或者没有一项能用时退回 minutes', () => {
    const items = [
      { task: '简单计算题', count: 6, minutes: 8 },
      { task: '中等计算题', count: '10', minutes: '15' },
      { task: '建模大题', minutes: 90 }
    ]
    expect(normalizeEstimate({ items, basis: '16 道计算题和 1 道建模题' })).toEqual({ minutes: 288, basis: '16 道计算题和 1 道建模题' })
    // 数量取整；数量、分钟数不是正数的项和不是对象的项跳过
    expect(normalizeEstimate({ items: [{ count: 2.4, minutes: 10.5 }, { count: 0, minutes: 30 }, { count: 3, minutes: -5 }, { count: 'x', minutes: 10 }, null, 'oops'], basis: 'b' })).toEqual({ minutes: 21, basis: 'b' })
    // 数量是 null（模型常用 null 表示「不适用」）的按 1
    expect(normalizeEstimate({ items: [{ task: '实验报告', count: null, minutes: 60 }, { count: 2, minutes: 15 }], basis: 'c' })).toEqual({ minutes: 90, basis: 'c' })
    // 空数组时不看 minutes；items 里没有一项能用时退回 minutes，也没有 minutes 的估不出来
    expect(normalizeEstimate({ items: [], minutes: 120, basis: 'x' })).toEqual({ minutes: null, basis: null })
    expect(normalizeEstimate({ items: ['3 道计算题', '1 份报告'], minutes: 120, basis: 'd' })).toEqual({ minutes: 120, basis: 'd' })
    expect(normalizeEstimate({ items: [{ count: 0, minutes: 0 }], basis: 'x' })).toEqual({ minutes: null, basis: null })
    expect(normalizeEstimate({ items: [{ count: 101, minutes: 60 }] })).toEqual({ minutes: null, basis: null })
    // items 不是数组：当作没给，用 minutes
    expect(normalizeEstimate({ items: 'none', minutes: 45, basis: '一道题' })).toEqual({ minutes: 45, basis: '一道题' })
  })

  it('提示词要求分项列出、按参考用时取值；模型给的分项加总后缓存', async () => {
    root = makeTempDir()
    const ai = fakeAi({ estimate: () => ({ items: [{ task: '推导', count: 2, minutes: 25 }, { task: '计算题', count: 1, minutes: 15 }], basis: '2 道推导和 1 道计算题' }) })
    const ctx = testContext(root, { fetch: ai.fetch })
    setKey(ctx)
    expect(await estimateAssignment(ctx, INPUT)).toEqual({ minutes: 65, basis: '2 道推导和 1 道计算题' })
    const system = ai.state.bodies[0].messages[0].content
    expect(system).toContain('"items"')
    expect(system).toContain('计算题、练习题：简单 8，中等 15，较难或综合 25')
    // 每一行都按一个能数的单位给分钟数（程序算 count × minutes），没有「每 10 页」这样的
    expect(system).toContain('阅读讲义、论文、材料：每页 3')
    expect(system).not.toMatch(/每 \d+ 页/)
    expect(cachedEstimate(ctx, INPUT)).toEqual({ minutes: 65, basis: '2 道推导和 1 道计算题' })
  })

  it('之前的提示词估成 null 的缓存重新估一次（这回还是 null 的不再估）；有数字的照旧直接用', async () => {
    root = makeTempDir()
    const ai = fakeAi({ estimate: () => ({ items: [], basis: null }) })
    const ctx = testContext(root, { fetch: ai.fetch })
    setKey(ctx)
    const other = { ...INPUT, dir: 'assignment-03' }
    mkdirSync(ctx.paths.cache, { recursive: true })
    writeFileSync(join(ctx.paths.cache, 'estimates.json'), JSON.stringify({ [estimateCacheKey(INPUT)]: { minutes: null, basis: null }, [estimateCacheKey(other)]: { minutes: 90, basis: '旧的' } }))
    expect(cachedEstimate(ctx, INPUT)).toBeNull()
    expect(cachedEstimate(ctx, other)).toEqual({ minutes: 90, basis: '旧的' })
    expect(await estimateAssignment(ctx, other)).toEqual({ minutes: 90, basis: '旧的' })
    expect(ai.state.estimates).toHaveLength(0)

    expect(await estimateAssignment(ctx, INPUT)).toEqual({ minutes: null, basis: null })
    expect(ai.state.estimates).toHaveLength(1)
    expect(cachedEstimate(ctx, INPUT)).toMatchObject({ minutes: null, basis: null })
    await estimateAssignment(ctx, INPUT)
    expect(ai.state.estimates).toHaveLength(1)
    // 记在磁盘上（多一个 itemised 字段，回退到旧版本时它只读 minutes、basis）
    expect(cachedEstimate(testContext(root), INPUT)).toMatchObject({ minutes: null, basis: null })
  })
})

describe('附上老师放在文件夹里的文件', () => {
  const f = (path: string, sha = path): { path: string; sha: string } => ({ path, sha })

  it('只要文本：根目录的在前；README、隐藏的、数据、图片、PDF、认不出的不附；最多 20 个', () => {
    const files = ['hw/README.md', 'hw/.env', 'hw/.hidden/a.py', 'hw/data.csv', 'hw/key.enc', 'hw/log.jsonl', 'hw/pic.png', 'hw/src/deep/x.py', 'hw/src/main.py', 'hw/题目.pdf', 'hw/题目.md', 'hw/练习.ipynb']
    expect(attachedFiles(files.map((p) => f(p)), 'hw/README.md').map((x) => x.path)).toEqual(['hw/题目.md', 'hw/练习.ipynb', 'hw/src/main.py', 'hw/src/deep/x.py'])
    expect(attachedFiles(Array.from({ length: 30 }, (_, i) => f(`hw/${i}.py`)), null)).toHaveLength(20)
  })

  it('消息里附上内容：笔记本转成文字；太长的截断并注明；读不到的、不是文本的、空的不附；加起来最多 4 万字', () => {
    const nb = JSON.stringify({ cells: [{ cell_type: 'code', source: ['# TODO: 画图'], outputs: [{ data: { 'image/png': 'AAAA' } }] }] })
    const attached = ['a.py', 'b.ipynb', '长.md', '没了.py', '二进制.txt', '空.py'].map((p) => f(`hw/${p}`))
    const text = buildEstimateMessage({ ...INPUT, attached }, ['def f():\n    pass', nb, '字'.repeat(13000), null, 'a\0b', ' \n'])
    expect(text).toContain('=== hw/a.py ===\n<<<\ndef f():\n    pass\n>>>')
    expect(text).toContain('# 单元格 1（代码）\n# TODO: 画图\n# 输出：[图片]')
    expect(text).not.toContain('AAAA')
    expect(text).toContain('=== hw/长.md（太长，只附上前 12000 字） ===')
    expect(text).not.toMatch(/=== hw\/(没了|二进制|空)/)
    const many = Array.from({ length: 6 }, (_, i) => f(`hw/${i}.md`))
    const long = buildEstimateMessage({ ...INPUT, attached: many }, many.map(() => '长'.repeat(12000)))
    expect(long.match(/长/g)).toHaveLength(40000 + 1)
    // 没有附上文件的和以前一样
    expect(buildEstimateMessage(INPUT)).not.toContain('文件内容')
  })

  it('缓存：没有附上文件的作业键不变（估好的不重新估）；附上的文件内容变了才重新估；命中缓存时不去读文件', async () => {
    root = makeTempDir()
    const ai = fakeAi()
    const ctx = testContext(root, { fetch: ai.fetch })
    setKey(ctx)
    expect(estimateCacheKey({ ...INPUT, attached: [] })).toBe(estimateCacheKey(INPUT))
    const input = { ...INPUT, attached: [f('hw/a.py', 'aaa')] }
    const read = vi.fn(async () => ['def f(): pass'])
    await estimateAssignment(ctx, input, { read })
    await estimateAssignment(ctx, input, { read })
    expect(read).toHaveBeenCalledTimes(1)
    expect(ai.state.bodies[0].messages[1].content).toContain('def f(): pass')
    expect(cachedEstimate(ctx, { ...input, attached: [f('hw/a.py', 'bbb')] })).toBeNull()
  })

  it('看板：发的是课程库里老师的版本，不是你改过的；以前只看 README 估的先显示着，按内容估好了再换；老师改了文件会重新估', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root, { 'assignment-01/README.md': '# 作业 1\n', 'assignment-01/main.py': 'def solve():\n    pass  # TODO\n', 'assignment-02/README.md': '# 作业 2\n' })
    let minutes = 200
    let gate: Promise<void> | null = null
    const ai = fakeAi({ estimate: async () => (await gate, { minutes, basis: '按内容' }) })
    const ctx = testContext(root, { fetch: ai.fetch })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    writeLocal(course, { 'assignment-01/main.py': 'def solve():\n    return "我的答案"\n' })
    // 以前的版本只看 README 估过
    const old = (dir: string, readme: string, files: string[]): string => estimateCacheKey({ ...INPUT, dir, readme, files })
    mkdirSync(ctx.paths.cache, { recursive: true })
    writeFileSync(
      join(ctx.paths.cache, 'estimates.json'),
      JSON.stringify({ [old('assignment-01', '# 作业 1\n', ['assignment-01/README.md', 'assignment-01/main.py'])]: { minutes: 60, basis: '旧的' }, [old('assignment-02', '# 作业 2\n', ['assignment-02/README.md'])]: { minutes: 30, basis: '旧的' } })
    )
    setKey(ctx)
    let release = (): void => {}
    gate = new Promise((r) => (release = r))
    await scheduleExtraction(ctx)
    let a = byDir(await listAssignments(ctx))
    expect(a['assignment-01'].time).toMatchObject({ ai: 'pending', aiMinutes: 60 })
    expect(a['assignment-02'].time).toMatchObject({ ai: 'done', aiMinutes: 30 })
    release()
    await scheduleEstimates(ctx)
    a = byDir(await listAssignments(ctx))
    expect(a['assignment-01'].time).toMatchObject({ ai: 'done', aiMinutes: 200, aiBasis: '按内容' })
    expect(ai.state.estimates).toEqual(['assignment-01'])
    const sent = ai.state.bodies[0].messages[1].content
    expect(sent).toContain('=== assignment-01/main.py ===\n<<<\ndef solve():\n    pass  # TODO')
    expect(sent).not.toContain('我的答案')

    minutes = 90
    await fx.teacherCommit({ 'assignment-01/main.py': 'def solve():\n    pass  # TODO 改简单了\n' }, 'Easier')
    await git(course.localPath, ['fetch', 'upstream'])
    // 还没重新估：显示上一次的，不退回最早的
    ctx.config.update((c) => void (c.overrides[`${ID}/assignment-01`] = { archived: true }))
    expect(byDir(await listAssignments(ctx))['assignment-01'].time).toMatchObject({ ai: 'skipped', aiMinutes: 200 })
    ctx.config.update((c) => void delete c.overrides[`${ID}/assignment-01`])
    await scheduleEstimates(ctx)
    expect(byDir(await listAssignments(ctx))['assignment-01'].time).toMatchObject({ ai: 'done', aiMinutes: 90 })
  })

  it('没有课程库的课：文件夹里是你自己的文件，内容不发', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root, { 'assignment-01/README.md': '# 作业 1\n', 'assignment-01/answer.py': 'print("我的答案")\n' })
    const ai = fakeAi()
    const ctx = testContext(root, { fetch: ai.fetch })
    await cloneFixtureCourse(ctx, fx, ID)
    ctx.config.update((c) => {
      c.courses[0].upstreamUrl = null
    })
    setKey(ctx)
    await scheduleExtraction(ctx)
    await scheduleEstimates(ctx)
    expect(ai.state.estimates).toEqual(['assignment-01'])
    expect(ai.state.bodies[0].messages[1].content).not.toContain('我的答案')
  })
})

describe('看板上的预计用时', () => {
  it('没有 Key：不估计；有 Key：进行中、没隐藏的作业提取完之后在后台估计，隐藏的 / 历史作业不估', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root, { ...DEFAULT_COURSE_FILES, 'assignment-03/README.md': '# 作业 3\n' })
    // 提取先卡住，看预计用时会不会等它
    let release = (): void => {}
    const gate = new Promise<void>((r) => (release = r))
    const ai = fakeAi({
      extract: async (dir) => {
        await gate
        return { is_assignment: dir !== 'CODE', title: `AI-${dir}`, summary: null, requirements: [], deadline: null, deadline_text: null }
      }
    })
    const ctx = testContext(root, { fetch: ai.fetch })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    // assignment-03 已提交（进入历史作业）
    writeLocal(course, { 'assignment-03/answer.md': 'done' })
    await git(course.localPath, ['add', '-A'])
    await git(course.localPath, ['commit', '-m', 'answer'], { GIT_AUTHOR_EMAIL: 'student@example.com', GIT_COMMITTER_EMAIL: 'student@example.com' })
    await git(course.localPath, ['push', 'origin', 'HEAD:main'])

    let a = byDir(await listAssignments(ctx))
    expect(a['assignment-01'].time).toEqual({ aiMinutes: null, aiBasis: null, ai: 'skipped', manualMinutes: null, spentMs: 0 })

    setKey(ctx)
    a = byDir(await listAssignments(ctx))
    expect(a['assignment-01']).toMatchObject({ extraction: 'pending', time: { ai: 'pending' } })
    // 还在提取：先不估（提取可能把它判为不是作业），等后台提取结束
    const waiting = scheduleEstimates(ctx)
    await expect.poll(() => ai.state.extractions.length).toBeGreaterThan(0)
    await new Promise((r) => setTimeout(r, 50))
    expect(ai.state.estimates).toEqual([])

    release()
    await scheduleExtraction(ctx)
    await waiting
    // 提取完之后才估：CODE 被判为不是作业（隐藏）、assignment-03 是历史作业，都不估
    expect(ai.state.estimates.sort()).toEqual(['assignment-01', 'assignment-02'])
    expect(ctx.events).toContainEqual({ type: 'assignments-changed' })
    a = byDir(await listAssignments(ctx))
    expect(a.CODE).toMatchObject({ hidden: true, time: { ai: 'skipped' } })
    expect(a['assignment-03']).toMatchObject({ category: 'history', time: { ai: 'skipped' } })
    expect(a['assignment-01'].time).toEqual({ aiMinutes: 120, aiBasis: '3 道计算题', ai: 'done', manualMinutes: null, spentMs: 0 })
    await scheduleEstimates(ctx)
    expect(ai.state.estimates).toHaveLength(2)
  })

  it('估计失败：显示为 failed，列表刷新不反复重试；下次全局刷新重试；估不出来的也缓存', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    let fail = true
    const ai = fakeAi({ estimate: (dir) => (dir === 'assignment-01' && fail ? new Response('busy', { status: 429 }) : dir === 'assignment-02' ? { minutes: null, basis: null } : undefined) })
    const ctx = testContext(root, { fetch: ai.fetch })
    await cloneFixtureCourse(ctx, fx, ID)
    setKey(ctx)
    await scheduleExtraction(ctx)
    await scheduleEstimates(ctx)
    let a = byDir(await listAssignments(ctx))
    expect(a['assignment-01'].time.ai).toBe('failed')
    expect(estimateFailures(ctx).get(`${ID}/assignment-01`)).toBe('DeepSeek 请求过于频繁')
    expect(a['assignment-02'].time).toMatchObject({ ai: 'done', aiMinutes: null })
    await scheduleEstimates(ctx)
    expect(ai.state.estimates).toHaveLength(2)

    fail = false
    await refreshAll(ctx, async (_c, courseId) => ({ courseId, ok: true, newCommits: 0 }))
    await scheduleEstimates(ctx)
    a = byDir(await listAssignments(ctx))
    expect(a['assignment-01'].time).toMatchObject({ ai: 'done', aiMinutes: 120 })
    expect(ai.state.estimates).toHaveLength(3)
  })

  it('重新 AI 提取时同时在后台重新估计用时：不等估计返回，估完通知看板；估计失败不影响提取', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    let minutes: unknown = 60
    let gate: Promise<void> | null = null
    const ai = fakeAi({
      estimate: async () => {
        await gate
        return minutes === 'fail' ? new Response('down', { status: 500 }) : { minutes, basis: '一道题' }
      }
    })
    const ctx = testContext(root, { fetch: ai.fetch })
    await cloneFixtureCourse(ctx, fx, ID)
    setKey(ctx)
    await scheduleExtraction(ctx)
    await scheduleEstimates(ctx)
    const key = `${ID}/assignment-01`

    // 估计还没回来：提取先返回，显示原来的预计
    minutes = 200
    let release = (): void => {}
    gate = new Promise((r) => (release = r))
    expect(await reextractAssignment(ctx, key)).toMatchObject({ extraction: 'done', time: { ai: 'done', aiMinutes: 60 } })
    const events = ctx.events.length
    release()
    await vi.waitFor(() => expect(ctx.events.length).toBeGreaterThan(events))
    expect(byDir(await listAssignments(ctx))['assignment-01'].time).toMatchObject({ ai: 'done', aiMinutes: 200 })

    gate = null
    minutes = 'fail'
    const info = await reextractAssignment(ctx, key)
    expect(info).toMatchObject({ extraction: 'done', title: 'AI-assignment-01' })
    await vi.waitFor(() => expect(estimateFailures(ctx).get(key)).toBe('DeepSeek 请求失败（500）'))
  })
})

describe('你自己的预计用时、实际用时', () => {
  it('保存在 assignment-time.json（不进 config.json），看板上显示；清除后改回 AI 的预计', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root)
    await cloneFixtureCourse(ctx, fx, ID)
    const api = createAssignmentsApi(ctx)
    const key = `${ID}/assignment-01`

    const info = await setAssignmentEstimate(ctx, key, 150.4)
    expect(info.time).toMatchObject({ manualMinutes: 150 })
    expect(ctx.events).toContainEqual({ type: 'assignments-changed' })
    expect(await api.addTime(key, 30e3)).toBe(30e3)
    expect(await api.addTime(key, 60e3)).toBe(90e3)
    const file = JSON.parse(readFileSync(join(ctx.paths.userData, 'assignment-time.json'), 'utf8'))
    expect(file).toEqual({ version: 1, items: { [key]: { estimateMinutes: 150, spentMs: 90e3 } } })
    expect(readFileSync(join(ctx.paths.userData, 'config.json'), 'utf8')).not.toContain('estimateMinutes')

    // 重启应用后还在
    const again = testContext(root)
    expect(byDir(await listAssignments(again))['assignment-01'].time).toMatchObject({ manualMinutes: 150, spentMs: 90e3 })

    expect((await api.setEstimate(key, null)).time).toMatchObject({ manualMinutes: null, spentMs: 90e3 })
    expect(timeRecord(ctx, key)).toEqual({ spentMs: 90e3 })
  })

  it('校验：作业要存在、预计在 1 分钟到 500 小时之间；每次最多算 10 分钟，负数和非数字不算', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root)
    await cloneFixtureCourse(ctx, fx, ID)
    const key = `${ID}/assignment-01`
    await expect(setAssignmentEstimate(ctx, `${ID}/nope`, 60)).rejects.toThrow('找不到该作业')
    expect(() => setEstimateMinutes(ctx, key, 0)).toThrow('预计用时要在 1 分钟到 500 小时之间')
    expect(() => setEstimateMinutes(ctx, key, 500 * 60 + 1)).toThrow('预计用时要在')
    expect(() => setEstimateMinutes(ctx, key, Number.NaN)).toThrow('预计用时要在')
    expect(() => addSpentTime(ctx, 'other__course/assignment-01', 1000)).toThrow('找不到该作业')
    expect(() => addSpentTime(ctx, `${ID}/a/b`, 1000)).toThrow('找不到该作业')
    expect(() => addSpentTime(ctx, ID, 1000)).toThrow('找不到该作业')

    expect(addSpentTime(ctx, key, 3 * 3600e3)).toBe(MAX_TIME_CHUNK_MS)
    expect(addSpentTime(ctx, key, -5000)).toBe(MAX_TIME_CHUNK_MS)
    expect(addSpentTime(ctx, key, Number.NaN)).toBe(MAX_TIME_CHUNK_MS)
    expect(addSpentTime(ctx, key, 'x' as unknown as number)).toBe(MAX_TIME_CHUNK_MS)
  })

  it('写文件失败时（磁盘满了、没有权限）不记下这一笔：渲染进程下次重报不会算两遍', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root)
    await cloneFixtureCourse(ctx, fx, ID)
    const key = `${ID}/assignment-01`
    expect(addSpentTime(ctx, key, 60e3)).toBe(60e3)
    setEstimateMinutes(ctx, key, 90)
    // 临时文件的位置被一个文件夹占着：写不进去
    const tmp = join(ctx.paths.userData, 'assignment-time.json.tmp')
    mkdirSync(tmp)
    expect(() => addSpentTime(ctx, key, 60e3)).toThrow()
    expect(() => setEstimateMinutes(ctx, key, 120)).toThrow()
    expect(() => setEstimateMinutes(ctx, key, null)).toThrow()
    expect(timeRecord(ctx, key)).toEqual({ spentMs: 60e3, estimateMinutes: 90 })
    rmdirSync(tmp)
    expect(addSpentTime(ctx, key, 60e3)).toBe(120e3)
    expect(JSON.parse(readFileSync(join(ctx.paths.userData, 'assignment-time.json'), 'utf8')).items[key]).toEqual({ spentMs: 120e3, estimateMinutes: 90 })
  })

  it('文件坏了或被手动改坏：从空的开始 / 跳过不合法的项，不影响看板', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root)
    await cloneFixtureCourse(ctx, fx, ID)
    const file = join(ctx.paths.userData, 'assignment-time.json')
    writeFileSync(file, '{oops')
    expect(byDir(await listAssignments(testContext(root)))['assignment-01'].time.spentMs).toBe(0)
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        items: { [`${ID}/assignment-01`]: { spentMs: -1, estimateMinutes: 'x' }, [`${ID}/assignment-02`]: { spentMs: 5000, estimateMinutes: 0.5 }, bad: null }
      })
    )
    const a = byDir(await listAssignments(testContext(root)))
    expect(a['assignment-01'].time).toMatchObject({ spentMs: 0, manualMinutes: null })
    expect(a['assignment-02'].time).toMatchObject({ spentMs: 5000, manualMinutes: null })
  })
})
