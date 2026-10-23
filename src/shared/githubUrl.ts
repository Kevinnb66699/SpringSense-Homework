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

/**
 * 主机算同一个：一样；或者一边是 github.com，另一边是 ssh.github.com（走 443 端口）或 SSH 写法里的主机别名
 * （~/.ssh/config 里的 github-school、github.com-work、work.github.com 之类）。https 的 gitee.com、gitlab.com，
 * 以及 github.学校.edu 这样的 GitHub Enterprise 是别的网站。
 */
function sameHost(x: ParsedRepoUrl, y: ParsedRepoUrl): boolean {
  if (x.host === y.host) return true
  const alias = (p: ParsedRepoUrl): boolean =>
    p.host === 'ssh.github.com' || (p.protocol === 'ssh' && (!p.host.includes('.') || /^github\.com[-_]/.test(p.host) || p.host.endsWith('.github.com')))
  return (x.host === 'github.com' && alias(y)) || (y.host === 'github.com' && alias(x))
}

/** 两个仓库链接是否指向同一个仓库（不管 https / ssh、大小写、.git；GitHub 的 SSH 主机别名也认，见 sameHost） */
export function sameRepoUrl(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = a ? parseRepoUrl(a) : null
  const y = b ? parseRepoUrl(b) : null
  const eq = (s: string, t: string): boolean => s.toLowerCase() === t.toLowerCase()
  return !!x && !!y && sameHost(x, y) && eq(x.owner, y.owner) && eq(x.repo, y.repo)
}
