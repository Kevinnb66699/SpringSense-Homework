// 渲染层页面 src/renderer/index.html 的 CSP
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

function csp(): Map<string, string[]> {
  const html = readFileSync(join(__dirname, '../src/renderer/index.html'), 'utf8')
  const content = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1]
  expect(content).toBeDefined()
  return new Map(
    content!
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .filter((d) => d[0])
      .map(([name, ...values]) => [name, values])
  )
}

describe('CSP', () => {
  it('允许 README 里的远程图片（https:），只放开图片', () => {
    const p = csp()
    expect(p.get('img-src')).toEqual(["'self'", 'data:', 'blob:', 'hwfile:', 'sswallpaper:', 'https:'])
    // 其余仍然严格：不能执行仓库里的脚本、不能嵌入远程页面、不能联网
    expect(p.get('default-src')).toEqual(["'self'"])
    expect(p.get('script-src')?.filter((v) => !v.startsWith("'sha256-"))).toEqual(["'self'"])
    expect(p.get('media-src')).toEqual(["'self'", 'blob:', 'hwfile:', 'sswallpaper:'])
    expect(p.get('frame-src')).toEqual(['hwfile:', 'sswallpaper:'])
    expect(p.get('connect-src')).toEqual(["'self'", 'hwfile:'])
    expect(p.get('object-src')).toEqual(["'none'"])
  })
})
