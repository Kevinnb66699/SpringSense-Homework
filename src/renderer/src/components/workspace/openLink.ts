import { api } from '../../lib/api'

/** 只把 https 链接交给系统浏览器打开，应用窗口本身从不跳转 */
export function openLink(url: string | null | undefined): void {
  const u = url?.trim()
  if (u && /^https:\/\//i.test(u)) api.app.openExternal(u).catch((err) => console.error('[link]', err))
}
