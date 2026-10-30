/** 仓库链接 → GitHub 网页地址（SSH 链接、主机别名也换成 github.com 的页面） */
export { repoWebUrl } from '@shared/githubUrl'

/** /Users/kevin/Library/… → ~/Library/…（只用于显示） */
export function tildePath(path: string): string {
  return path.replace(/^(\/Users|\/home)\/[^/]+(?=\/|$)/, '~')
}

/** …/repos/Kevinnb66699__2026-PHY1 */
export function shortPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : path
}
