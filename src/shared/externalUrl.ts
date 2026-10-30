/** 太长的地址不打开（正常的网页、邮件链接远到不了这么长） */
const MAX_LENGTH = 8192

/**
 * 能交给系统打开的链接：http / https 网页（浏览器）和 mailto 邮件（邮件程序），返回规范化后的地址；
 * 其它一律返回 null（file:、javascript:、hwfile:、data:，以及 http:foo 这种没写 // 的）。主进程和渲染进程共用
 */
export function externalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_LENGTH) return null
  const text = raw.trim()
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol === 'mailto:') return url.href
  if ((url.protocol === 'https:' || url.protocol === 'http:') && /^https?:\/\//i.test(text) && url.hostname) return url.href
  return null
}
