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
