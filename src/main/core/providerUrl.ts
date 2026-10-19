import { UserError } from './errors'

/** Share validation across saving, model discovery, and inference. */
export function normalizeProviderUrl(value: string): string {
  try {
    const url = new URL(value.trim())
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw Error()
    if (url.username || url.password || url.search || url.hash) throw Error()
    return url.href.replace(/\/+$/, '').replace(/\/(?:chat\/completions|models)$/i, '')
  } catch {
    throw new UserError('请填写完整 HTTPS API 地址（本机服务可使用 HTTP），例如 https://api.example.com/v1')
  }
}
