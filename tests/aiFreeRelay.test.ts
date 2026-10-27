// 免费 AI（服务器上的 DeepSeek 转发，见 server/ai-relay）：没有能用的 Key 时自动用它，不用 Key，按这台电脑的随机编号限额
import { afterEach, describe, expect, it } from 'vitest'
import { createSettingsApi } from '../src/main/api/settings'
import { activeAiProvider, aiRelayFromEnv, RELAY_BASE_URL } from '../src/main/core/aiProvider'
import { listAssignments, reextractAssignment, scheduleExtraction } from '../src/main/core/assignments'
import { getDeepseekKey } from '../src/main/core/context'
import { extractAssignment, listAiModels, testDeepseek, type ExtractInput } from '../src/main/core/extractor'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const RELAY_URL = 'https://relay.test/ai/v1'

interface Call {
  url: string
  auth: string | undefined
  body: Record<string, unknown> | null
}

function fakeAi(reply?: (call: Call) => Response | undefined): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = []
  const fn = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const headers = (init.headers ?? {}) as Record<string, string>
    const call: Call = { url: String(input), auth: headers.Authorization, body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null }
    calls.push(call)
    const r = reply?.(call)
    if (r) return r
    if (call.url.endsWith('/models')) return Response.json({ data: [{ id: 'deepseek-flash' }] })
    return Response.json({ choices: [{ message: { content: JSON.stringify({ is_assignment: true, title: '作业', deadline: null }) } }] })
  }
  return { fetch: fn as typeof fetch, calls }
}

const INPUT: ExtractInput = {
  courseName: '2026-PHY1',
  dir: 'assignment-02',
  readme: '# 作业 2\n',
  files: ['README.md'],
  publishedAt: '2026-10-01T10:00:00+08:00',
  deadlineWrittenAt: null,
  now: '2026-10-02T10:00:00+08:00'
}

let root = ''
afterEach(() => removeDir(root))

function setup(fetchImpl?: typeof fetch, aiRelayUrl: string | null = RELAY_URL): { ctx: TestContext; api: ReturnType<typeof createSettingsApi> } {
  root = makeTempDir('ai-free-')
  const ctx = testContext(root, { fetch: fetchImpl, aiRelayUrl })
  return { ctx, api: createSettingsApi(ctx) }
}
const changed = (ctx: TestContext): number => ctx.events.filter((e) => e.type === 'assignments-changed').length

describe('免费 AI 的地址', () => {
  it('默认是线上的；off 关掉；http 只允许本机', () => {
    expect(aiRelayFromEnv({})).toBe(RELAY_BASE_URL)
    expect(RELAY_BASE_URL).toBe('https://homework.jiling.chat/ai/v1')
    expect(aiRelayFromEnv({ SPRINGSENSE_AI_RELAY_URL: 'off' })).toBeNull()
    expect(aiRelayFromEnv({ SPRINGSENSE_AI_RELAY_URL: 'http://127.0.0.1:9123/ai/v1/' })).toBe('http://127.0.0.1:9123/ai/v1')
    expect(aiRelayFromEnv({ SPRINGSENSE_AI_RELAY_URL: 'http://evil.example.com/ai/v1' })).toBeNull()
    expect(aiRelayFromEnv({ SPRINGSENSE_AI_RELAY_URL: 'not a url' })).toBeNull()
  })
})

describe('什么时候用免费 AI', () => {
  it('没填 Key：自动用免费 AI；它的「Key」是这台电脑的随机编号，生成一次就一直用', async () => {
    const { ctx, api } = setup()
    expect(activeAiProvider(ctx)).toMatchObject({ id: 'free', baseUrl: RELAY_URL, model: 'deepseek-flash', jsonMode: true })
    const id = getDeepseekKey(ctx)
    expect(id).toMatch(/^ss-[0-9a-f]{32}$/)
    expect(getDeepseekKey(ctx)).toBe(id)
    expect(ctx.config.get().deepseek.relayDevice).toBe(id)
    const view = (await api.get()).deepseek
    expect(view).toMatchObject({ id: 'free', providerId: 'free', providerName: '免费 AI', free: true, official: false, hasKey: true, model: 'deepseek-flash' })
    expect(view.providers.map((p) => [p.id, p.free])).toEqual([
      ['official', false],
      ['free', true]
    ])
    // 别的电脑（另一份配置）是另一个编号
    const other = testContext(`${root}/other`, { aiRelayUrl: RELAY_URL })
    expect(getDeepseekKey(other)).not.toBe(id)
  })

  it('填了 DeepSeek 官方的 Key 就用官方的（作业重新识别）；清掉 Key、或重装后读不出来，又回到免费 AI', async () => {
    const { ctx, api } = setup()
    const before = changed(ctx)
    // 设置页里没选别的供应商时，改 Key 改的是 DeepSeek 官方，不是免费 AI
    await api.setDeepseek({ apiKey: 'sk-mine' })
    expect(activeAiProvider(ctx).id).toBe('official')
    expect(getDeepseekKey(ctx)).toBe('sk-mine')
    expect(changed(ctx)).toBe(before + 1)
    expect((await api.get()).deepseek).toMatchObject({ providerId: 'official', free: false })
    await api.setDeepseek({ providerId: 'official', apiKey: null })
    expect(activeAiProvider(ctx).id).toBe('free')
    // 读不出来的 Key（新装的应用签名不同，钥匙串不给读）
    await api.setDeepseek({ apiKey: 'sk-mine' })
    expect(activeAiProvider(ctx).id).toBe('official')
    ctx.secrets = {
      ...ctx.secrets,
      decrypt: () => {
        throw new Error('无法解密')
      }
    }
    expect(activeAiProvider(ctx).id).toBe('free')
  })

  it('有 Key 也可以手动设为免费 AI；免费 AI 不能改、不能删', async () => {
    const { ctx, api } = setup()
    await api.setDeepseek({ apiKey: 'sk-mine' })
    await api.setDeepseek({ activateProvider: 'free' })
    expect(activeAiProvider(ctx).id).toBe('free')
    await expect(api.setDeepseek({ providerId: 'free', apiKey: 'sk-x' })).rejects.toThrow('免费 AI 不用设置')
    await expect(api.setDeepseek({ model: 'deepseek-v4-pro' })).rejects.toThrow('免费 AI 不用设置')
    await expect(api.setDeepseek({ removeProvider: 'free' })).rejects.toThrow('免费 AI 不能删除')
    expect(ctx.config.get().deepseek.apiKeyEnc).not.toBeNull()
    await api.setDeepseek({ activateProvider: 'official' })
    expect(activeAiProvider(ctx).id).toBe('official')
  })

  it('选的自定义供应商被删掉后：没有官方 Key 就用免费 AI', async () => {
    const { ctx, api } = setup()
    await api.addAiProvider({ name: '中转站', baseUrl: 'https://relay.example.com/v1', apiKey: 'sk-relay', model: 'gpt-4o-mini' })
    expect(activeAiProvider(ctx).name).toBe('中转站')
    const id = ctx.config.get().deepseek.providerId!
    await api.setDeepseek({ removeProvider: id })
    expect(activeAiProvider(ctx).id).toBe('free')
  })

  it('关掉免费 AI（测试、SPRINGSENSE_AI_RELAY_URL=off）：和以前一样，没有 Key 就不调用 AI', () => {
    const { ctx } = setup(undefined, null)
    expect(activeAiProvider(ctx).id).toBe('official')
    expect(getDeepseekKey(ctx)).toBeNull()
    expect(ctx.config.get().deepseek.relayDevice).toBeUndefined()
  })
})

describe('哪些内容会自动发给免费 AI', () => {
  it('只发课程库里老师的作业说明：没有课程库的课程（读的是你自己的仓库）不自动识别；填了自己的 Key 照常识别', async () => {
    const { ctx, api } = setup()
    const fixture = await createCourseFixture(root)
    await cloneFixtureCourse(ctx, fixture)
    // 每份作业的识别状态（去重）
    const extraction = async (): Promise<string[]> => [...new Set((await listAssignments(ctx)).map((a) => a.extraction))]
    expect(await extraction()).toEqual(['pending'])
    ctx.config.update((c) => {
      c.courses = c.courses.map((x) => ({ ...x, upstreamUrl: null, upstreamSource: null }))
    })
    expect(await extraction()).toEqual(['skipped'])
    expect(new Set((await listAssignments(ctx)).map((a) => a.time.ai))).toEqual(new Set(['skipped']))
    await api.setDeepseek({ apiKey: 'sk-mine' })
    expect(await extraction()).toEqual(['pending'])
  })

  it('后台识别进行到一半换成了免费 AI（清掉了 Key）：没有课程库的课程剩下的不发', async () => {
    let cleared = false
    const ai = fakeAi((c) => {
      // 第一个发给 DeepSeek 官方的请求回来前，学生清掉了自己的 Key
      if (!cleared && c.url.startsWith('https://api.deepseek.com')) {
        cleared = true
        ctx.config.update((x) => {
          x.deepseek.apiKeyEnc = null
        })
      }
      return undefined
    })
    const { ctx, api } = setup(ai.fetch)
    const files: Record<string, string> = { 'README.md': '# 课\n' }
    for (let i = 1; i <= 8; i++) files[`hw-${i}/answer.md`] = `# 我的答案 ${i}\n`
    await cloneFixtureCourse(ctx, await createCourseFixture(root, files))
    ctx.config.update((c) => {
      c.courses = c.courses.map((x) => ({ ...x, upstreamUrl: null, upstreamSource: null }))
    })
    await api.setDeepseek({ apiKey: 'sk-mine' })
    await scheduleExtraction(ctx)
    expect(cleared).toBe(true)
    expect(ai.calls.filter((c) => c.url.startsWith(RELAY_URL))).toHaveLength(0)
    expect(ai.calls.length).toBeLessThan(8)
  })

  it('没有课程库的课程：「重新 AI 提取」不发给免费 AI，说明原因', async () => {
    const ai = fakeAi()
    const { ctx } = setup(ai.fetch)
    await cloneFixtureCourse(ctx, await createCourseFixture(root))
    ctx.config.update((c) => {
      c.courses = c.courses.map((x) => ({ ...x, upstreamUrl: null, upstreamSource: null }))
    })
    const key = (await listAssignments(ctx))[0].key
    await expect(reextractAssignment(ctx, key)).rejects.toThrow('不会发给免费 AI')
    expect(ai.calls).toHaveLength(0)
  })
})

describe('通过免费 AI 发请求', () => {
  it('识别作业：发到转发地址，带这台电脑的编号，模型 deepseek-flash、JSON 模式', async () => {
    const ai = fakeAi()
    const { ctx } = setup(ai.fetch)
    const r = await extractAssignment(ctx, INPUT)
    expect(r.title).toBe('作业')
    expect(ai.calls).toHaveLength(1)
    expect(ai.calls[0]).toMatchObject({ url: `${RELAY_URL}/chat/completions`, auth: `Bearer ${getDeepseekKey(ctx)}` })
    expect(ai.calls[0].body).toMatchObject({ model: 'deepseek-flash', response_format: { type: 'json_object' } })
  })

  it('转发服务的说明原样显示（次数用完了等）；不是它的格式时（服务停了）说暂时不能用', async () => {
    let reply = (): Response =>
      Response.json({ error: { message: '这台电脑今天的免费 AI 次数（60 次）用完了，明天再试；也可以在设置里填自己的 DeepSeek Key', code: 'quota_device' } }, { status: 429 })
    const ai = fakeAi(() => reply())
    const { ctx } = setup(ai.fetch)
    await expect(extractAssignment(ctx, INPUT)).rejects.toThrow('这台电脑今天的免费 AI 次数（60 次）用完了')
    reply = () => new Response('<html><title>502 Bad Gateway</title></html>', { status: 502 })
    await expect(extractAssignment(ctx, INPUT)).rejects.toThrow('免费 AI 暂时不能用（502），请稍后再试；也可以在设置里填自己的 DeepSeek Key')
  })

  it('测试连接、拉取模型列表也走转发；测试失败时不提示关掉 JSON 模式', async () => {
    let fail = false
    const ai = fakeAi((c) => (fail && c.url.endsWith('/chat/completions') ? Response.json({ error: { message: '请求格式不对' } }, { status: 400 }) : undefined))
    const { ctx } = setup(ai.fetch)
    expect(await testDeepseek(ctx)).toEqual({ ok: true, message: '连接成功（deepseek-flash）' })
    expect(await listAiModels(ctx, { providerId: 'free' })).toMatchObject({ ok: true, models: ['deepseek-flash'] })
    expect(ai.calls.map((c) => c.url)).toEqual([`${RELAY_URL}/chat/completions`, `${RELAY_URL}/models`])
    fail = true
    const r = await testDeepseek(ctx)
    expect(r.ok).toBe(false)
    expect(r.message).toContain('请求格式不对')
    expect(r.message).not.toContain('JSON 模式')
  })
})
