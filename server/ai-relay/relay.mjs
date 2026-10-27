// SpringSense Homework 的免费 AI 转发（服务器上运行，见同目录的 README.md）。
// 应用里没填自己的 Key 时，AI 请求发到 https://homework.jiling.chat/ai/v1/chat/completions，这里换上服务器上的 DeepSeek Key 转给 DeepSeek：
// - 固定模型（deepseek-flash），只放行文字消息和少数几个参数，限制大小，不支持流式；
// - 每台电脑（应用生成的随机编号，放在 Authorization: Bearer ss-<32 位十六进制> 里）和每个 IP 每天限次数，每个 IP 每分钟限次数、每天限 token，
//   全站每天限 token（按 DeepSeek 返回的实际用量算；结果不明的按估计算），计数写进文件，重启不清零；
// - 只记次数和 token 数，不记请求内容。
// 不依赖第三方包（Node 20），只监听本机端口，由 nginx 转过来（X-Real-IP 是用户的 IP）。
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const DEFAULTS = {
  model: 'deepseek-flash',
  upstream: 'https://api.deepseek.com',
  deviceDaily: 60,
  ipDaily: 2000,
  ipPerMinute: 60,
  /** 一个 IP 每天最多用全站的这么多（编号是应用自己生成的，一个人换着编号刷也只能用掉这些；学校的网络里全班可能是同一个 IP，所以给得宽） */
  ipDailyTokens: 2_000_000,
  globalDailyTokens: 5_000_000,
  maxConcurrent: 16,
  maxBodyBytes: 1024 * 1024,
  maxInputChars: 150_000,
  maxMessages: 100,
  /** 思考也算在 max_tokens 里：太小会只有思考没有回答（应用的「测试连接」发 20），所以有下限 */
  minTokens: 1024,
  maxTokens: 16384,
  /** 应用最多等 3 分钟（AI 检查）：再多等一会儿就放弃，被放弃的请求不会一直占着名额 */
  upstreamTimeoutMs: 200_000,
  /** 一天里最多记这么多台电脑 / 这么多个 IP（换着编号刷的时候内存不会一直涨） */
  maxTracked: 100_000
}

const DEVICE_RE = /^ss-[0-9a-f]{32}$/
const ROLES = new Set(['system', 'user', 'assistant'])
/** 这些错误说明请求根本没发到 DeepSeek（连不上、找不到地址、证书不对）：不算用量 */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])
const HANDSHAKE = /^(CERT_|UNABLE_TO_(GET|VERIFY)_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|ERR_TLS_CERT_ALTNAME_INVALID$|ERR_SSL_WRONG_VERSION_NUMBER$)/
/** fetch 失败时请求肯定没发出去：连接阶段的错误，或者本地的异常（网络错误都带 cause，超时是 TimeoutError） */
const notSent = (err) => {
  const code = err?.cause?.code
  return code ? NOT_SENT.has(code) || HANDSHAKE.test(code) : err?.name !== 'TimeoutError'
}

/** 北京时间的日期（YYYY-MM-DD）：额度每天北京时间 0 点重置 */
export function beijingDay(ms) {
  return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10)
}

/** 应用里显示的中文说明放在 OpenAI 格式的 error.message 里 */
function sendJson(res, status, body, headers = {}) {
  if (res.headersSent || res.destroyed) return
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text), ...headers })
  res.end(text)
}
const fail = (res, status, code, message, headers) => sendJson(res, status, { error: { message, type: 'relay_error', code } }, headers)

class RelayError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

/**
 * 校验应用发来的请求体，换成发给 DeepSeek 的请求体（只带放行的字段，模型固定）。
 * 返回 { body, chars }；不合格抛 RelayError
 */
export function upstreamBody(raw, limits = DEFAULTS) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new RelayError(400, 'bad_request', '请求格式不对')
  if (raw.stream) throw new RelayError(400, 'bad_request', '免费 AI 不支持流式输出')
  const messages = raw.messages
  if (!Array.isArray(messages) || !messages.length || messages.length > limits.maxMessages) throw new RelayError(400, 'bad_request', '请求格式不对（messages）')
  let chars = 0
  const out = []
  for (const m of messages) {
    // 只放行文字（图片等其它内容会贵很多）
    if (!m || typeof m !== 'object' || !ROLES.has(m.role) || typeof m.content !== 'string') throw new RelayError(400, 'bad_request', '免费 AI 只支持文字消息')
    chars += m.content.length
    out.push({ role: m.role, content: m.content })
  }
  if (chars > limits.maxInputChars) throw new RelayError(413, 'too_long', `发送的内容太长（${chars} 字，免费 AI 一次最多 ${limits.maxInputChars} 字）`)
  const body = { model: limits.model, messages: out, stream: false }
  const type = raw.response_format?.type
  if (type === 'json_object' || type === 'text') body.response_format = { type }
  if (typeof raw.temperature === 'number' && raw.temperature >= 0 && raw.temperature <= 2) body.temperature = raw.temperature
  const asked = Number.isInteger(raw.max_tokens) && raw.max_tokens > 0 ? raw.max_tokens : limits.maxTokens
  body.max_tokens = Math.min(limits.maxTokens, Math.max(limits.minTokens, asked))
  return { body, chars }
}

function emptyDay(day) {
  return { day, tokens: 0, requests: 0, devices: new Map(), ips: new Map(), ipTokens: new Map() }
}

const counts = (o) => new Map(Object.entries(o && typeof o === 'object' ? o : {}).filter(([, v]) => Number.isFinite(v) && v > 0))

/** 读保存的计数：不是今天的（或读不了）就从零开始 */
function loadState(path, day) {
  if (!path) return emptyDay(day)
  try {
    const s = JSON.parse(readFileSync(path, 'utf8'))
    if (s.day !== day) return emptyDay(day)
    return { day, tokens: Number(s.tokens) || 0, requests: Number(s.requests) || 0, devices: counts(s.devices), ips: counts(s.ips), ipTokens: counts(s.ipTokens) }
  } catch {
    return emptyDay(day)
  }
}

/**
 * opts：apiKey（DeepSeek 的 Key）；fetch、now 可换（测试）；statePath：计数文件（null = 只在内存里）；log：每个请求一行；
 * 其余同 DEFAULTS（覆盖默认的额度，数字要是非负整数）。
 */
export function createRelay(opts) {
  const limits = { ...DEFAULTS }
  for (const [k, v] of Object.entries(opts)) {
    if (!(k in DEFAULTS) || v === undefined) continue
    if (typeof DEFAULTS[k] === 'number' && !(Number.isInteger(v) && v >= 0)) throw new Error(`${k} 要是非负整数，现在是 ${JSON.stringify(v)}`)
    limits[k] = v
  }
  if (!opts.apiKey) throw new Error('缺少 DeepSeek API Key')
  const doFetch = opts.fetch ?? globalThis.fetch
  const now = opts.now ?? Date.now
  const log = opts.log ?? ((line) => console.log(line))
  const statePath = opts.statePath ?? null
  let state = loadState(statePath, beijingDay(now()))
  let dirty = false
  /** 正在进行的请求预先占着的 token（输入字数 + max_tokens）：并发的请求不会一起冲过额度 */
  let reserved = 0
  const ipReserved = new Map()
  let active = 0
  /** 正在读请求体的请求（读进内存之前先限个数，大请求体一起来不会把内存撑爆） */
  let reading = 0
  /** IP → 最近一分钟里的请求时间 */
  const recent = new Map()

  const today = () => {
    const day = beijingDay(now())
    if (state.day !== day) {
      state = emptyDay(day)
      dirty = true
    }
    return state
  }
  const bump = (map, key, by) => {
    const n = (map.get(key) ?? 0) + by
    if (n > 0) map.set(key, n)
    else map.delete(key)
    dirty = true
  }

  function flush() {
    if (!statePath || !dirty) return
    dirty = false
    const s = today()
    const text = JSON.stringify({
      day: s.day,
      tokens: s.tokens,
      requests: s.requests,
      devices: Object.fromEntries(s.devices),
      ips: Object.fromEntries(s.ips),
      ipTokens: Object.fromEntries(s.ipTokens)
    })
    try {
      mkdirSync(dirname(statePath), { recursive: true })
      writeFileSync(`${statePath}.tmp`, text)
      renameSync(`${statePath}.tmp`, statePath)
    } catch (err) {
      dirty = true
      log(`state write failed: ${err.message}`)
    }
  }

  /** 每分钟限次数：返回 false = 超了 */
  function allowMinute(ip, t) {
    const list = (recent.get(ip) ?? []).filter((x) => t - x < 60_000)
    if (list.length >= limits.ipPerMinute) {
      recent.set(ip, list)
      return false
    }
    list.push(t)
    recent.set(ip, list)
    // 很久没来的 IP 不留着
    if (recent.size > limits.maxTracked) for (const [k, v] of recent) if (!v.some((x) => t - x < 60_000)) recent.delete(k)
    return true
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length'])
      if (declared > limits.maxBodyBytes) return reject(new RelayError(413, 'too_long', '发送的内容太长'))
      const chunks = []
      let size = 0
      req.on('data', (c) => {
        size += c.length
        // 超了就不再存（剩下的读掉丢弃；nginx 那边也限制了 1M）
        if (size > limits.maxBodyBytes) return reject(new RelayError(413, 'too_long', '发送的内容太长'))
        chunks.push(c)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })
  }

  const QUOTA_DEVICE = () => `这台电脑今天的免费 AI 次数（${limits.deviceDaily} 次）用完了，明天再试；也可以在设置里填自己的 DeepSeek Key`
  /** 只看次数的限额（读请求体前后各查一次：读的时候别的请求可能已经记上了） */
  function countLimit(s, device, ip, dev) {
    if ((s.devices.get(device) ?? 0) >= limits.deviceDaily) return { status: 429, code: 'quota_device', dev, message: QUOTA_DEVICE() }
    if ((s.ips.get(ip) ?? 0) >= limits.ipDaily) return { status: 429, code: 'quota_ip', dev, message: '这个网络今天的免费 AI 次数用完了，明天再试；也可以在设置里填自己的 DeepSeek Key' }
    if ((!s.devices.has(device) && s.devices.size >= limits.maxTracked) || (!s.ips.has(ip) && s.ips.size >= limits.maxTracked))
      return { status: 429, code: 'quota_global', dev, message: '今天用免费 AI 的人太多了，明天再试；也可以在设置里填自己的 DeepSeek Key' }
    return null
  }

  /** meta.charged：这次记上的用量（日志用） */
  async function chat(req, ip, meta) {
    const device = DEVICE_RE.exec(/^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '')?.[0]
    if (!device) return { status: 401, code: 'bad_device', message: '请把 SpringSense Homework 更新到最新版本后再用免费 AI' }
    const dev = device.slice(3, 9)
    // 先查不用读请求体就能查的
    const early = countLimit(today(), device, ip, dev)
    if (early) return early
    if (reading + active >= limits.maxConcurrent * 2) return { status: 503, code: 'busy', dev, message: '免费 AI 现在用的人太多，请稍后再试', headers: { 'Retry-After': '10' } }
    if (!allowMinute(ip, now())) return { status: 429, code: 'rate_ip', dev, message: '请求太频繁了，过一分钟再试' }
    let raw
    reading++
    try {
      raw = JSON.parse(await readBody(req))
    } catch (err) {
      if (err instanceof RelayError) throw Object.assign(err, { dev })
      throw Object.assign(new RelayError(400, 'bad_request', '请求格式不对'), { dev })
    } finally {
      reading--
    }
    const { body, chars } = upstreamBody(raw, limits)
    // 这次最多会用掉的：输入（按字数估计）+ 输出上限
    const hold = chars + body.max_tokens
    const s = today()
    // 全站额度（连同正在进行的）：今天用完了，谁都不能再用
    if (s.tokens + reserved + hold > limits.globalDailyTokens)
      return { status: 429, code: 'quota_global', dev, message: '今天的免费 AI 额度已经用完了，明天再试；也可以在设置里填自己的 DeepSeek Key' }
    if ((s.ipTokens.get(ip) ?? 0) + (ipReserved.get(ip) ?? 0) + hold > limits.ipDailyTokens)
      return { status: 429, code: 'quota_ip', dev, message: '这个网络今天的免费 AI 额度用完了，明天再试；也可以在设置里填自己的 DeepSeek Key' }
    const late = countLimit(s, device, ip, dev)
    if (late) return late
    if (active >= limits.maxConcurrent) return { status: 503, code: 'busy', dev, message: '免费 AI 现在用的人太多，请稍后再试', headers: { 'Retry-After': '10' } }

    // 先记上次数和预计用量（并发的请求不会一起冲过限额）
    bump(s.devices, device, 1)
    bump(s.ips, ip, 1)
    reserved += hold
    ipReserved.set(ip, (ipReserved.get(ip) ?? 0) + hold)
    active++
    /** 实际（或估计的）用量；refund：确定 DeepSeek 没有算（没发出去、它直接报错），退回次数 */
    let used = 0
    let ok = false
    let refund = false
    try {
      let up
      try {
        // 应用那边断开了也不停：DeepSeek 已经在算了，等它算完拿到实际用量记上
        up = await doFetch(`${limits.upstream}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opts.apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(limits.upstreamTimeoutMs)
        })
      } catch (err) {
        const cause = err?.cause?.code ?? err?.name ?? 'error'
        if (notSent(err)) {
          refund = true
          return { status: 502, code: 'upstream_unreachable', dev, note: cause, message: '连不上 DeepSeek，请稍后再试' }
        }
        // 超时、连接中途断了：可能已经算了，按估计记上
        used = hold
        const timedOut = err?.name === 'TimeoutError'
        return { status: timedOut ? 504 : 502, code: timedOut ? 'upstream_timeout' : 'upstream_error', dev, note: cause, message: timedOut ? 'DeepSeek 太久没有回应，请稍后再试' : 'DeepSeek 出错了，请稍后再试' }
      }
      let text
      try {
        text = await up.text()
      } catch (err) {
        // 回答到一半（排队时它先回 200 再慢慢给内容）超时或断了：按估计记上
        used = hold
        return { status: 504, code: 'upstream_timeout', dev, note: `upstream ${up.status} ${err?.name ?? ''}`, message: 'DeepSeek 太久没有回应，请稍后再试' }
      }
      let data = null
      try {
        data = JSON.parse(text)
      } catch {
        data = null
      }
      const usage = data?.usage?.total_tokens
      if (Number.isFinite(usage) && usage > 0) used = usage
      if (up.ok && data && Array.isArray(data.choices)) {
        ok = true
        // 返回了内容却没说用了多少：按估计记上
        if (!used) used = hold
        // 思考过程应用用不上，不传回去（省流量）
        for (const c of data.choices) if (c?.message) delete c.message.reasoning_content
        return { status: 200, json: data, dev }
      }
      if (up.ok) {
        used ||= hold
        return { status: 502, code: 'upstream_error', dev, note: 'upstream 200 unreadable', message: 'DeepSeek 返回的内容不对，请稍后再试' }
      }
      // DeepSeek 直接报错的请求不收费：退回次数
      refund = true
      // Key 失效、余额不足：不把原因告诉用户，日志里有
      if (up.status === 401 || up.status === 402 || up.status === 403)
        return { status: 503, code: 'upstream_unavailable', dev, note: `upstream ${up.status}`, message: '免费 AI 暂时不能用，请稍后再试；也可以在设置里填自己的 DeepSeek Key' }
      if (up.status === 429) return { status: 503, code: 'upstream_busy', dev, message: 'DeepSeek 现在太忙，请稍后再试', headers: { 'Retry-After': '30' } }
      if (up.status === 400 || up.status === 422) {
        const why = typeof data?.error?.message === 'string' ? data.error.message.slice(0, 300) : ''
        return { status: 400, code: 'upstream_rejected', dev, message: `DeepSeek 没有接受这个请求${why ? `：${why}` : ''}` }
      }
      return { status: 502, code: 'upstream_error', dev, note: `upstream ${up.status}`, message: `DeepSeek 出错了（${up.status}），请稍后再试` }
    } finally {
      active--
      reserved -= hold
      const left = (ipReserved.get(ip) ?? 0) - hold
      if (left > 0) ipReserved.set(ip, left)
      else ipReserved.delete(ip)
      meta.charged = used
      const st = today()
      // 跨过了 0 点：昨天的用量不算到今天
      if (st === s) {
        if (used) {
          st.tokens += used
          bump(st.ipTokens, ip, used)
        }
        if (ok) st.requests++
        else if (refund && !used) {
          bump(st.devices, device, -1)
          bump(st.ips, ip, -1)
        }
        dirty = true
      }
    }
  }

  async function handle(req, res) {
    const started = now()
    // 只监听本机，前面一定是 nginx：用户的 IP 在 X-Real-IP 里
    const forwarded = String(req.headers['x-real-ip'] ?? '').trim()
    const ip = forwarded && forwarded.length <= 45 && /^[0-9a-fA-F.:]+$/.test(forwarded) ? forwarded : (req.socket.remoteAddress ?? 'unknown')
    const path = (req.url ?? '').split('?')[0]
    const meta = { charged: 0 }
    let r
    try {
      if (path === '/ai/v1/chat/completions') {
        if (req.method !== 'POST') r = { status: 405, code: 'method', message: '只支持 POST' }
        else r = await chat(req, ip, meta)
      } else if (path === '/ai/v1/models' && req.method === 'GET') {
        r = { status: 200, json: { object: 'list', data: [{ id: limits.model, object: 'model', owned_by: 'springsense' }] } }
      } else if (path === '/ai/v1/health' && req.method === 'GET') {
        r = { status: 200, json: { ok: true } }
      } else {
        r = { status: 404, code: 'not_found', message: '没有这个接口' }
      }
    } catch (err) {
      r = err instanceof RelayError ? { status: err.status, code: err.code, message: err.message, dev: err.dev } : { status: 500, code: 'internal', message: '转发服务出错了，请稍后再试', note: String(err?.stack ?? err) }
    }
    if (r.json) sendJson(res, r.status, r.json)
    else fail(res, r.status, r.code, r.message, r.headers)
    if (path === '/ai/v1/chat/completions' || r.status >= 500)
      log(`${new Date(started).toISOString()} ${r.status} ${r.code ?? 'ok'} ip=${ip} dev=${r.dev ?? '-'} tokens=${meta.charged} ms=${now() - started}${r.note ? ` ${r.note}` : ''}`)
  }

  return {
    handle,
    flush,
    /** 退出前：还没结束的请求按预计用量记上（可能已经算了），保存计数 */
    close() {
      const s = today()
      if (reserved > 0) {
        log(`stopping: ${active} request(s) still running, charged ${reserved} tokens (estimate)`)
        s.tokens += reserved
        for (const [ip, n] of ipReserved) bump(s.ipTokens, ip, n)
        dirty = true
      }
      flush()
    },
    /** 今天的计数（测试和日志用） */
    stats: () => {
      const s = today()
      return { day: s.day, tokens: s.tokens, requests: s.requests, devices: s.devices.size, ips: s.ips.size, reserved, active, reading }
    },
    limits
  }
}

/** 环境变量里的数字：只写数字；写错了（5M、5,000,000、5_000_000）就不启动，不能悄悄变成不限或别的数 */
function int(name, value) {
  const v = value?.trim()
  if (v === undefined || v === '') return undefined
  if (!/^\d+$/.test(v)) throw new Error(`${name} 只能写数字（如 5000000），现在是 ${JSON.stringify(v)}`)
  return Number(v)
}

/** 直接运行（systemd）：Key 和额度从环境变量读，见 README.md */
function main() {
  if (typeof fetch !== 'function' || typeof AbortSignal.timeout !== 'function') throw new Error('需要 Node 20 或更新的版本')
  const env = process.env
  const relay = createRelay({
    apiKey: env.DEEPSEEK_API_KEY?.trim(),
    statePath: env.STATE_DIRECTORY ? join(env.STATE_DIRECTORY.split(':')[0], 'usage.json') : null,
    deviceDaily: int('RELAY_DEVICE_DAILY', env.RELAY_DEVICE_DAILY),
    ipDaily: int('RELAY_IP_DAILY', env.RELAY_IP_DAILY),
    ipPerMinute: int('RELAY_IP_PER_MINUTE', env.RELAY_IP_PER_MINUTE),
    ipDailyTokens: int('RELAY_IP_DAILY_TOKENS', env.RELAY_IP_DAILY_TOKENS),
    globalDailyTokens: int('RELAY_GLOBAL_DAILY_TOKENS', env.RELAY_GLOBAL_DAILY_TOKENS)
  })
  const port = int('RELAY_PORT', env.RELAY_PORT) ?? 8742
  const server = createServer((req, res) => {
    relay.handle(req, res).catch((err) => {
      console.error(err)
      fail(res, 500, 'internal', '转发服务出错了，请稍后再试')
    })
  })
  server.requestTimeout = 320_000
  server.headersTimeout = 30_000
  const timer = setInterval(() => relay.flush(), 15_000)
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    clearInterval(timer)
    // 等正在进行的请求结束（最多 10 秒），没结束的按预计用量记上，再保存
    const exit = () => {
      relay.close()
      process.exit(0)
    }
    server.close(exit)
    setTimeout(exit, 10_000).unref()
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  server.listen(port, '127.0.0.1', () => console.log(`ai-relay listening on 127.0.0.1:${port} limits=${JSON.stringify(relay.limits)}`))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (err) {
    console.error(`ai-relay 没能启动：${err.message}`)
    process.exit(1)
  }
}
