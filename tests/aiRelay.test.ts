// 服务器上的免费 AI 转发（server/ai-relay/relay.mjs）：真的起一个 HTTP 服务，DeepSeek 换成假的 fetch
import { spawnSync } from 'node:child_process'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { beijingDay, createRelay, DEFAULTS } from '../server/ai-relay/relay.mjs'
import { makeTempDir, removeDir } from './helpers/fixtures'

const KEY = 'sk-server-secret-key-0123456789'
const DEVICE = `ss-${'a'.repeat(32)}`
const OTHER = `ss-${'b'.repeat(32)}`
const device = (c: string): string => `ss-${c.repeat(32)}`
/** 测试里把输出上限调小，预计用量（输入字数 + max_tokens）好算 */
const SMALL = { minTokens: 10, maxTokens: 100 }

interface Call {
  url: string
  auth: string
  body: Record<string, unknown>
  signal: AbortSignal | undefined
}

/** 假的 DeepSeek：记下请求，按 reply 回答 */
function fakeUpstream(reply: (call: Call) => Response | Promise<Response> = () => ok()) {
  const calls: Call[] = []
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const call = { url: String(url), auth: new Headers(init?.headers).get('authorization') ?? '', body: JSON.parse(String(init?.body)) as Record<string, unknown>, signal: init?.signal ?? undefined }
    calls.push(call)
    return reply(call)
  }) as typeof fetch
  return { calls, fetchFn }
}
const ok = (tokens = 100, content = '{"ok":true}'): Response =>
  Response.json({ model: 'deepseek-flash', choices: [{ message: { role: 'assistant', content, reasoning_content: '想了很久……' } }], usage: { total_tokens: tokens } })
/** 一个手动放行的闸 */
function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => {}
  const wait = new Promise<void>((r) => (open = r))
  return { wait, open }
}
const netError = (code: string): TypeError => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) })

let server: Server | null = null
let dirs: string[] = []
afterEach(async () => {
  // 测试中途失败时还有挂着的请求：直接断开
  server?.closeAllConnections()
  if (server) await new Promise<void>((r) => server!.close(() => r()))
  server = null
  for (const d of dirs) removeDir(d)
  dirs = []
})

async function start(opts: Parameters<typeof createRelay>[0]) {
  const relay = createRelay({ log: () => {}, ...opts })
  server = createServer((req, res) => void relay.handle(req, res))
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  const base = `http://127.0.0.1:${port}/ai/v1`
  const post = (body: unknown, o: { device?: string | null; ip?: string; raw?: string; signal?: AbortSignal } = {}) =>
    fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(o.device === null ? {} : { Authorization: `Bearer ${o.device ?? DEVICE}` }),
        'X-Real-IP': o.ip ?? '1.2.3.4'
      },
      body: o.raw ?? JSON.stringify(body),
      signal: o.signal
    })
  return { relay, base, port, post }
}
const msg = (content = '你好') => ({ messages: [{ role: 'user', content }] })
const errorOf = async (res: Response) => ((await res.json()) as { error: { code: string; message: string } }).error

describe('免费 AI 转发', () => {
  it('换上服务器的 Key、固定模型，只带放行的字段；max_tokens 有上下限；思考过程不传回去', async () => {
    const up = fakeUpstream()
    const { post, relay } = await start({ apiKey: KEY, fetch: up.fetchFn })
    const res = await post({
      model: 'deepseek-v4-pro',
      ...msg(),
      response_format: { type: 'json_object' },
      temperature: 0,
      max_tokens: 20,
      tools: [{ type: 'function' }],
      effort: 'max',
      n: 5
    })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { choices: { message: Record<string, unknown> }[] }
    expect(data.choices[0].message).toEqual({ role: 'assistant', content: '{"ok":true}' })
    expect(up.calls).toHaveLength(1)
    expect(up.calls[0].url).toBe('https://api.deepseek.com/chat/completions')
    expect(up.calls[0].auth).toBe(`Bearer ${KEY}`)
    expect(up.calls[0].body).toEqual({
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: '你好' }],
      stream: false,
      response_format: { type: 'json_object' },
      temperature: 0,
      max_tokens: DEFAULTS.minTokens
    })
    // 没给 max_tokens / 给得太大：用上限
    await post(msg())
    await post({ ...msg(), max_tokens: 10_000_000 })
    expect(up.calls[1].body.max_tokens).toBe(DEFAULTS.maxTokens)
    expect(up.calls[2].body.max_tokens).toBe(DEFAULTS.maxTokens)
    expect(relay.stats()).toMatchObject({ tokens: 300, requests: 3, devices: 1, ips: 1, reserved: 0, active: 0 })
  })

  it('不合格的请求不转给 DeepSeek：没有设备编号、流式、图片、太长、格式不对、别的接口', async () => {
    const up = fakeUpstream()
    const { post, base } = await start({ apiKey: KEY, fetch: up.fetchFn, maxInputChars: 100 })
    expect(await errorOf(await post(msg(), { device: null }))).toMatchObject({ code: 'bad_device', message: expect.stringContaining('更新到最新版本') })
    expect((await post(msg(), { device: 'ss-short' })).status).toBe(401)
    expect(await errorOf(await post({ ...msg(), stream: true }))).toMatchObject({ code: 'bad_request', message: '免费 AI 不支持流式输出' })
    const image = { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:,' } }] }] }
    expect(await errorOf(await post(image))).toMatchObject({ code: 'bad_request', message: '免费 AI 只支持文字消息' })
    expect((await post({ messages: [{ role: 'tool', content: 'x' }] })).status).toBe(400)
    expect((await post({ messages: [] })).status).toBe(400)
    const long = await post(msg('字'.repeat(101)))
    expect(long.status).toBe(413)
    expect((await errorOf(long)).message).toContain('101 字')
    expect((await post(null, { raw: '{not json' })).status).toBe(400)
    expect((await fetch(`${base}/chat/completions`)).status).toBe(405)
    expect((await fetch(`${base}/embeddings`, { method: 'POST' })).status).toBe(404)
    expect(up.calls).toHaveLength(0)
    // 模型列表、健康检查不用设备编号
    expect(await (await fetch(`${base}/models`)).json()).toMatchObject({ data: [{ id: 'deepseek-flash' }] })
    expect(await (await fetch(`${base}/health`)).json()).toEqual({ ok: true })
  })

  it('请求体超过上限：413，不转发', async () => {
    const up = fakeUpstream()
    const { post } = await start({ apiKey: KEY, fetch: up.fetchFn, maxBodyBytes: 1000 })
    const res = await post(msg('x'.repeat(5000)))
    expect(res.status).toBe(413)
    expect(up.calls).toHaveLength(0)
  })

  it('每台电脑每天限次数（别的电脑不受影响）；全站 token 用完后谁都不能用', async () => {
    const up = fakeUpstream(() => ok(400))
    const { post } = await start({ apiKey: KEY, fetch: up.fetchFn, deviceDaily: 3, globalDailyTokens: 2000, ...SMALL })
    for (let i = 0; i < 3; i++) expect((await post(msg())).status).toBe(200)
    const over = await post(msg())
    expect(over.status).toBe(429)
    expect(await errorOf(over)).toMatchObject({ code: 'quota_device', message: expect.stringContaining('3 次') })
    // 已经用了 1200：再一次（预计 102）放得下，用掉 400 → 1600；再一次 1600+102 也放得下 → 2000；再来就不行了
    expect((await post(msg(), { device: OTHER })).status).toBe(200)
    expect((await post(msg(), { device: OTHER })).status).toBe(200)
    const global = await post(msg(), { device: device('c') })
    expect(global.status).toBe(429)
    expect(await errorOf(global)).toMatchObject({ code: 'quota_global', message: expect.stringContaining('自己的 DeepSeek Key') })
    expect(up.calls).toHaveLength(5)
  })

  it('每个 IP 每天、每分钟限次数（同一个网络里的几台电脑一起算）', async () => {
    let t = Date.UTC(2026, 9, 27, 2)
    const up = fakeUpstream()
    const { post } = await start({ apiKey: KEY, fetch: up.fetchFn, now: () => t, ipPerMinute: 2, ipDaily: 3 })
    expect((await post(msg())).status).toBe(200)
    expect((await post(msg(), { device: OTHER })).status).toBe(200)
    expect(await errorOf(await post(msg()))).toMatchObject({ code: 'rate_ip' })
    // 别的 IP 不受影响
    expect((await post(msg(), { ip: '5.6.7.8' })).status).toBe(200)
    t += 61_000
    expect((await post(msg())).status).toBe(200)
    t += 61_000
    expect(await errorOf(await post(msg()))).toMatchObject({ code: 'quota_ip' })
  })

  it('一个 IP 换着编号刷也只能用掉它的那份 token；别的 IP 照常', async () => {
    const up = fakeUpstream(() => ok(1000))
    const { post } = await start({ apiKey: KEY, fetch: up.fetchFn, ipDailyTokens: 2500, ...SMALL })
    expect((await post(msg(), { device: device('1') })).status).toBe(200)
    expect((await post(msg(), { device: device('2') })).status).toBe(200)
    // 用了 2000：再一次预计 102，放得下；用完 3000 后就不行了
    expect((await post(msg(), { device: device('3') })).status).toBe(200)
    expect(await errorOf(await post(msg(), { device: device('4') }))).toMatchObject({ code: 'quota_ip', message: expect.stringContaining('这个网络今天的免费 AI 额度用完了') })
    expect((await post(msg(), { device: device('4'), ip: '5.6.7.8' })).status).toBe(200)
  })

  it('北京时间 0 点重置；计数写进文件，重启后接着算（第二天的不接着算）', async () => {
    const dir = makeTempDir('relay-state-')
    dirs.push(dir)
    const statePath = join(dir, 'usage.json')
    // 北京时间 2026-10-27 23:59
    let t = Date.UTC(2026, 9, 27, 15, 59)
    expect(beijingDay(t)).toBe('2026-10-27')
    const up = fakeUpstream(() => ok(50))
    const first = await start({ apiKey: KEY, fetch: up.fetchFn, now: () => t, statePath, deviceDaily: 2 })
    expect((await first.post(msg())).status).toBe(200)
    expect((await first.post(msg())).status).toBe(200)
    expect((await first.post(msg())).status).toBe(429)
    first.relay.flush()
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toMatchObject({ day: '2026-10-27', tokens: 100, requests: 2, devices: { [DEVICE]: 2 }, ipTokens: { '1.2.3.4': 100 } })
    // 重启（同一天）：还是用完了
    await new Promise<void>((r) => server!.close(() => r()))
    const again = await start({ apiKey: KEY, fetch: up.fetchFn, now: () => t, statePath, deviceDaily: 2 })
    expect((await again.post(msg())).status).toBe(429)
    expect(again.relay.stats()).toMatchObject({ tokens: 100, requests: 2 })
    // 过了 0 点
    t += 2 * 60_000
    expect((await again.post(msg())).status).toBe(200)
    expect(again.relay.stats()).toMatchObject({ day: '2026-10-28', tokens: 50, requests: 1 })
    again.relay.flush()
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toMatchObject({ day: '2026-10-28', tokens: 50 })
    expect(existsSync(`${statePath}.tmp`)).toBe(false)
  })

  it('DeepSeek 直接报错的不收费、不扣次数；Key 失效 / 余额不足不说原因、不泄露 Key；连不上（请求没发出去）也不扣', async () => {
    let next: () => Response | Promise<Response> = () => ok()
    const up = fakeUpstream(() => next())
    const logs: string[] = []
    const { post, relay } = await start({ apiKey: KEY, fetch: up.fetchFn, deviceDaily: 1, log: (l) => logs.push(l) })
    next = () => Response.json({ error: { message: `Authentication Fails, your api key: ${KEY} is invalid` } }, { status: 401 })
    let res = await post(msg())
    expect(res.status).toBe(503)
    const text = await res.text()
    expect(text).not.toContain(KEY)
    expect(text).toContain('免费 AI 暂时不能用')
    next = () => Response.json({ error: { message: 'Insufficient Balance' } }, { status: 402 })
    expect(await errorOf(await post(msg()))).toMatchObject({ code: 'upstream_unavailable' })
    next = () => new Response('rate limited', { status: 429 })
    res = await post(msg())
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('30')
    next = () => Response.json({ error: { message: 'Invalid max_tokens value' } }, { status: 400 })
    expect(await errorOf(await post(msg()))).toMatchObject({ code: 'upstream_rejected', message: 'DeepSeek 没有接受这个请求：Invalid max_tokens value' })
    next = () => new Response('<html>bad gateway</html>', { status: 502 })
    expect(await errorOf(await post(msg()))).toMatchObject({ code: 'upstream_error' })
    next = () => Promise.reject(netError('ECONNREFUSED'))
    expect(await errorOf(await post(msg()))).toMatchObject({ code: 'upstream_unreachable' })
    // 证书不对（握手就失败了）、本地的异常（不是网络错误）：也没发出去
    next = () => Promise.reject(netError('CERT_HAS_EXPIRED'))
    expect(await errorOf(await post(msg()))).toMatchObject({ code: 'upstream_unreachable' })
    next = () => Promise.reject(new TypeError('AbortSignal.timeout is not a function'))
    expect(await errorOf(await post(msg()))).toMatchObject({ code: 'upstream_unreachable' })
    // 上面都没扣次数、没算用量：这台电脑今天还能用一次
    expect(relay.stats()).toMatchObject({ tokens: 0, devices: 0 })
    next = () => ok()
    expect((await post(msg())).status).toBe(200)
    expect((await post(msg())).status).toBe(429)
    expect(relay.stats()).toMatchObject({ requests: 1, reserved: 0, active: 0 })
    // 日志里有原因，没有 Key、没有内容
    expect(logs.some((l) => l.includes('upstream 401'))).toBe(true)
    expect(logs.some((l) => l.includes('ECONNREFUSED'))).toBe(true)
    expect(logs.join('\n')).not.toContain(KEY)
    expect(logs.join('\n')).not.toContain('你好')
  })

  it('结果不明（超时、连接中途断了、回答读到一半、没说用量）：按预计用量记上，不退次数；日志里记的是记上的用量', async () => {
    let next: () => Response | Promise<Response> = () => ok()
    const up = fakeUpstream(() => next())
    const logs: string[] = []
    const { post, relay } = await start({ apiKey: KEY, fetch: up.fetchFn, log: (l) => logs.push(l), ...SMALL })
    // 预计用量 = 2 字 + max_tokens 100
    next = () => Promise.reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))
    const timedOut = await post(msg())
    expect(timedOut.status).toBe(504)
    expect(relay.stats()).toMatchObject({ tokens: 102, devices: 1 })
    next = () => Promise.reject(netError('ECONNRESET'))
    expect(await errorOf(await post(msg()))).toMatchObject({ code: 'upstream_error' })
    expect(relay.stats().tokens).toBe(204)
    // 排队时 DeepSeek 先回 200，内容一直没给完
    next = () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('\n'))
            c.error(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))
          }
        }),
        { status: 200 }
      )
    expect(await errorOf(await post(msg()))).toMatchObject({ code: 'upstream_timeout', message: 'DeepSeek 太久没有回应，请稍后再试' })
    expect(relay.stats().tokens).toBe(306)
    // 有回答但没说用量
    next = () => Response.json({ choices: [{ message: { content: '{}' } }] })
    expect((await post(msg())).status).toBe(200)
    expect(relay.stats()).toMatchObject({ tokens: 408, requests: 1, reserved: 0 })
    // 次数都没退
    expect(relay.stats().devices).toBe(1)
    expect(logs.filter((l) => l.includes('tokens=102'))).toHaveLength(4)
  })

  it('应用那边断开了：不停掉 DeepSeek 那边，等它算完按实际用量记上，次数不退', async () => {
    const g = gate()
    const up = fakeUpstream(async () => {
      await g.wait
      return ok(777)
    })
    const { post, relay } = await start({ apiKey: KEY, fetch: up.fetchFn, deviceDaily: 1 })
    const abort = new AbortController()
    const pending = post(msg('字'.repeat(1000)), { signal: abort.signal }).catch((e: Error) => e)
    await expect.poll(() => relay.stats().active).toBe(1)
    abort.abort()
    expect(await pending).toBeInstanceOf(Error)
    expect(up.calls[0].signal?.aborted).toBe(false)
    g.open()
    await expect.poll(() => relay.stats().active).toBe(0)
    expect(relay.stats()).toMatchObject({ tokens: 777, requests: 1, devices: 1, reserved: 0 })
    expect((await post(msg())).status).toBe(429)
  })

  it('预计用量包括输出上限：并发的请求一起算进全站额度，不会一起冲过去', async () => {
    const g = gate()
    const up = fakeUpstream(async () => {
      await g.wait
      return ok(10)
    })
    const { post, relay } = await start({ apiKey: KEY, fetch: up.fetchFn, maxConcurrent: 3, globalDailyTokens: 900, ...SMALL })
    // 每个占 300 字 + 100
    const a = post(msg('字'.repeat(300)))
    const b = post(msg('字'.repeat(300)), { device: OTHER })
    await expect.poll(() => relay.stats().active).toBe(2)
    expect(relay.stats().reserved).toBe(800)
    // 只有 1 字，但加上输出上限放不进 900
    const c = await post(msg('字'), { device: device('c') })
    expect(c.status).toBe(429)
    expect((await errorOf(c)).code).toBe('quota_global')
    g.open()
    expect((await a).status).toBe(200)
    expect((await b).status).toBe(200)
    expect(relay.stats()).toMatchObject({ tokens: 20, reserved: 0, active: 0 })
  })

  it('同时进行的请求太多：503 稍后再试；正在读的请求体也算（不把大请求体都读进内存）', async () => {
    const g = gate()
    const up = fakeUpstream(async () => {
      await g.wait
      return ok()
    })
    const { post, relay, port } = await start({ apiKey: KEY, fetch: up.fetchFn, maxConcurrent: 1 })
    const a = post(msg())
    await expect.poll(() => relay.stats().active).toBe(1)
    const busy = await post(msg(), { device: OTHER })
    expect(busy.status).toBe(503)
    expect(busy.headers.get('retry-after')).toBe('10')
    // 一个请求体只发了一半、一直不发完：它在读的时候（加上正在进行的 1 个）到了上限
    const slow = request({ port, method: 'POST', path: '/ai/v1/chat/completions', headers: { Authorization: `Bearer ${device('d')}`, 'Content-Type': 'application/json', 'Content-Length': '1000' } })
    slow.on('error', () => {})
    slow.write('{"messages":[')
    await expect.poll(() => relay.stats().reading).toBe(1)
    const blocked = await post(msg(), { device: device('e') })
    expect(blocked.status).toBe(503)
    slow.destroy()
    g.open()
    expect((await a).status).toBe(200)
  })

  it('退出前：还没结束的请求按预计用量记上并保存', async () => {
    const dir = makeTempDir('relay-close-')
    dirs.push(dir)
    const statePath = join(dir, 'usage.json')
    const g = gate()
    const up = fakeUpstream(async () => {
      await g.wait
      return ok()
    })
    const { post, relay } = await start({ apiKey: KEY, fetch: up.fetchFn, statePath, ...SMALL })
    const pending = post(msg('字'.repeat(50))).catch(() => null)
    await expect.poll(() => relay.stats().active).toBe(1)
    relay.close()
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toMatchObject({ tokens: 150, devices: { [DEVICE]: 1 }, ipTokens: { '1.2.3.4': 150 } })
    g.open()
    await pending
  })

  it('额度写错了不启动（不能悄悄变成不限或别的数）；没有 Key 不启动', () => {
    expect(() => createRelay({ apiKey: '' })).toThrow('缺少 DeepSeek API Key')
    expect(() => createRelay({ apiKey: KEY, globalDailyTokens: Number.NaN })).toThrow('globalDailyTokens 要是非负整数')
    expect(() => createRelay({ apiKey: KEY, deviceDaily: 1.5 })).toThrow('deviceDaily 要是非负整数')
    const script = join(__dirname, '..', 'server', 'ai-relay', 'relay.mjs')
    for (const bad of ['5,000,000', '5_000_000', '5M', '五百万']) {
      const r = spawnSync(process.execPath, [script], { env: { DEEPSEEK_API_KEY: KEY, RELAY_PORT: '0', RELAY_GLOBAL_DAILY_TOKENS: bad }, encoding: 'utf8', timeout: 10_000 })
      expect(r.status).toBe(1)
      expect(r.stderr).toContain('RELAY_GLOBAL_DAILY_TOKENS 只能写数字')
    }
  })
})
