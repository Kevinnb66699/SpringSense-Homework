import type { GitProtocol, ParsedRepoUrl } from './types'

const SEG = '[A-Za-z0-9_.-]+'
const HTTPS_RE = new RegExp(`^https?://(?:[^@/]+@)?([^/:]+)(?::\\d+)?/(${SEG})/(${SEG}?)(?:\\.git)?(?:/.*)?$`)
const SCP_RE = new RegExp(`^(?:[A-Za-z0-9_.-]+@)?([^/:]+):/?(${SEG})/(${SEG}?)(?:\\.git)?/?$`)
const SSH_RE = new RegExp(`^ssh://(?:[^@/]+@)?([^/:]+)(?::\\d+)?/(${SEG})/(${SEG}?)(?:\\.git)?/?$`)

/** 识别 GitHub 仓库链接（https / scp 风格 ssh / ssh://）。无法识别返回 null。 */
export function parseRepoUrl(input: string): ParsedRepoUrl | null {
  const url = input.trim()
  if (!url) return null
  let m = HTTPS_RE.exec(url)
  if (m) return finish('https', m)
  m = SSH_RE.exec(url)
  if (m) return finish('ssh', m)
  if (!url.includes('://')) {
    m = SCP_RE.exec(url)
    if (m) return finish('ssh', m)
  }
  return null
}

function finish(protocol: GitProtocol, m: RegExpExecArray): ParsedRepoUrl | null {
  const host = m[1].toLowerCase().replace(/^www\./, '')
  const owner = m[2]
  const repo = m[3].replace(/\.git$/, '')
  if (!repo || owner === '.' || owner === '..' || repo === '.' || repo === '..') return null
  return { protocol, host, owner, repo }
}

/** 按指定协议生成标准链接：https://host/owner/repo.git 或 git@host:owner/repo.git */
export function buildRepoUrl(p: Pick<ParsedRepoUrl, 'host' | 'owner' | 'repo'>, protocol: GitProtocol): string {
  return protocol === 'https' ? `https://${p.host}/${p.owner}/${p.repo}.git` : `git@${p.host}:${p.owner}/${p.repo}.git`
}

export function courseIdOf(p: Pick<ParsedRepoUrl, 'owner' | 'repo'>): string {
  return `${p.owner}__${p.repo}`
}

/** ssh.github.com（走 443 端口）或 SSH 写法里的主机别名（~/.ssh/config 里的 github-school、github.com-work、work.github.com 之类），其实都是 github.com */
function githubAlias(p: ParsedRepoUrl): boolean {
  return p.host === 'ssh.github.com' || (p.protocol === 'ssh' && (!p.host.includes('.') || /^github\.com[-_]/.test(p.host) || p.host.endsWith('.github.com')))
}

/**
 * 主机算同一个：一样；或者一边是 github.com，另一边是它的别名（见 githubAlias）。https 的 gitee.com、gitlab.com，
 * 以及 github.学校.edu 这样的 GitHub Enterprise 是别的网站。
 */
function sameHost(x: ParsedRepoUrl, y: ParsedRepoUrl): boolean {
  if (x.host === y.host) return true
  return (x.host === 'github.com' && githubAlias(y)) || (y.host === 'github.com' && githubAlias(x))
}

/** 两个仓库链接是否指向同一个仓库（不管 https / ssh、大小写、.git；GitHub 的 SSH 主机别名也认，见 sameHost） */
export function sameRepoUrl(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = a ? parseRepoUrl(a) : null
  const y = b ? parseRepoUrl(b) : null
  const eq = (s: string, t: string): boolean => s.toLowerCase() === t.toLowerCase()
  return !!x && !!y && sameHost(x, y) && eq(x.owner, y.owner) && eq(x.repo, y.repo)
}

/** 仓库链接 → 网页地址 https://github.com/owner/repo（SSH 链接、GitHub 的主机别名都换成 github.com 的页面）；认不出来返回 null */
export function repoWebUrl(url: string | null | undefined): string | null {
  const p = url ? parseRepoUrl(url) : null
  if (!p) return null
  // 没有点的 SSH 主机别名，名字里带 github 的（github-school）才当 GitHub；别的（学校 GitLab 的 gitlab-school、localhost）不知道网页在哪个网站，不给链接
  if (p.protocol === 'ssh' && !p.host.includes('.') && !p.host.includes('github')) return null
  return `https://${githubAlias(p) ? 'github.com' : p.host}/${p.owner}/${p.repo}`
}

/** 路径的每一段分别编码（空格、中文、#、? 都转义），保留中间的 / */
const encodePath = (path: string): string => path.split('/').filter(Boolean).map(encodeURIComponent).join('/')

/** 作业库某个分支里的文件夹：https://github.com/owner/repo/tree/分支/文件夹（dir 为空时是这个分支的首页） */
export function treeWebUrl(url: string | null | undefined, branch: string, dir: string): string | null {
  const repo = repoWebUrl(url)
  if (!repo || !branch) return null
  const path = encodePath(dir)
  return `${repo}/tree/${encodePath(branch)}${path ? `/${path}` : ''}`
}

/** 作业库某个分支里的文件：https://github.com/owner/repo/blob/分支/路径 */
export function blobWebUrl(url: string | null | undefined, branch: string, path: string): string | null {
  const repo = repoWebUrl(url)
  const file = encodePath(path)
  if (!repo || !branch || !file) return null
  return `${repo}/blob/${encodePath(branch)}/${file}`
}

/** 一次提交的页面：https://github.com/owner/repo/commit/sha */
export function commitWebUrl(url: string | null | undefined, sha: string): string | null {
  const repo = repoWebUrl(url)
  return repo && /^[0-9a-f]{4,64}$/i.test(sha) ? `${repo}/commit/${sha}` : null
}

/** GitHub 头像（不需要 Token，SSH 连接也能用；会跳转到 avatars.githubusercontent.com）。size 是像素：导航栏的头像是 32px，按 2 倍屏取 64 */
export function githubAvatarUrl(login: string, size = 64): string {
  return `https://github.com/${encodeURIComponent(login)}.png?size=${size}`
}
