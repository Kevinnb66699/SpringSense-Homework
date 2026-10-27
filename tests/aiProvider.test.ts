import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDeepseekKey, type AppContext } from '../src/main/core/context'
import { extractAssignment, listAiModels, testDeepseek } from '../src/main/core/extractor'
import { activeAiProvider, normalizeAiBaseUrl as normalizeProviderUrl } from '../src/main/core/aiProvider'
import { updateDeepseek } from '../src/main/core/settings'
import { makeTempDir, removeDir, testContext } from './helpers/fixtures'

let root = ''
beforeEach(() => { root = makeTempDir('ai-provider-') })
afterEach(() => removeDir(root))
function configured(fetchImpl?: typeof fetch): AppContext {
  const ctx = testContext(root, { fetch: fetchImpl })
  updateDeepseek(ctx, { apiKey: 'official-secret' })
  return ctx
}
function addRelay(ctx: AppContext): string {
  updateDeepseek(ctx, { createProvider: true, name: '我的中转站', baseUrl: 'https://relay.example/v1', model: 'relay-model', apiKey: 'relay-secret', jsonMode: false })
  return ctx.config.get().deepseek.providers!.find(p => p.id !== 'official')!.id
}
function modelFetch(): { fetch: typeof fetch; calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = []
  return { calls, fetch: (async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} })
    return Response.json({ data: [{ id: 'z-model' }, { id: 'a-model' }, { id: 'a-model' }, {}, { id: 123 }] })
  }) as typeof fetch }
}

describe('供应商配置隔离', () => {
  it('新建及编辑供应商不会切换当前供应商或覆盖官方 Key，显式启用才切换', () => {
    const ctx = configured(), id = addRelay(ctx)
    expect(activeAiProvider(ctx).id).toBe('official')
    expect(getDeepseekKey(ctx)).toBe('official-secret')
    updateDeepseek(ctx, { providerId: id, model: 'new-model', apiKey: 'relay-key-2' })
    expect(getDeepseekKey(ctx)).toBe('official-secret')
    updateDeepseek(ctx, { activateProvider: id })
    expect(getDeepseekKey(ctx)).toBe('relay-key-2')
    expect(activeAiProvider(ctx).model).toBe('new-model')
    expect(ctx.config.get().deepseek.model).toBe('deepseek-flash')
    updateDeepseek(ctx, { providerId: 'official', apiKey: 'official-key-2' })
    expect(getDeepseekKey(ctx)).toBe('relay-key-2')
    updateDeepseek(ctx, { activateProvider: 'official' })
    expect(getDeepseekKey(ctx)).toBe('official-key-2')
  })

  it('不保存未填完整的供应商，草稿不能启用', () => {
    const ctx = configured(), before = structuredClone(ctx.config.get().deepseek)
    expect(() => updateDeepseek(ctx, { createProvider: true, name: '待配置' })).toThrow()
    expect(ctx.config.get().deepseek).toEqual(before)
    expect(() => updateDeepseek(ctx, { activateProvider: 'new' })).toThrow()
    expect(getDeepseekKey(ctx)).toBe('official-secret')
  })

  it('按表单一次保存：字段填写顺序无关，非法提交不留下部分改动', () => {
    const ctx = configured(), before = structuredClone(ctx.config.get().deepseek)
    expect(() => updateDeepseek(ctx, { createProvider: true, apiKey: 'new-secret', name: '失败草稿', baseUrl: 'https://valid.example/v1', model: '  ' })).toThrow()
    expect(ctx.config.get().deepseek).toEqual(before)
    const id = addRelay(ctx)
    updateDeepseek(ctx, { providerId: id, apiKey: 'typed-first', model: 'picked-later', baseUrl: 'https://other.example/v1', name: '新地址' })
    updateDeepseek(ctx, { activateProvider: id })
    expect(getDeepseekKey(ctx)).toBe('typed-first')
    expect(activeAiProvider(ctx)).toMatchObject({ model: 'picked-later', baseUrl: 'https://other.example/v1' })
  })

  it('更换 API 地址必须重新填写 Key，清空和删除只影响目标供应商', () => {
    const ctx = configured(), id = addRelay(ctx)
    updateDeepseek(ctx, { providerId: id, baseUrl: 'https://new.example/v1' })
    expect(ctx.config.get().deepseek.providers!.find(p => p.id === id)?.apiKeyEnc).toBeNull()
    expect(getDeepseekKey(ctx)).toBe('official-secret')
    updateDeepseek(ctx, { providerId: id, apiKey: 'replacement' })
    updateDeepseek(ctx, { activateProvider: id })
    updateDeepseek(ctx, { providerId: 'official', apiKey: null })
    expect(getDeepseekKey(ctx)).toBe('replacement')
    updateDeepseek(ctx, { removeProvider: id })
    expect(activeAiProvider(ctx).id).toBe('official')
    expect(getDeepseekKey(ctx)).toBeNull()
  })
})

describe('接口地址更改', () => {
  it('同域名更换 API 路径也清除旧 Key', () => {
    const ctx = configured(), id = addRelay(ctx)
    updateDeepseek(ctx, { providerId: id, baseUrl: 'https://relay.example/other/v1' })
    expect(ctx.config.get().deepseek.providers!.find(p => p.id === id)?.apiKeyEnc).toBeNull()
    expect(getDeepseekKey(ctx)).toBe('official-secret')
  })
})

describe('模型列表及请求安全', () => {
  it('未填写新供应商地址时不发出请求', async () => {
    const stub = modelFetch(), ctx = configured(stub.fetch)
    expect((await listAiModels(ctx, { providerId: 'new', apiKey: 'draft-key' })).ok).toBe(false)
    expect(stub.calls).toHaveLength(0)
  })

  it('连接错误保留诊断说明但隐藏回显的 Key', async () => {
    const ctx = configured((async () => Response.json({ error: { message: 'Model Not Exist; Bearer official-secret' } }, { status: 400 })) as typeof fetch)
    const result = await testDeepseek(ctx)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('Model Not Exist')
    expect(result.message).not.toContain('official-secret')
  })

  it('只使用指定供应商的 Key，模型列表去重排序，不跟随重定向', async () => {
    const stub = modelFetch(), ctx = configured(stub.fetch), id = addRelay(ctx)
    expect(await listAiModels(ctx, { providerId: id })).toMatchObject({ ok: true, models: ['a-model', 'z-model'] })
    expect(stub.calls).toHaveLength(1)
    expect(stub.calls[0]).toMatchObject({ url: 'https://relay.example/v1/models', init: { redirect: 'error', headers: { Authorization: 'Bearer relay-secret' } } })
    expect(getDeepseekKey(ctx)).toBe('official-secret')
  })

  it('未保存、缺少 Key、地址改动、无效供应商均不回退到官方 Key', async () => {
    const stub = modelFetch(), ctx = configured(stub.fetch), id = addRelay(ctx)
    for (const opts of [
      { providerId: 'new', baseUrl: 'https://draft.example/v1' },
      { providerId: id, baseUrl: 'https://changed.example/v1' },
      { providerId: 'missing' }
    ]) expect((await listAiModels(ctx, opts)).ok).toBe(false)
    expect(stub.calls).toHaveLength(0)
    expect((await listAiModels(ctx, { providerId: 'new', baseUrl: 'https://draft.example/v1', apiKey: 'draft-key' })).ok).toBe(true)
    expect(stub.calls[0].init.headers).toMatchObject({ Authorization: 'Bearer draft-key' })
    expect(ctx.config.get().deepseek.providers).toHaveLength(1)
  })

  it('HTTP 与网络错误不回显上游正文、地址或密钥', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('Bearer official-secret', { status: 401 })).mockRejectedValueOnce(new Error('network official-secret'))
    const ctx = configured(fetchImpl)
    const http = await listAiModels(ctx), network = await testDeepseek(ctx)
    expect(http.ok).toBe(false)
    expect(network.ok).toBe(false)
    expect(JSON.stringify([http, network])).not.toContain('official-secret')
    expect(fetchImpl.mock.calls[1][1]?.redirect).toBe('error')
  })

  it('JSON 模式开关影响实际请求，关闭后仍能解析 JSON 文本', async () => {
    const bodies: Record<string, unknown>[] = []
    const ctx = configured((async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json({ choices: [{ message: { content: '{"is_assignment":true,"title":"模型输出"}' } }] })
    }) as typeof fetch)
    const id = addRelay(ctx)
    updateDeepseek(ctx, { activateProvider: id })
    const input = { courseName: '课程', dir: 'assignment-01', readme: '# 作业', files: [], publishedAt: null, deadlineWrittenAt: null, now: '2026-10-19T06:00:00.000Z' }
    expect((await extractAssignment(ctx, input, { force: true })).title).toBe('模型输出')
    expect(bodies[0].model).toBe('relay-model')
    expect(bodies[0]).not.toHaveProperty('response_format')
    updateDeepseek(ctx, { providerId: id, jsonMode: true })
    await extractAssignment(ctx, input, { force: true })
    expect(bodies[1].response_format).toEqual({ type: 'json_object' })
  })
})

describe('供应商 API 地址', () => {
  it.each([
    [' https://relay.example/v1/chat/completions/ ', 'https://relay.example/v1'],
    ['https://relay.example/v1/models', 'https://relay.example/v1'],
    ['http://127.0.0.1:11434/v1', 'http://127.0.0.1:11434/v1'],
    ['http://localhost:8080/v1', 'http://localhost:8080/v1'],
    ['http://[::1]:8080/v1', 'http://[::1]:8080/v1']
  ])('规范化 %s', (input, expected) => expect(normalizeProviderUrl(input)).toBe(expected))
  it.each(['http://relay.example/v1', 'https://user:pass@relay.example/v1', 'file:///tmp/key', 'https://relay.example/v1?key=secret', 'https://relay.example/v1#key', 'not-a-url'])('拒绝不安全的地址 %s', input => expect(() => normalizeProviderUrl(input)).toThrow())
})
