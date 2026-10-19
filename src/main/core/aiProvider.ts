// 识别截止时间用的 AI 供应商：DeepSeek 官方，和用户添加的兼容 OpenAI 接口的供应商（如中转站）。
// DeepSeek 官方的 Key 和模型存在 deepseek.apiKeyEnc / model（和以前一样，旧版本也只认这几项，退回旧版本时不会把 Key 发到别处），地址固定；
// 自定义供应商只存在 deepseek.providers 里；deepseek.providerId 是当前用的那个（没有 = 官方）。
import type { ConfigStore } from './config'
import type { AppContext } from './context'
import { UserError } from './errors'

export const OFFICIAL_ID = 'official'
export const OFFICIAL_NAME = 'DeepSeek'
/** DeepSeek 官方的接口地址固定，不从配置读（早期的开发版本曾把它改成中转站的地址） */
export const OFFICIAL_BASE_URL = 'https://api.deepseek.com'

export interface AiProvider {
  id: string
  name: string
  /** 不带结尾的 /，请求发到 `${baseUrl}/chat/completions`、`${baseUrl}/models` */
  baseUrl: string
  model: string
  apiKeyEnc: string | null
  /** 是否发送 response_format: json_object（有的中转站不支持） */
  jsonMode: boolean
}

export function aiProviders(ctx: AppContext): AiProvider[] {
  const d = ctx.config.get().deepseek
  const official: AiProvider = { id: OFFICIAL_ID, name: OFFICIAL_NAME, baseUrl: OFFICIAL_BASE_URL, model: d.model, apiKeyEnc: d.apiKeyEnc, jsonMode: true }
  const custom = (d.providers ?? []).filter((p) => p.id !== OFFICIAL_ID).map((p) => ({ ...p, jsonMode: p.jsonMode !== false }))
  return [official, ...custom]
}

/**
 * 修复早期开发版本（PR #1 最初的提交）写下的配置：它把当前供应商复制进了顶层字段，DeepSeek 官方的真实设置存在
 * providers 里 id 为 official 的一项。把官方的 Key 和模型还原到顶层、地址改回官方的，再从列表里删掉这一项。启动时调用一次。
 */
export function repairAiConfig(config: ConfigStore): void {
  const d = config.get().deepseek
  const legacy = d.providers?.find((p) => p.id === OFFICIAL_ID)
  if (!legacy && d.baseUrl === OFFICIAL_BASE_URL) return
  // 顶层是当时那个自定义供应商的副本时才还原；不一样说明之后旧版本改过（用户在旧版本里填的是 DeepSeek 的），保留
  const mirrored = d.providers?.find((p) => p.id === d.providerId && p.id !== OFFICIAL_ID)
  config.update((c) => {
    if (legacy) {
      if (mirrored && c.deepseek.apiKeyEnc === mirrored.apiKeyEnc) c.deepseek.apiKeyEnc = legacy.apiKeyEnc
      if (mirrored && c.deepseek.model === mirrored.model && legacy.model?.trim()) c.deepseek.model = legacy.model
      c.deepseek.providers = (c.deepseek.providers ?? []).filter((p) => p.id !== OFFICIAL_ID)
    }
    c.deepseek.baseUrl = OFFICIAL_BASE_URL
  })
}

/** 发请求前再校验一次保存的地址（早期版本保存过 http 地址）；不合法抛 UserError */
export function requestBaseUrl(p: AiProvider): string {
  try {
    return normalizeAiBaseUrl(p.baseUrl)
  } catch {
    throw new UserError(`${p.name} 的接口地址无效，请在设置里改成 https 地址`)
  }
}

export function activeAiProvider(ctx: AppContext): AiProvider {
  const list = aiProviders(ctx)
  const id = ctx.config.get().deepseek.providerId
  return list.find((p) => p.id === id) ?? list[0]
}

export function decryptProviderKey(ctx: AppContext, p: AiProvider): string | null {
  if (!p.apiKeyEnc) return null
  try {
    return ctx.secrets.decrypt(p.apiKeyEnc)
  } catch {
    return null
  }
}

/** 当前供应商的指纹：换了供应商、地址、模型、Key 或 JSON 模式就变（作业的提取状态和失败记录据此作废） */
export function aiFingerprint(ctx: AppContext): string {
  const p = activeAiProvider(ctx)
  return JSON.stringify([p.id, p.baseUrl, p.model, p.apiKeyEnc, p.jsonMode])
}

/**
 * 校验并规范化接口地址：只允许 https（http 只允许本机，供本地模型用），不能带账号密码、查询参数和 #；
 * 去掉结尾的 / 和误填的 /chat/completions、/models。不合法抛 UserError。
 */
export function normalizeAiBaseUrl(raw: string): string {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    throw new UserError('接口地址无效，请填写完整的 https 地址，例如 https://api.example.com/v1')
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local))) throw new UserError('接口地址必须是 https 开头（本机地址可以用 http）')
  // 只有一个 ? 或 # 时 search / hash 是空串，要看原文
  if (u.username || u.password || /[?#]/.test(raw)) throw new UserError('接口地址不能带账号密码、问号后的参数或 #')
  // 反复去掉，直到不变（如 /v1//chat/completions/）：同一个地址规范化两次结果相同
  let out = u.href
  for (let prev = ''; prev !== out; ) {
    prev = out
    out = out.replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/i, '')
  }
  return out
}
