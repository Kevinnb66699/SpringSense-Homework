import { parseRepoUrl } from '@shared/githubUrl'

/** 仓库链接 → GitHub 网页地址（SSH 链接也换成 https 页面） */
export function repoWebUrl(url: string | null): string | null {
  const p = url ? parseRepoUrl(url) : null
  return p ? `https://${p.host}/${p.owner}/${p.repo}` : null
}

/** /Users/kevin/Library/… → ~/Library/…（只用于显示） */
export function tildePath(path: string): string {
  return path.replace(/^(\/Users|\/home)\/[^/]+(?=\/|$)/, '~')
}

/** …/repos/Kevinnb66699__2026-PHY1 */
export function shortPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : path
}
