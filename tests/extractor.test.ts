import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppContext } from '../src/main/core/context'
import { cachedExtraction, extractAssignment, testDeepseek, type ExtractInput } from '../src/main/core/extractor'
import { makeTempDir, removeDir, testContext } from './helpers/fixtures'

interface Call {
  url: string
  init: RequestInit
  body: { model: string; temperature?: number; max_tokens?: number; response_format?: unknown; messages: { role: string; content: string }[] }
}

/** 假的 DeepSeek：reply 返回 Response 原样返回，否则包装成 chat-completions 格式（对象会被 JSON 序列化成 content） */
function fakeDeepseek(reply: (call: Call) => unknown = () => ({})): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = []
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const call: Call = { url: String(url), init: init ?? {}, body: JSON.parse(String(init?.body)) }
    calls.push(call)
    const r = reply(call)
    if (r instanceof Response) return r
    const content = typeof r === 'string' ? r : JSON.stringify(r)
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  }
  return { fetch: fetchImpl as typeof fetch, calls }
}

function setKey(ctx: AppContext, key: string | null = 'sk-test'): void {
  ctx.config.update((c) => {
    c.deepseek.apiKeyEnc = key ? ctx.secrets.encrypt(key) : null
  })
}

const INPUT: ExtractInput = {
  courseName: '2026-PHY1',
  dir: 'assignment-02',
  readme: '# 作业 2\n\n## 规则\n- 截止时间：本周日 21:00\n- 提交单个 Markdown 文件，命名 assignment-02.md\n',
  files: ['assignment-02/README.md', 'assignment-02/data.csv'],
  publishedAt: '2026-10-01T09:00:00+08:00',
  deadlineWrittenAt: '2026-10-08T14:56:16+08:00',
  now: '2026-10-16T02:00:00.000Z'
}

const AI_REPLY = {
  is_assignment: true,
  title: ' 万有引力 ',
  summary: '推导开普勒第三定律',
  requirements: ['提交单个 Markdown 文件，命名 assignment-02.md'],
  deadline: '2026-10-11T21:00:00+08:00',
  deadline_text: '截止时间：本周日 21:00'
}

describe('extractAssignment', () => {
  let root = ''
  afterEach(() => removeDir(root))

  it('按 SPEC 发请求：鉴权、模型、JSON 模式、发布 / 截止时间写入时间带星期与日历', async () => {
    root = makeTempDir()
    const ds = fakeDeepseek(() => AI_REPLY)
    const ctx = testContext(root, { fetch: ds.fetch })
    setKey(ctx)
    const r = await extractAssignment(ctx, INPUT)
    expect(r).toEqual({
      isAssignment: true,
      title: '万有引力',
      summary: '推导开普勒第三定律',
      requirements: ['提交单个 Markdown 文件，命名 assignment-02.md'],
      deadline: '2026-10-11T21:00:00+08:00',
      deadlineText: '截止时间：本周日 21:00',
      source: 'ai'
    })
    expect(ds.calls).toHaveLength(1)
    const { url, init, body } = ds.calls[0]
    expect(url).toBe('https://api.deepseek.com/chat/completions')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test')
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(body.model).toBe('deepseek-flash')
    expect(body.temperature).toBe(0)
    expect(body.response_format).toEqual({ type: 'json_object' })
    expect(body.messages.map((m) => m.role)).toEqual(['system', 'user'])
    const system = body.messages[0].content
    expect(system).toContain('JSON')
    expect(system).toContain('北京时间')
    expect(system).toContain('截止时间写入时间')
    expect(system).not.toContain('README 更新时间')
    const user = body.messages[1].content
    expect(user).toContain('课程：2026-PHY1')
    expect(user).toContain('文件夹：assignment-02')
    // 相对日期以截止时间写入时间为基准，文件夹发布时间也附上并标明
    expect(user).toContain('文件夹发布时间：2026-10-01 09:00（星期四，北京时间）')
    expect(user).toContain('截止时间写入时间：2026-10-08 14:56（星期四，北京时间）')
    expect(user).toContain('相对日期的基准：截止时间写入时间')
    expect(user).not.toContain('README 更新时间')
    expect(user).toContain('当前时间：2026-10-16 10:00（星期五，北京时间）')
    expect(user).toContain('本周：2026-10-05 周一')
    expect(user).toContain('2026-10-11 周日')
    expect(user).toContain('下周：2026-10-12 周一')
    expect(user).toContain('assignment-02/data.csv')
    expect(user).toContain('- 截止时间：本周日 21:00')
  })

  it('截止时间写入时间未知时以文件夹发布时间为基准', async () => {
    root = makeTempDir()
    const ds = fakeDeepseek(() => AI_REPLY)
    const ctx = testContext(root, { fetch: ds.fetch })
    setKey(ctx)
    await extractAssignment(ctx, { ...INPUT, deadlineWrittenAt: null })
    const user = ds.calls[0].body.messages[1].content
    expect(user).toContain('截止时间写入时间：未知')
    expect(user).toContain('相对日期的基准：文件夹发布时间')
    expect(user).toContain('本周：2026-09-28 周一')
  })

  it('校验并规范化模型输出', async () => {
    root = makeTempDir()
    const replies: unknown[] = [
      { ...AI_REPLY, deadline: '2026-10-11 21:00', requirements: ['a', '', 'b', 'c', 'd', 'e', 'f', 3] },
      { ...AI_REPLY, deadline: '2026-10-11T13:00:00Z' },
      { ...AI_REPLY, deadline: '2026-10-16' },
      { ...AI_REPLY, deadline: '下周日' },
      {},
      '```json\n{"is_assignment": false, "title": "共享代码"}\n```',
      // 只接受严格的 ISO 8601 / YYYY-MM-DD[ HH:MM[:SS]]；不带时区的按北京时间
      { ...AI_REPLY, deadline: '2026-10-18T21:00:00.000' },
      { ...AI_REPLY, deadline: '2026-10-18T13:00:00.000Z' },
      { ...AI_REPLY, deadline: '2026-10-18T09:00:00-04:00' },
      { ...AI_REPLY, deadline: '10-18 21:00' },
      { ...AI_REPLY, deadline: 'Oct 18 21:00' },
      { ...AI_REPLY, deadline: '2026/10/18 21:00' },
      { ...AI_REPLY, deadline: '2026-10-18T25:00:00+08:00' }
    ]
    const ds = fakeDeepseek(() => replies.shift())
    const ctx = testContext(root, { fetch: ds.fetch })
    setKey(ctx)
    const run = (i: number): ReturnType<typeof extractAssignment> => extractAssignment(ctx, { ...INPUT, dir: `d${i}` })
    const r1 = await run(1)
    expect(r1.deadline).toBe('2026-10-11T21:00:00+08:00')
    expect(r1.requirements).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect((await run(2)).deadline).toBe('2026-10-11T21:00:00+08:00')
    expect((await run(3)).deadline).toBe('2026-10-16T23:59:00+08:00')
    expect((await run(4)).deadline).toBeNull()
    expect(await run(5)).toEqual({
      isAssignment: true,
      title: 'd5',
      summary: null,
      requirements: [],
      deadline: null,
      deadlineText: null,
      source: 'ai'
    })
    const r6 = await run(6)
    expect(r6.isAssignment).toBe(false)
    expect(r6.title).toBe('共享代码')
    expect((await run(7)).deadline).toBe('2026-10-18T21:00:00+08:00')
    expect((await run(8)).deadline).toBe('2026-10-18T21:00:00+08:00')
    expect((await run(9)).deadline).toBe('2026-10-18T21:00:00+08:00')
    expect((await run(10)).deadline).toBeNull()
    expect((await run(11)).deadline).toBeNull()
    expect((await run(12)).deadline).toBeNull()
    expect((await run(13)).deadline).toBeNull()
  })

  it('按内容缓存：命中不再请求，内容变化或 force 重新请求，缓存落盘', async () => {
    root = makeTempDir()
    const ds = fakeDeepseek(() => AI_REPLY)
    const ctx = testContext(root, { fetch: ds.fetch })
    setKey(ctx)
    expect(cachedExtraction(ctx, INPUT)).toBeNull()
    await extractAssignment(ctx, INPUT)
    await extractAssignment(ctx, { ...INPUT, now: '2026-10-20T00:00:00.000Z' }) // 当前时间不影响缓存
    await extractAssignment(ctx, { ...INPUT, courseName: '物理 I' }) // 课程改名不重新提取
    expect(ds.calls).toHaveLength(1)
    expect(cachedExtraction(ctx, INPUT)?.title).toBe('万有引力')
    await extractAssignment(ctx, { ...INPUT, readme: INPUT.readme + '\n补充说明\n' })
    expect(ds.calls).toHaveLength(2)
    await extractAssignment(ctx, { ...INPUT, deadlineWrittenAt: '2026-10-13T09:00:00+08:00' }) // 相对日期的基准变了
    expect(ds.calls).toHaveLength(3)
    await extractAssignment(ctx, INPUT, { force: true })
    expect(ds.calls).toHaveLength(4)
    expect(existsSync(join(ctx.paths.cache, 'extractions.json'))).toBe(true)

    // 新的上下文（如重启应用）从文件读缓存
    const ds2 = fakeDeepseek(() => AI_REPLY)
    const ctx2 = testContext(root, { fetch: ds2.fetch })
    expect((await extractAssignment(ctx2, INPUT)).title).toBe('万有引力')
    expect(ds2.calls).toHaveLength(0)
  })

  it.each([
    [401, 'DeepSeek API Key 无效'],
    [402, 'DeepSeek 账户余额不足'],
    [429, 'DeepSeek 请求过于频繁'],
    [500, 'DeepSeek 请求失败（500）']
  ])('HTTP %i → %s，且不缓存', async (status, message) => {
    root = makeTempDir()
    const ds = fakeDeepseek(() => new Response('{"error":{"message":"x"}}', { status }))
    const ctx = testContext(root, { fetch: ds.fetch })
    setKey(ctx)
    await expect(extractAssignment(ctx, INPUT)).rejects.toThrow(message)
    expect(cachedExtraction(ctx, INPUT)).toBeNull()
  })

  it('网络错误、未配置 Key', async () => {
    root = makeTempDir()
    const failing = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    const ctx = testContext(root, { fetch: failing })
    setKey(ctx)
    await expect(extractAssignment(ctx, INPUT)).rejects.toThrow('无法连接 DeepSeek，请检查网络后重试')

    setKey(ctx, null)
    await expect(extractAssignment(ctx, INPUT)).rejects.toThrow('请先在设置里填写 DeepSeek API Key')
  })

  it('无法解析的内容', async () => {
    root = makeTempDir()
    const ctx = testContext(root, { fetch: fakeDeepseek(() => '这不是 JSON').fetch })
    setKey(ctx)
    await expect(extractAssignment(ctx, INPUT)).rejects.toThrow('DeepSeek 返回的内容无法解析')
  })
})

describe('testDeepseek', () => {
  let root = ''
  afterEach(() => removeDir(root))

  it('未配置 Key', async () => {
    root = makeTempDir()
    const ds = fakeDeepseek()
    const ctx = testContext(root, { fetch: ds.fetch })
    expect(await testDeepseek(ctx)).toEqual({ ok: false, message: '尚未填写 API Key' })
    expect(ds.calls).toHaveLength(0)
  })

  it('发极小请求并报告结果', async () => {
    root = makeTempDir()
    const ds = fakeDeepseek(() => 'ok')
    const ctx = testContext(root, { fetch: ds.fetch })
    setKey(ctx)
    expect(await testDeepseek(ctx)).toEqual({ ok: true, message: '连接成功（deepseek-flash）' })
    // 和提取时的请求方式一样（DeepSeek 官方用 JSON 模式，提示词里要有 json）；deepseek-flash 先思考，max_tokens 要留够
    expect(ds.calls[0].body).toMatchObject({ model: 'deepseek-flash', max_tokens: 1024, response_format: { type: 'json_object' } })
    expect(JSON.stringify(ds.calls[0].body.messages)).toContain('json')
  })

  it('Key 无效', async () => {
    root = makeTempDir()
    const ctx = testContext(root, { fetch: fakeDeepseek(() => new Response('unauthorized', { status: 401 })).fetch })
    setKey(ctx, 'sk-bad')
    // 附上接口返回的原文
    expect(await testDeepseek(ctx)).toEqual({ ok: false, message: 'DeepSeek API Key 无效：unauthorized' })
  })
})
