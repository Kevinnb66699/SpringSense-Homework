// 用 DeepSeek 从作业 README 中提取标题、摘要、提交要求和截止时间；结果按内容哈希缓存
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { activeAiProvider, aiProviders, decryptProviderKey, normalizeAiBaseUrl, OFFICIAL_ID, RELAY_ID, requestBaseUrl, type AiProvider } from './aiProvider'
import type { AppContext } from './context'
import { beijingDate, beijingParts, toBeijingIso } from './deadlineRules'
import { UserError } from './errors'

export interface ExtractInput {
  courseName: string
  dir: string
  readme: string | null
  files: string[]
  publishedAt: string | null // 课程库中首次加入该文件夹的提交时间
  /**
   * 截止时间写入时间：README 里写截止时间的那一行（deadlineLine）以现在的文字首次出现在课程库的提交时间，找不到这一行时为 README 最后修改时间。
   * 相对日期（"本周日"）和没写年份的日期以它为基准，之后老师改 README 别处不会挪动截止时间；没有时用 publishedAt
   */
  deadlineWrittenAt: string | null
  now: string
}

export interface Extracted {
  isAssignment: boolean
  title: string
  summary: string | null
  requirements: string[]
  deadline: string | null // 带 +08:00 的 ISO
  deadlineText: string | null
  source: 'ai' | 'regex'
}

/** 提示词或结果处理方式变化时递增，使旧缓存失效 */
export const PROMPT_VERSION = '3'

const TIMEOUT_MS = 60000
const DAY = 24 * 3600e3
const WEEKDAY_NAMES = ['', '一', '二', '三', '四', '五', '六', '日']

const SYSTEM_PROMPT = `你是课程作业信息提取助手。用户会给出课程仓库里一个顶层文件夹的信息：课程名、文件夹名、文件夹发布时间、截止时间写入时间、相对日期的基准、当前时间、日历、文件列表和 README 全文。请提取结构化信息，只输出一个 JSON 对象，不要输出任何其它文字。

JSON 格式（字段必须齐全）：
{
  "is_assignment": true,
  "title": "万有引力",
  "summary": "用万有引力定律推导开普勒第三定律，并完成 3 道计算题。",
  "requirements": ["提交单个 Markdown 文件，命名为 assignment-04.md", "图片放在作业文件夹的 assets 目录"],
  "deadline": "2026-10-18T21:00:00+08:00",
  "deadline_text": "截止时间：本周日 21:00"
}

字段说明：
1. is_assignment：这个文件夹是否是需要学生完成并提交的作业、项目、实验、练习、测验或考试。共享代码、资料、数据、课件、讲义目录（如 CODE、data、slides、resources、docs）填 false。
2. title：中文主题，不超过 20 字。去掉"Assignment 1："、"作业 3："、"Project-2 -"这类编号前缀，只保留主题，例如"Assignment 1：微积分溯源"→"微积分溯源"。README 没有写主题时，用很短的一句话概括内容。英文标题译成中文。
3. summary：一句话说明这次要做什么，不超过 60 字。
4. requirements：提交格式、文件命名、存放位置等提交要求，最多 5 条，每条不超过 40 字；没有就输出 []。不要把截止时间或题目内容放进来。
5. deadline：提交截止时间，ISO 8601 格式并固定带 +08:00，例如 "2026-10-18T21:00:00+08:00"；找不到为 null。
6. deadline_text：README 中写截止时间的原文片段（照抄，不超过 60 字）；没有截止时间为 null。

截止时间规则（必须严格遵守）：
- 时区一律按北京时间（UTC+8）理解和输出。
- 相对日期（"本周日""这周五""下周三""明天""周五"）一律以用户消息中的【相对日期的基准】推算：通常是截止时间写入时间（README 里写截止时间的那一行最早出现的时间，老师之后改 README 别处不影响它；找不到这一行时为 README 最后修改时间）；截止时间写入时间未知时用文件夹发布时间，两者都未知才用当前时间。不要以当前时间为基准。一周从周一开始、到周日结束：
  · "本周X"/"这周X" = 基准时间所在那一周的星期X；
  · "下周X" = 基准时间所在周的下一周的星期X；
  · 只写"周X"/"星期X"（没有"本""这""下"）= 基准时间之后最近的那个星期X；
  · "明天"/"后天" = 基准日期加 1 天 / 2 天。
  用户消息附有基准时间所在周和下一周的日历，请直接查日历确定日期，不要自己推算星期几。
- 只有日期没有具体时刻 → 当天 23:59。"晚上 9 点" = 21:00，"中午 12 点" = 12:00。
- 日期没写年份 → 取基准时间当天或之后最近的那个日期（例如基准时间为 2026-12-20，"1 月 5 日"是 2027-01-05）。
- 有多个截止时间（如分阶段提交）时取最终提交的截止时间；补交、迟交的期限不算。
- 发布日期、上课 / 讲评 / 答疑时间、参考资料里的日期都不是截止时间。
- README 里没有写截止时间 → deadline 和 deadline_text 都为 null。绝对不要编造，也不要按常识推测（例如不要默认"一周后截止"）。`

/** 不含课程名：课程改名不需要重新提取 */
export function extractionCacheKey(input: ExtractInput): string {
  const parts = [PROMPT_VERSION, input.dir, input.readme ?? '', input.files.join('\n'), input.publishedAt ?? '', input.deadlineWrittenAt ?? '']
  return createHash('sha256').update(parts.join('\0')).digest('hex')
}

const caches = new WeakMap<AppContext, Record<string, Extracted>>()

function cacheFile(ctx: AppContext): string {
  return join(ctx.paths.cache, 'extractions.json')
}

function loadCache(ctx: AppContext): Record<string, Extracted> {
  let cache = caches.get(ctx)
  if (!cache) {
    try {
      const raw: unknown = JSON.parse(readFileSync(cacheFile(ctx), 'utf8'))
      cache = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, Extracted>) : {}
    } catch {
      cache = {}
    }
    caches.set(ctx, cache)
  }
  return cache
}

function saveCache(ctx: AppContext, cache: Record<string, Extracted>): void {
  mkdirSync(ctx.paths.cache, { recursive: true })
  const file = cacheFile(ctx)
  writeFileSync(`${file}.tmp`, JSON.stringify(cache), 'utf8')
  renameSync(`${file}.tmp`, file)
}

/** 只查缓存，不发请求 */
export function cachedExtraction(ctx: AppContext, input: ExtractInput): Extracted | null {
  return loadCache(ctx)[extractionCacheKey(input)] ?? null
}

function httpErrorMessage(name: string, status: number): string {
  if (status === 401) return `${name} API Key 无效`
  if (status === 402) return `${name} 账户余额不足`
  if (status === 429) return `${name} 请求过于频繁`
  return `${name} 请求失败（${status}）`
}

/** 免费 AI 转发返回的 {"error":{"message"}}（中文说明）；不是这个格式返回 null */
function relayMessage(detail: string): string | null {
  try {
    const m = (JSON.parse(detail) as { error?: { message?: unknown } }).error?.message
    return typeof m === 'string' && m.trim() ? m.trim().slice(0, 200) : null
  } catch {
    return null
  }
}

/** 请求体里和供应商有关的部分：提取和「测试」都用它，测试才能测出提取时会不会失败 */
export function providerOptions(p: AiProvider): Record<string, unknown> {
  return { model: p.model, ...(p.jsonMode ? { response_format: { type: 'json_object' } } : {}) }
}

/** 接口返回的 HTTP 状态码不是 2xx：status 给调用方按情况换说法（如 AI 检查的「内容太长」） */
export class AiHttpError extends UserError {
  constructor(
    message: string,
    public readonly status: number,
    detail?: string
  ) {
    super(message, detail)
  }
}

/** 取消了请求（opts.signal）时抛出 */
export const AI_CANCELLED = '已取消'

/**
 * 调用供应商的 /chat/completions（Key 只发给这个供应商自己保存的地址）。timeoutMs 默认 60 秒；signal 用来取消。
 * 失败抛 UserError：超时、连不上、取消（AI_CANCELLED）；HTTP 错误抛 AiHttpError（detail 是接口返回的原文，Key 已隐藏）
 */
export async function chat(
  ctx: AppContext,
  p: AiProvider,
  apiKey: string,
  body: Record<string, unknown>,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<unknown> {
  const baseUrl = requestBaseUrl(p)
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  let res: Response
  try {
    res = await ctx.fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal
    })
  } catch (err) {
    if (opts.signal?.aborted) throw new UserError(AI_CANCELLED)
    const timedOut = timeout.aborted || (err instanceof Error && err.name === 'TimeoutError')
    throw new UserError(timedOut ? `${p.name} 请求超时` : `无法连接 ${p.name}，请检查网络后重试`, undefined)
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).split(apiKey).join('[已隐藏 Key]')
    // 免费 AI 的报错本来就是给用户看的说明（今天的次数用完了、内容太长等）；不是它的格式（服务停了，nginx 回的错误页）就说暂时不能用
    const own = p.id === RELAY_ID ? (relayMessage(detail) ?? `免费 AI 暂时不能用（${res.status}），请稍后再试；也可以在设置里填自己的 DeepSeek Key`) : null
    throw new AiHttpError(own ?? httpErrorMessage(p.name, res.status), res.status, detail || undefined)
  }
  const data = await res.json().catch(() => null)
  if (opts.signal?.aborted) throw new UserError(AI_CANCELLED)
  if (data === null && timeout.aborted) throw new UserError(`${p.name} 请求超时`)
  return data
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** 2026-10-08 14:56（星期四，北京时间） */
function describeTime(date: Date): string {
  const p = beijingParts(date)
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}（星期${WEEKDAY_NAMES[p.weekday]}，北京时间）`
}

/** 基准时间所在周与下一周的日期表，避免模型自己推算星期几出错 */
function calendar(base: Date): string[] {
  const p = beijingParts(base)
  const monday = (beijingDate(p.year, p.month, p.day, 12, 0) as Date).getTime() - (p.weekday - 1) * DAY
  const week = (start: number): string =>
    Array.from({ length: 7 }, (_, i) => {
      const q = beijingParts(new Date(start + i * DAY))
      return `${q.year}-${pad(q.month)}-${pad(q.day)} 周${WEEKDAY_NAMES[q.weekday]}`
    }).join('，')
  return [`  本周：${week(monday)}`, `  下周：${week(monday + 7 * DAY)}`]
}

function validDate(iso: string | null): Date | null {
  const d = iso ? new Date(iso) : null
  return d && !Number.isNaN(d.getTime()) ? d : null
}

function buildUserMessage(input: ExtractInput): string {
  const now = validDate(input.now) ?? new Date()
  const published = validDate(input.publishedAt)
  const writtenAt = validDate(input.deadlineWrittenAt)
  const baseLabel = writtenAt ? '截止时间写入时间' : published ? '文件夹发布时间' : '当前时间'
  return [
    `课程：${input.courseName}`,
    `文件夹：${input.dir}`,
    `文件夹发布时间：${published ? describeTime(published) : '未知'}`,
    `截止时间写入时间：${writtenAt ? describeTime(writtenAt) : '未知'}`,
    `当前时间：${describeTime(now)}`,
    `相对日期的基准：${baseLabel}`,
    `日历（以${baseLabel}所在周为"本周"）：`,
    ...calendar(writtenAt ?? published ?? now),
    '文件列表：',
    ...(input.files.length ? input.files.map((f) => `  ${f}`) : ['  （无）']),
    input.readme ? `README 全文：\n<<<\n${input.readme}\n>>>` : 'README：（没有 README）'
  ].join('\n')
}

/** YYYY-MM-DD[(T| )HH:MM[:SS[.sss]][Z|±HH:MM]] */
const DEADLINE_FORMAT = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/i

/** 模型给的截止时间 → 带 +08:00 的 ISO；只认上面的严格格式，没带时区的按北京时间理解；其它写法返回 null */
function normalizeDeadline(value: string | null): string | null {
  const m = value ? DEADLINE_FORMAT.exec(value) : null
  if (!m) return null
  // 先当作北京时间算出时刻（顺带校验日期是否存在），带时区的再换算
  const date = beijingDate(Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : 23, m[5] ? Number(m[5]) : 59, m[6] ? Number(m[6]) : 0)
  if (!date) return null
  const zone = m[7]?.toUpperCase()
  if (!zone) return toBeijingIso(date)
  const offsetMin = zone === 'Z' ? 0 : (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2)))
  return toBeijingIso(new Date(date.getTime() + (8 * 60 - offsetMin) * 60e3))
}

/** 模型回复里的 JSON 对象（JSON 模式下是纯 JSON；没开 JSON 模式时可能包在 ```json 里或前后带了文字）；解析不了抛 UserError */
export function parseContent(content: unknown, name: string): Record<string, unknown> {
  if (typeof content !== 'string' || !content.trim()) throw new UserError(`${name} 没有返回内容`)
  const tryParse = (s: string): unknown => {
    try {
      return JSON.parse(s)
    } catch {
      return null
    }
  }
  // json_object 模式下应当是纯 JSON；以防万一去掉 ```json 包裹
  const raw = tryParse(content) ?? tryParse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1))
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new UserError(`${name} 返回的内容无法解析`, content.slice(0, 2000))
  return raw as Record<string, unknown>
}

function normalize(o: Record<string, unknown>, input: ExtractInput): Extracted {
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
  return {
    isAssignment: o.is_assignment !== false && o.is_assignment !== 'false',
    title: str(o.title) ?? input.dir,
    summary: str(o.summary),
    requirements: Array.isArray(o.requirements) ? o.requirements.map(str).filter((s): s is string => s !== null).slice(0, 5) : [],
    deadline: normalizeDeadline(str(o.deadline)),
    deadlineText: str(o.deadline_text),
    source: 'ai'
  }
}

/** 命中缓存直接返回（force 时跳过缓存）；否则调用 DeepSeek，成功结果写入缓存。失败抛 UserError。 */
export async function extractAssignment(ctx: AppContext, input: ExtractInput, opts: { force?: boolean } = {}): Promise<Extracted> {
  const cache = loadCache(ctx)
  const cacheKey = extractionCacheKey(input)
  if (!opts.force && cache[cacheKey]) return cache[cacheKey]
  const p = activeAiProvider(ctx)
  const apiKey = decryptProviderKey(ctx, p)
  if (!apiKey) throw new UserError(`请先在设置里填写 ${p.name} API Key`)
  const data = (await chat(ctx, p, apiKey, {
    ...providerOptions(p),
    temperature: 0,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildUserMessage(input) }
    ]
  })) as { choices?: { message?: { content?: unknown } }[] } | null
  const result = normalize(parseContent(data?.choices?.[0]?.message?.content, p.name), input)
  cache[cacheKey] = result
  saveCache(ctx, cache)
  return result
}

/** 用当前供应商发一个极小的请求（和提取时的请求方式一样，包括 JSON 模式），验证 Key、模型和接口可用 */
export async function testDeepseek(ctx: AppContext): Promise<{ ok: boolean; message: string }> {
  const p = activeAiProvider(ctx)
  const apiKey = decryptProviderKey(ctx, p)
  if (!apiKey) return { ok: false, message: '尚未填写 API Key' }
  try {
    // JSON 模式要求提示词里出现 json；推理模型（如 deepseek-flash）的思考也算在 max_tokens 里，给少了只有思考没有回答
    await chat(ctx, p, apiKey, { ...providerOptions(p), max_tokens: 1024, messages: [{ role: 'user', content: '只回复 json：{"ok":true}' }] })
    return { ok: true, message: `连接成功（${p.model}）` }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // 附上接口返回的错误说明（如 Model Not Exist）；免费 AI 的说明已经是 message 了
    const reason = p.id === RELAY_ID ? null : providerErrorText(err)
    // 有的中转站不支持 response_format（DeepSeek 官方支持，也不能关）
    const hint = p.id !== OFFICIAL_ID && p.id !== RELAY_ID && p.jsonMode && /请求失败（(400|415|422)）/.test(message) ? '。如果这个供应商不支持 JSON 模式，关掉「JSON 模式」再试' : ''
    return { ok: false, message: message + (reason ? `：${reason}` : '') + hint }
  }
}

function savedBaseUrl(p: AiProvider): string | null {
  try {
    return normalizeAiBaseUrl(p.baseUrl)
  } catch {
    return null
  }
}

/** 接口返回的错误说明：OpenAI 格式的 {"error":{"message"}}，或纯文本；最多 120 字 */
function providerErrorText(err: unknown): string | null {
  const detail = err instanceof UserError ? err.detail?.trim() : undefined
  if (!detail) return null
  // 网关的 HTML 错误页：只取标题
  if (/^</.test(detail) || /<html/i.test(detail)) return /<title[^>]*>([^<]*)<\/title>/i.exec(detail)?.[1]?.trim() || null
  let text = detail
  try {
    const j = JSON.parse(detail) as { error?: { message?: unknown } | string; message?: unknown }
    const m = typeof j.error === 'string' ? j.error : (j.error?.message ?? j.message)
    if (typeof m === 'string' && m.trim()) text = m.trim()
  } catch {
    // 不是 JSON：用原文
  }
  text = text.replace(/\s+/g, ' ')
  return text.length > 120 ? `${text.slice(0, 120)}…` : text
}

/**
 * 通过兼容 OpenAI 的 /models 接口列出可用模型。
 * 不传 baseUrl：用供应商（providerId，默认当前的）保存的地址；apiKey 不传就用它保存的 Key。
 * 传了 baseUrl（还没保存的新供应商）：地址要合法，而且必须同时传 apiKey——保存的 Key 只发给它自己保存的地址。
 */
export async function listAiModels(
  ctx: AppContext,
  opts: { providerId?: string; baseUrl?: string; apiKey?: string } = {}
): Promise<{ ok: boolean; models: string[]; message: string }> {
  const p = opts.providerId === undefined ? activeAiProvider(ctx) : aiProviders(ctx).find((x) => x.id === opts.providerId)
  if (!p && opts.providerId !== 'new') return { ok: false, models: [], message: '找不到这个供应商' }
  if (!p && opts.baseUrl === undefined) return { ok: false, models: [], message: '请先填写 API 地址' }
  const typed = opts.apiKey?.trim() || null
  const baseUrl = opts.baseUrl === undefined ? (p ? requestBaseUrl(p) : '') : normalizeAiBaseUrl(opts.baseUrl)
  // 保存的 Key 只发给它自己保存的地址（两边都规范化后比较）
  const usesSaved = opts.baseUrl === undefined || (!!p && baseUrl === savedBaseUrl(p))
  const key = typed ?? (usesSaved && p ? decryptProviderKey(ctx, p) : null)
  if (!key) return { ok: false, models: [], message: '请先填写 API Key' }
  let res: Response
  try {
    res = await ctx.fetch(`${baseUrl}/models`, { redirect: 'error', headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) })
  } catch {
    return { ok: false, models: [], message: '无法拉取模型列表，请检查网络和接口地址' }
  }
  if (!res.ok) return { ok: false, models: [], message: `拉取失败（HTTP ${res.status}），请检查接口地址和 API Key` }
  const body = (await res.json().catch(() => null)) as { data?: { id?: unknown }[] } | null
  if (!body || !Array.isArray(body.data)) return { ok: false, models: [], message: '这个接口没有返回模型列表，可以直接填写模型名' }
  const models = [...new Set(body.data.flatMap((x) => (typeof x?.id === 'string' && x.id.trim() ? [x.id.trim()] : [])))].sort()
  return { ok: true, models, message: models.length ? `已拉取 ${models.length} 个模型` : '这个接口没有列出模型，可以直接填写模型名' }
}
