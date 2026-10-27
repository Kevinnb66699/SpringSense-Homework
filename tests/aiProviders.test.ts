// AI 供应商：DeepSeek 官方 + 自定义的兼容 OpenAI 接口的供应商（添加、切换、修改、删除、拉取模型、测试、提取）
import { afterEach, describe, expect, it } from 'vitest'
import { createSettingsApi } from '../src/main/api/settings'
import { normalizeAiBaseUrl } from '../src/main/core/aiProvider'
import { extractionFailures } from '../src/main/core/assignments'
import { getDeepseekKey } from '../src/main/core/context'
import { extractAssignment, listAiModels, testDeepseek, type ExtractInput } from '../src/main/core/extractor'
import { makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

interface Call {
  url: string
  auth: string | undefined
  body: Record<string, unknown> | null
}

/** 假的 AI 接口：/models 返回 models，/chat/completions 返回一段 JSON；reply 可以改写响应 */
function fakeAi(opts: { models?: unknown; reply?: (call: Call) => Response | undefined } = {}): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = []
  const fn = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const headers = (init.headers ?? {}) as Record<string, string>
    const call: Call = { url: String(input), auth: headers.Authorization, body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null }
    calls.push(call)
    const r = opts.reply?.(call)
    if (r) return r
    if (call.url.endsWith('/models')) return Response.json(opts.models ?? { data: [{ id: 'gpt-4o-mini' }, { id: 'qwen-plus' }, { id: 'gpt-4o-mini' }] })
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

const RELAY = { name: '学校中转站', baseUrl: 'https://relay.example.com/v1/', apiKey: ' sk-relay ', model: ' gpt-4o-mini ' }

let root = ''
afterEach(() => removeDir(root))

function setup(fetchImpl?: typeof fetch): { ctx: TestContext; api: ReturnType<typeof createSettingsApi> } {
  root = makeTempDir('ai-')
  const ctx = testContext(root, { fetch: fetchImpl })
  return { ctx, api: createSettingsApi(ctx) }
}

const changed = (ctx: TestContext): number => ctx.events.filter((e) => e.type === 'assignments-changed').length

describe('normalizeAiBaseUrl', () => {
  it('only https, http only on this machine; no credentials, query or hash; trims endpoint paths', () => {
    expect(normalizeAiBaseUrl(' https://relay.example.com/v1/ ')).toBe('https://relay.example.com/v1')
    expect(normalizeAiBaseUrl('https://relay.example.com/v1/chat/completions')).toBe('https://relay.example.com/v1')
    expect(normalizeAiBaseUrl('https://relay.example.com/v1/models')).toBe('https://relay.example.com/v1')
    expect(normalizeAiBaseUrl('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434/v1')
    expect(normalizeAiBaseUrl('http://localhost:8080')).toBe('http://localhost:8080')
    expect(() => normalizeAiBaseUrl('http://relay.example.com/v1')).toThrow('https')
    expect(() => normalizeAiBaseUrl('https://relay.example.com/v1?group=x')).toThrow('参数')
    expect(() => normalizeAiBaseUrl('https://user:pass@relay.example.com')).toThrow('账号密码')
    expect(() => normalizeAiBaseUrl('file:///etc/passwd')).toThrow('https')
    expect(() => normalizeAiBaseUrl('relay.example.com/v1')).toThrow('接口地址无效')
  })
})

describe('AI providers', () => {
  it('existing DeepSeek settings keep working: the official provider lives in the old fields', async () => {
    const { ctx, api } = setup()
    await api.setDeepseek({ apiKey: 'sk-official', model: 'deepseek-reasoner' })
    const view = (await api.get()).deepseek
    expect(view).toMatchObject({ id: 'official', official: true, hasKey: true, model: 'deepseek-reasoner', baseUrl: 'https://api.deepseek.com', providerId: 'official' })
    expect(view.providers).toHaveLength(1)
    expect(ctx.config.get().deepseek).toMatchObject({ model: 'deepseek-reasoner', baseUrl: 'https://api.deepseek.com' })
    expect(ctx.config.get().deepseek.providers).toBeUndefined()
    // 官方的名称、地址、JSON 模式不能改
    await expect(api.setDeepseek({ baseUrl: 'https://evil.example.com' })).rejects.toThrow('不能修改')
    await expect(api.setDeepseek({ name: 'x' })).rejects.toThrow('不能修改')
    await expect(api.setDeepseek({ jsonMode: false })).rejects.toThrow('不能修改')
    expect(ctx.config.get().deepseek.baseUrl).toBe('https://api.deepseek.com')
  })

  it('adding a provider validates everything first, then saves and switches to it; DeepSeek settings stay untouched', async () => {
    const { ctx, api } = setup()
    await api.setDeepseek({ apiKey: 'sk-official' })
    const before = changed(ctx)
    await expect(api.addAiProvider({ ...RELAY, name: ' ' })).rejects.toThrow('名称')
    await expect(api.addAiProvider({ ...RELAY, baseUrl: 'http://relay.example.com' })).rejects.toThrow('https')
    await expect(api.addAiProvider({ ...RELAY, model: '' })).rejects.toThrow('模型')
    // 校验失败什么都不改
    expect(ctx.config.get().deepseek.providers).toBeUndefined()
    expect(getDeepseekKey(ctx)).toBe('sk-official')

    const view = (await api.addAiProvider(RELAY)).deepseek
    expect(view).toMatchObject({ official: false, name: '学校中转站', baseUrl: 'https://relay.example.com/v1', model: 'gpt-4o-mini', hasKey: true, jsonMode: true })
    expect(view.providers.map((p) => p.name)).toEqual(['DeepSeek 官方', '学校中转站'])
    expect(getDeepseekKey(ctx)).toBe('sk-relay')
    expect(changed(ctx)).toBe(before + 1)
    // 旧版本只认的顶层字段仍然是 DeepSeek 官方的
    expect(ctx.config.get().deepseek).toMatchObject({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' })
    expect(ctx.secrets.decrypt(ctx.config.get().deepseek.apiKeyEnc!)).toBe('sk-official')
  })

  it('editing, switching and removing; every change of the provider in use reloads assignments', async () => {
    const { ctx, api } = setup()
    await api.setDeepseek({ apiKey: 'sk-official' })
    const relay = (await api.addAiProvider(RELAY)).deepseek.id

    let n = changed(ctx)
    await api.setDeepseek({ model: 'qwen-plus' })
    expect(changed(ctx)).toBe(++n)
    // 同一个主机换路径也要重新填写 Key，避免发到另一接口
    await api.setDeepseek({ name: '  新名字 ', baseUrl: 'https://relay.example.com/v2/chat/completions', jsonMode: false })
    expect(changed(ctx)).toBe(++n)
    expect((await api.get()).deepseek).toMatchObject({ name: '新名字', baseUrl: 'https://relay.example.com/v2', model: 'qwen-plus', jsonMode: false, hasKey: false })
    // 换了主机：旧 Key 不会自动发给新地址，要重新填写
    expect((await api.setDeepseek({ baseUrl: 'https://relay2.example.com/v1' })).deepseek).toMatchObject({ baseUrl: 'https://relay2.example.com/v1', hasKey: false })
    // 地址和新 Key 一起改：用新 Key
    expect((await api.setDeepseek({ baseUrl: 'https://relay3.example.com/v1', apiKey: 'sk-relay' })).deepseek.hasKey).toBe(true)
    n = changed(ctx)
    await expect(api.setDeepseek({ baseUrl: 'http://relay.example.com' })).rejects.toThrow('https')
    await expect(api.setDeepseek({ name: ' ' })).rejects.toThrow('名称')
    // 什么都没变不发事件
    await api.setDeepseek({ apiKey: '' })
    expect(changed(ctx)).toBe(n)

    await api.selectAiProvider('official')
    expect(changed(ctx)).toBe(++n)
    expect(getDeepseekKey(ctx)).toBe('sk-official')
    await expect(api.selectAiProvider('nope')).rejects.toThrow('找不到')
    await api.selectAiProvider(relay)
    expect(getDeepseekKey(ctx)).toBe('sk-relay')

    await expect(api.removeAiProvider('official')).rejects.toThrow('不能删除')
    const view = (await api.removeAiProvider(relay)).deepseek
    expect(view).toMatchObject({ id: 'official', official: true, hasKey: true })
    expect(view.providers).toHaveLength(1)
    expect(ctx.config.get().deepseek.providers).toEqual([])
  })

  it('switching to a provider without a key makes assignments wait for one; switching back resumes', async () => {
    const { ctx, api } = setup()
    await api.setDeepseek({ apiKey: 'sk-official' })
    expect((await api.addAiProvider({ ...RELAY, apiKey: undefined })).deepseek.hasKey).toBe(false)
    expect(getDeepseekKey(ctx)).toBeNull()
    expect((await api.selectAiProvider('official')).deepseek.hasKey).toBe(true)
  })

  it('extraction failures are dropped when the provider, model or address changes', async () => {
    const { ctx, api } = setup()
    await api.setDeepseek({ apiKey: 'sk-official' })
    extractionFailures(ctx).set('a', '失败')
    await api.setDeepseek({ apiKey: '' })
    expect(extractionFailures(ctx).get('a')).toBe('失败')
    await api.setDeepseek({ model: 'deepseek-reasoner' })
    expect(extractionFailures(ctx).size).toBe(0)
    extractionFailures(ctx).set('a', '失败')
    await api.addAiProvider(RELAY)
    expect(extractionFailures(ctx).size).toBe(0)
  })

  it('a config written by the first build of this feature is repaired on start', async () => {
    root = makeTempDir('ai-')
    const ctx0 = testContext(root)
    // 那个版本把当前供应商（中转站，http）复制进了顶层，DeepSeek 官方的真实设置在列表里
    ctx0.config.update((c) => {
      c.deepseek.baseUrl = 'http://relay.example.com/v1'
      c.deepseek.apiKeyEnc = ctx0.secrets.encrypt('sk-relay')
      c.deepseek.model = 'gpt-4o-mini'
      c.deepseek.providerId = 'custom-1'
      c.deepseek.providers = [
        { id: 'official', name: 'DeepSeek 官方', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', apiKeyEnc: ctx0.secrets.encrypt('sk-official'), jsonMode: true },
        { id: 'custom-1', name: '中转站', baseUrl: 'http://relay.example.com/v1', model: 'gpt-4o-mini', apiKeyEnc: ctx0.secrets.encrypt('sk-relay'), jsonMode: true }
      ]
    })
    // 重新启动
    const ai = fakeAi()
    const ctx = testContext(root, { fetch: ai.fetch })
    const api = createSettingsApi(ctx)
    // 还原出来的官方模型是以前的默认值 deepseek-chat，顺带换成 deepseek-flash
    expect(ctx.config.get().deepseek).toMatchObject({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' })
    expect(ctx.config.get().deepseek.providers?.map((p) => p.id)).toEqual(['custom-1'])
    // 中转站还是当前的，但它保存的 http 地址不能用：不发请求，提示改成 https
    expect((await api.testDeepseek()).message).toContain('中转站 的接口地址无效')
    expect(ai.calls).toHaveLength(0)
    await expect(extractAssignment(ctx, INPUT)).rejects.toThrow('接口地址无效')
    // 切回官方：用的是 DeepSeek 官方自己的 Key 和地址
    await api.selectAiProvider('official')
    expect(getDeepseekKey(ctx)).toBe('sk-official')
    await api.testDeepseek()
    expect(ai.calls[0]).toMatchObject({ url: 'https://api.deepseek.com/chat/completions', auth: 'Bearer sk-official' })
  })

  it('normalizing twice gives the same address', () => {
    for (const raw of ['https://relay.example.com/v1//chat/completions', 'https://relay.example.com/v1/models/chat/completions', 'https://relay.example.com/v1/chat/completions/models/']) {
      const once = normalizeAiBaseUrl(raw)
      expect(once).toBe('https://relay.example.com/v1')
      expect(normalizeAiBaseUrl(once)).toBe(once)
    }
  })

  it('repairing an early-build config keeps a key that an older version changed afterwards', async () => {
    root = makeTempDir('ai-')
    const ctx0 = testContext(root)
    ctx0.config.update((c) => {
      // 早期版本切到中转站后，用户又回到旧版本，在「DeepSeek」那里填了新的 Key（旧版本只改顶层字段）
      c.deepseek.baseUrl = 'https://relay.example.com/v1'
      c.deepseek.apiKeyEnc = ctx0.secrets.encrypt('sk-official-new')
      c.deepseek.model = 'deepseek-reasoner'
      c.deepseek.providerId = 'custom-1'
      c.deepseek.providers = [
        { id: 'official', name: 'DeepSeek 官方', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', apiKeyEnc: ctx0.secrets.encrypt('sk-official-old'), jsonMode: true },
        { id: 'custom-1', name: '中转站', baseUrl: 'https://relay.example.com/v1', model: 'gpt-4o-mini', apiKeyEnc: ctx0.secrets.encrypt('sk-relay'), jsonMode: true }
      ]
    })
    const ctx = testContext(root)
    await createSettingsApi(ctx).selectAiProvider('official')
    expect(getDeepseekKey(ctx)).toBe('sk-official-new')
    expect(ctx.config.get().deepseek).toMatchObject({ model: 'deepseek-reasoner', baseUrl: 'https://api.deepseek.com' })
  })

  it('the official model left at the old default deepseek-chat becomes deepseek-flash on start; other models stay', () => {
    root = makeTempDir('ai-')
    const ctx0 = testContext(root)
    ctx0.config.update((c) => {
      c.deepseek.apiKeyEnc = ctx0.secrets.encrypt('sk-official')
      c.deepseek.model = 'deepseek-chat'
      c.deepseek.providers = [{ id: 'custom-1', name: '中转站', baseUrl: 'https://relay.example.com/v1', model: 'deepseek-chat', apiKeyEnc: ctx0.secrets.encrypt('sk-relay'), jsonMode: true }]
    })
    // 重新启动：官方的换成 deepseek-flash 并写回配置文件，Key 不变；中转站的模型是用户自己填的，不动
    const ctx = testContext(root)
    expect(ctx.config.get().deepseek).toMatchObject({ model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com' })
    expect(getDeepseekKey(ctx)).toBe('sk-official')
    expect(ctx.config.get().deepseek.providers?.[0].model).toBe('deepseek-chat')
    expect(testContext(root).config.get().deepseek.model).toBe('deepseek-flash')
    // 用户选的其它模型不动
    for (const model of ['deepseek-v4-pro', 'deepseek-reasoner']) {
      ctx.config.update((c) => {
        c.deepseek.model = model
      })
      expect(testContext(root).config.get().deepseek.model).toBe(model)
    }
  })

  it('upgrading a provider address from http to https on the same host keeps its key', async () => {
    const { ctx, api } = setup()
    ctx.config.update((c) => {
      c.deepseek.providerId = 'custom-1'
      c.deepseek.providers = [{ id: 'custom-1', name: '中转站', baseUrl: 'http://relay.example.com/v1', model: 'm', apiKeyEnc: ctx.secrets.encrypt('sk-r'), jsonMode: true }]
    })
    expect((await api.setDeepseek({ baseUrl: 'https://relay.example.com/v1' })).deepseek.hasKey).toBe(true)
  })

  it('a stray ? or # at the end of an address is rejected', () => {
    expect(() => normalizeAiBaseUrl('https://relay.example.com/v1?')).toThrow('参数')
    expect(() => normalizeAiBaseUrl('https://relay.example.com/v1#')).toThrow('#')
  })
})

describe('requests go to the provider in use, the same way for test and extraction', () => {
  it('extraction uses the provider address, key, model and JSON mode', async () => {
    const ai = fakeAi()
    const { ctx, api } = setup(ai.fetch)
    await api.addAiProvider(RELAY)
    await extractAssignment(ctx, INPUT)
    expect(ai.calls[0]).toMatchObject({ url: 'https://relay.example.com/v1/chat/completions', auth: 'Bearer sk-relay' })
    expect(ai.calls[0].body).toMatchObject({ model: 'gpt-4o-mini', response_format: { type: 'json_object' } })

    await api.setDeepseek({ jsonMode: false })
    await extractAssignment(ctx, INPUT, { force: true })
    expect(ai.calls[1].body).not.toHaveProperty('response_format')
  })

  it('测试 sends what extraction sends, and suggests turning JSON mode off when the provider rejects it', async () => {
    const ai = fakeAi({ reply: (c) => (c.body && 'response_format' in c.body ? new Response('response_format not supported', { status: 400 }) : undefined) })
    const { api } = setup(ai.fetch)
    await api.addAiProvider(RELAY)
    const failed = await api.testDeepseek()
    expect(failed.ok).toBe(false)
    expect(failed.message).toContain('学校中转站 请求失败（400）')
    expect(failed.message).toContain('JSON 模式')
    await api.setDeepseek({ jsonMode: false })
    expect(await api.testDeepseek()).toEqual({ ok: true, message: '连接成功（gpt-4o-mini）' })
  })

  it('errors name the provider', async () => {
    const ai = fakeAi({ reply: () => new Response('no', { status: 401 }) })
    const { ctx, api } = setup(ai.fetch)
    await api.addAiProvider(RELAY)
    await expect(extractAssignment(ctx, INPUT)).rejects.toThrow('学校中转站 API Key 无效')
    const prose = fakeAi({ reply: (c) => (c.url.endsWith('/chat/completions') ? Response.json({ choices: [{ message: { content: '好的，截止时间是周日' } }] }) : undefined) })
    const ctx2 = testContext(`${root}/b`, { fetch: prose.fetch })
    await createSettingsApi(ctx2).addAiProvider(RELAY)
    await expect(extractAssignment(ctx2, INPUT)).rejects.toThrow('学校中转站 返回的内容无法解析')
  })

  it('an HTML error page from a gateway is reduced to its title, without the JSON-mode hint', async () => {
    const page = '<html><head><title>404 Not Found</title></head><body><h1>404 Not Found</h1><hr>nginx</body></html>'
    const ai = fakeAi({ reply: () => new Response(page, { status: 404 }) })
    const { api } = setup(ai.fetch)
    await api.addAiProvider(RELAY)
    expect((await api.testDeepseek()).message).toBe('学校中转站 请求失败（404）：404 Not Found')
  })

  it('测试 shows the provider error text; the JSON-mode hint is only for custom providers', async () => {
    const ai = fakeAi({ reply: () => new Response(JSON.stringify({ error: { message: 'Model Not Exist' } }), { status: 400 }) })
    const { api } = setup(ai.fetch)
    await api.setDeepseek({ apiKey: 'sk-official' })
    const official = await api.testDeepseek()
    expect(official.message).toBe('DeepSeek 请求失败（400）：Model Not Exist')
    await api.addAiProvider(RELAY)
    expect((await api.testDeepseek()).message).toBe('学校中转站 请求失败（400）：Model Not Exist。如果这个供应商不支持 JSON 模式，关掉「JSON 模式」再试')
  })
})

describe('listing models', () => {
  it('uses the saved address and key of the provider in use', async () => {
    const ai = fakeAi()
    const { api } = setup(ai.fetch)
    await api.addAiProvider(RELAY)
    expect(await api.listAiModels()).toEqual({ ok: true, models: ['gpt-4o-mini', 'qwen-plus'], message: '已拉取 2 个模型' })
    expect(ai.calls[0]).toMatchObject({ url: 'https://relay.example.com/v1/models', auth: 'Bearer sk-relay' })
    // 刚输入、还没保存的 Key：发给这个供应商保存的地址
    await api.listAiModels({ apiKey: 'sk-typed' })
    expect(ai.calls[1]).toMatchObject({ url: 'https://relay.example.com/v1/models', auth: 'Bearer sk-typed' })
  })

  it('a saved key is never sent to another address', async () => {
    const ai = fakeAi()
    const { api } = setup(ai.fetch)
    await api.setDeepseek({ apiKey: 'sk-official' })
    expect(await api.listAiModels({ baseUrl: 'https://attacker.example.com/v1' })).toMatchObject({ ok: false, message: '请先填写 API Key' })
    await expect(api.listAiModels({ baseUrl: 'http://attacker.example.com/x', apiKey: 'sk-typed' })).rejects.toThrow('https')
    expect(ai.calls).toHaveLength(0)
    // 新供应商（还没保存）：用一起输入的 Key
    await api.listAiModels({ baseUrl: 'https://relay.example.com/v1/', apiKey: 'sk-new' })
    expect(ai.calls[0]).toMatchObject({ url: 'https://relay.example.com/v1/models', auth: 'Bearer sk-new' })
  })

  it('reports failures plainly', async () => {
    root = makeTempDir('ai-')
    const ctx = testContext(root, { fetch: fakeAi({ models: { object: 'error' } }).fetch })
    await createSettingsApi(ctx).setDeepseek({ apiKey: 'sk-official' })
    expect(await listAiModels(ctx)).toMatchObject({ ok: false, message: '这个接口没有返回模型列表，可以直接填写模型名' })
    const failing = testContext(root, { fetch: fakeAi({ reply: () => new Response('no', { status: 401 }) }).fetch })
    await createSettingsApi(failing).setDeepseek({ apiKey: 'sk-official' })
    expect(await listAiModels(failing)).toMatchObject({ ok: false, message: '拉取失败（HTTP 401），请检查接口地址和 API Key' })
    const offline = testContext(root, {
      fetch: (async () => {
        throw new TypeError('fetch failed')
      }) as typeof fetch
    })
    await createSettingsApi(offline).setDeepseek({ apiKey: 'sk-official' })
    expect(await listAiModels(offline)).toMatchObject({ ok: false, message: '无法拉取模型列表，请检查网络和接口地址' })
    expect(await testDeepseek(offline)).toMatchObject({ ok: false })
  })
})
