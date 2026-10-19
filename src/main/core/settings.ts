import { randomUUID } from 'node:crypto'
import type { AIProviderUpdate } from '../../shared/aiProvider'
import { normalizeProviderUrl } from './providerUrl'
// 设置：外部命令查找、git 来源、GitHub Token、提交身份、DeepSeek，以及给渲染进程的设置视图。
// 密钥只以 ctx.secrets 加密后的形式写入配置。
import { execFile } from 'node:child_process'
import { accessSync, constants, mkdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { GitSource, SettingsView } from '@shared/types'
import { getDeepseekKey, getGithubToken, githubTokenUnreadable, type AppContext } from './context'
import { UserError } from './errors'
import { getAuthenticatedUser } from './githubApi'
import { createGitRunner } from './gitRunner'

const execFileAsync = promisify(execFile)

/** 从 GUI 启动的 macOS 应用 PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin，Homebrew 等位置要额外找 */
const EXTRA_DIRS = ['/usr/bin', '/opt/homebrew/bin', '/usr/local/bin']

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function isExecutableFile(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false
    accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** 查找外部命令（git / gh / ssh / ssh-keygen）的绝对路径；找不到返回 null */
export async function findExecutable(name: string): Promise<string | null> {
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('where', [name], { windowsHide: true })
      return (
        stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .find(Boolean) ?? null
      )
    } catch {
      return null
    }
  }
  const dirs = [...(process.env.PATH ?? '').split(delimiter), ...EXTRA_DIRS].filter((d) => isAbsolute(d))
  for (const dir of new Set(dirs)) {
    const p = join(dir, name)
    if (isExecutableFile(p)) return p
  }
  return null
}

export interface SystemGitInfo {
  path: string | null
  version: string | null
}

let systemGitCache: Promise<SystemGitInfo> | null = null
let bundledVersionCache: Promise<string | null> | null = null

async function probeSystemGit(): Promise<SystemGitInfo> {
  const none = { path: null, version: null }
  const path = await findExecutable('git')
  if (!path) return none
  // macOS 没装命令行工具时 /usr/bin/git 只是个壳，直接运行会弹出安装对话框
  if (process.platform === 'darwin' && path === '/usr/bin/git') {
    try {
      await execFileAsync('/usr/bin/xcode-select', ['-p'], { timeout: 10000 })
    } catch {
      return none
    }
  }
  try {
    const { stdout } = await execFileAsync(path, ['--version'], { timeout: 10000 })
    return { path, version: stdout.trim().replace(/^git version\s*/, '') }
  } catch {
    return none
  }
}

/** 系统 git 的路径与版本（缓存）；refresh = true 时重新探测（例如用户刚安装了 git） */
export function detectSystemGit(refresh = false): Promise<SystemGitInfo> {
  if (!systemGitCache || refresh) systemGitCache = probeSystemGit()
  return systemGitCache
}

function bundledGitVersion(): Promise<string | null> {
  bundledVersionCache ??= createGitRunner({
    getSource: () => ({ source: 'bundled', systemPath: null }),
    getAuth: () => ({ token: null, sshKeyPath: null, knownHostsPath: '' })
  }).version()
  return bundledVersionCache
}

/** 当前 SSH 模式下所用密钥的公钥内容；default 模式或读不到 .pub 时为 null */
export async function currentPublicKey(ctx: AppContext): Promise<string | null> {
  const { mode, keyPath } = ctx.config.get().ssh
  if (mode === 'default' || !keyPath) return null
  try {
    return (await readFile(`${keyPath}.pub`, 'utf8')).trim() || null
  } catch {
    return null
  }
}

export async function settingsView(ctx: AppContext): Promise<SettingsView> {
  const [bundledVersion, systemGit, publicKey] = await Promise.all([bundledGitVersion(), detectSystemGit(), currentPublicKey(ctx)])
  const c = ctx.config.get()
  return {
    git: { source: c.git.source, bundledVersion, systemPath: systemGit.path, systemVersion: systemGit.version },
    github: {
      hasToken: getGithubToken(ctx) !== null,
      tokenUnreadable: githubTokenUnreadable(ctx),
      login: c.github.login,
      scopes: [...c.github.scopes],
      tokenSource: c.github.tokenSource
    },
    ssh: { mode: c.ssh.mode, keyPath: c.ssh.keyPath, publicKey, verifiedLogin: c.ssh.verifiedLogin ?? null },
    deepseek: (() => { const d = c.deepseek; const providers = d.providers?.length ? d.providers : [{ id: 'official', name: 'DeepSeek 官方', baseUrl: d.baseUrl, model: d.model, apiKeyEnc: d.apiKeyEnc, jsonMode: true }]; const active = providers.find((p) => p.id === d.providerId) ?? providers[0]; return { hasKey: getDeepseekKey(ctx) !== null, model: active.model, baseUrl: active.baseUrl, providerId: active.id, providerName: active.name, providers: providers.map((p) => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, model: p.model, hasKey: !!p.apiKeyEnc, jsonMode: p.jsonMode !== false })) } })(),
    identity: await identityView(ctx),
    reposRoot: ctx.paths.repos
  }
}

/**
 * 提交身份：应用里设置了姓名和邮箱就用它（提交时通过 identityArgs 传给 git）；
 * 没设置时 git 会用电脑上的配置（全局、系统配置及其 include 的文件），这里把它显示出来。
 */
async function identityView(ctx: AppContext): Promise<SettingsView['identity']> {
  const { name, email } = ctx.config.get().identity
  if (name && email) return { name, email, source: 'app' }
  mkdirSync(ctx.paths.userData, { recursive: true })
  const read = async (key: string): Promise<string | null> => {
    const r = await ctx.git.run(['config', '--includes', '--get', key], { cwd: ctx.paths.userData }).catch(() => null)
    return r && r.exitCode === 0 ? r.stdout.trim() || null : null
  }
  const [gitName, gitEmail] = await Promise.all([read('user.name'), read('user.email')])
  if (gitName && gitEmail) return { name: gitName, email: gitEmail, source: 'git' }
  return { name, email, source: null }
}

export async function updateGitSource(ctx: AppContext, source: GitSource): Promise<void> {
  if (source === 'bundled') {
    ctx.config.update((c) => {
      c.git.source = 'bundled'
    })
    return
  }
  const { path } = await detectSystemGit(true)
  if (!path) throw new UserError('没有检测到系统 git，请先安装')
  ctx.config.update((c) => {
    c.git = { source: 'system', systemPath: path }
  })
}

export function updateIdentity(ctx: AppContext, identity: { name: string; email: string }): void {
  const name = identity.name.trim()
  const email = identity.email.trim()
  if (!name) throw new UserError('请填写姓名')
  if (!EMAIL_RE.test(email)) throw new UserError('邮箱格式不正确')
  ctx.config.update((c) => {
    c.identity = { name, email }
  })
}

/** Edit a provider atomically; drafts never replace the working AI configuration. */
export function updateDeepseek(ctx: AppContext, opts: AIProviderUpdate): void {
  const c = ctx.config.get()
  const providers = c.deepseek.providers?.length ? structuredClone(c.deepseek.providers) : [{ id: 'official', name: 'DeepSeek 官方', baseUrl: c.deepseek.baseUrl, model: c.deepseek.model, apiKeyEnc: c.deepseek.apiKeyEnc, jsonMode: true }]
  let activeId = c.deepseek.providerId ?? providers[0].id
  if (!providers.some(p => p.id === activeId)) activeId = providers[0].id
  if (opts.removeProvider) {
    if (opts.removeProvider === 'official') throw new UserError('官方供应商不能删除')
    const index = providers.findIndex(p => p.id === opts.removeProvider)
    if (index < 0) throw new UserError('找不到该供应商')
    providers.splice(index, 1)
    if (activeId === opts.removeProvider) activeId = providers.find(p => p.id === 'official')?.id ?? providers[0].id
  } else {
    const id = opts.createProvider ? `custom-${randomUUID()}` : opts.providerId ?? activeId
    if (opts.createProvider) providers.push({ id, name: '自定义供应商', baseUrl: '', model: 'deepseek-chat', apiKeyEnc: null, jsonMode: true })
    const p = providers.find(p => p.id === id)
    if (!p) throw new UserError('找不到该供应商')
    if (opts.name !== undefined) {
      if (!opts.name.trim()) throw new UserError('供应商名称不能为空')
      p.name = p.id === 'official' ? 'DeepSeek 官方' : opts.name.trim().slice(0, 100)
    }
    if (opts.baseUrl !== undefined) {
      const url = normalizeProviderUrl(opts.baseUrl)
      if (p.id === 'official' && url !== 'https://api.deepseek.com') throw new UserError('官方地址固定；请添加自定义供应商')
      // Saved credentials belong to this endpoint. Changing it requires a new key.
      if (p.baseUrl && url !== p.baseUrl && !opts.apiKey?.trim()) p.apiKeyEnc = null
      p.baseUrl = url
    }
    if (opts.model !== undefined) {
      if (!opts.model.trim()) throw new UserError('模型名称不能为空')
      p.model = opts.model.trim().slice(0, 200)
    }
    if (opts.jsonMode !== undefined) p.jsonMode = opts.jsonMode
    if (opts.apiKey === null) p.apiKeyEnc = null
    else if (opts.apiKey?.trim()) p.apiKeyEnc = ctx.secrets.encrypt(opts.apiKey.trim())
  }
  if (opts.activateProvider) {
    const target = providers.find(p => p.id === opts.activateProvider)
    if (!target) throw new UserError('找不到该供应商')
    if (!target.baseUrl || !target.model || !target.apiKeyEnc) throw new UserError('请先保存该供应商的 API 地址、Key 和模型')
    normalizeProviderUrl(target.baseUrl)
    activeId = target.id
  }
  const active = providers.find(p => p.id === activeId)!
  ctx.config.update(draft => {
    draft.deepseek.providers = providers
    draft.deepseek.providerId = active.id
    draft.deepseek.model = active.model
    draft.deepseek.baseUrl = active.baseUrl
    draft.deepseek.apiKeyEnc = active.apiKeyEnc
  })
  if (opts.apiKey !== undefined || opts.activateProvider || opts.removeProvider) ctx.emit({ type: 'assignments-changed' })
}

/** 用 GET /user 校验 Token 后加密保存；应用里和电脑的 git 配置里都没有提交身份时，用 GitHub 资料补上 */
export async function saveGithubToken(ctx: AppContext, token: string, source: 'manual' | 'gh'): Promise<void> {
  const t = token.trim()
  if (!t) throw new UserError('请填写 GitHub Token')
  const user = await getAuthenticatedUser(ctx, t)
  const tokenEnc = ctx.secrets.encrypt(t)
  const fillIdentity = (await identityView(ctx)).source === null
  ctx.config.update((c) => {
    c.github = { tokenEnc, tokenSource: source, login: user.login, scopes: user.scopes }
    if (!fillIdentity) return
    if (!c.identity.name) c.identity.name = user.name || user.login
    if (!c.identity.email) c.identity.email = user.email || `${user.id}+${user.login}@users.noreply.github.com`
  })
}

/** 读取 GitHub CLI 已登录账号的 Token（`gh auth token`）并保存 */
export async function importGhToken(ctx: AppContext): Promise<void> {
  const notFound = '没有找到已登录的 GitHub CLI（gh）'
  const gh = await findExecutable('gh')
  if (!gh) throw new UserError(notFound)
  let token: string
  try {
    const { stdout } = await execFileAsync(gh, ['auth', 'token', '--hostname', 'github.com'], { timeout: 15000, windowsHide: true })
    token = stdout.trim()
  } catch (err) {
    // 只带 stderr，不带 stdout（可能含 Token）
    const stderr = (err as { stderr?: unknown }).stderr
    throw new UserError(notFound, typeof stderr === 'string' && stderr.trim() ? stderr.trim() : undefined)
  }
  if (!token) throw new UserError(notFound)
  await saveGithubToken(ctx, token, 'gh')
}

export function clearGithubToken(ctx: AppContext): void {
  ctx.config.update((c) => {
    c.github = { tokenEnc: null, tokenSource: null, login: null, scopes: [] }
  })
}
