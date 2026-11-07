// 设置：外部命令查找、git 来源、GitHub Token、提交身份、DeepSeek，以及给渲染进程的设置视图。
// 密钥只以 ctx.secrets 加密后的形式写入配置。
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, mkdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { AIProviderUpdate } from '@shared/aiProvider'
import { normalizeAutoRefreshMinutes } from '@shared/autoRefresh'
import type { GitSource, SettingsView } from '@shared/types'
import { activeAiProvider, aiFingerprint, aiProviders, chosenAiProvider, decryptProviderKey, normalizeAiBaseUrl, OFFICIAL_ID, RELAY_ID } from './aiProvider'
import type { AppConfig } from './config'
import { getGithubToken, githubTokenUnreadable, reposRoot, type AppContext } from './context'
import { UserError } from './errors'
import { getAuthenticatedUser } from './githubApi'
import { createGitRunner } from './gitRunner'
import { isInside, sameDir } from './localFolder'
import { reminderSettings } from './reminders'
import { menuBarSettings } from './upcoming'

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

/**
 * 电脑上装的 git（终端里用的那个）在 cwd 这个仓库里有没有设过 key（哪一级的配置都算）。内置的 git 读不到它自己的系统配置
 * （Windows 上安装 Git 时选的 git pull 方式、Homebrew 的 etc/gitconfig）。没装 git、读不出来时为 false
 */
export async function systemGitHasConfig(cwd: string, key: string): Promise<boolean> {
  const { path } = await detectSystemGit()
  if (!path) return false
  try {
    // 退出码 0 = 设过了（1 = 没有设过，execFile 按失败处理）
    await execFileAsync(path, ['config', '--get', key], { cwd, timeout: 10000, windowsHide: true })
    return true
  } catch {
    return false
  }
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
    deepseek: deepseekView(ctx),
    identity: await identityView(ctx),
    reposRoot: reposRoot(ctx),
    reposRootDefault: c.reposRoot === null,
    autoRefreshMinutes: normalizeAutoRefreshMinutes(c.autoRefreshMinutes),
    reminders: reminderSettings(ctx),
    menuBar: menuBarSettings(ctx)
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

/** 新课程的默认存放目录：必须是已有的文件夹，不能在某门课的仓库里面；null = 改回应用自带的位置 */
export function updateReposRoot(ctx: AppContext, path: string | null): void {
  if (path !== null) {
    if (typeof path !== 'string' || !isAbsolute(path)) throw new UserError('请选择一个文件夹')
    const dir = resolve(path)
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new UserError(`找不到这个文件夹：${dir}`)
    const inCourse = ctx.config.get().courses.find((c) => isInside(dir, c.localPath))
    if (inCourse) throw new UserError(`这个文件夹在课程「${inCourse.name}」的仓库里面，请换一个`)
    // 应用自己的数据文件夹（热更新、缓存等）会被应用清理掉；只有自带的课程文件夹可以用
    if (isInside(dir, ctx.paths.userData) && !isInside(dir, ctx.paths.repos))
      throw new UserError('这是应用自己的数据文件夹，里面的东西可能会被应用清理掉。请换一个文件夹')
    path = sameDir(dir, ctx.paths.repos) ? null : dir
  }
  ctx.config.update((c) => {
    c.reposRoot = path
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

const OFFICIAL_LABEL = 'DeepSeek 官方'

function deepseekView(ctx: AppContext): SettingsView['deepseek'] {
  const active = activeAiProvider(ctx)
  const providers = aiProviders(ctx).map((p) => ({
    id: p.id,
    name: p.id === OFFICIAL_ID ? OFFICIAL_LABEL : p.name,
    baseUrl: p.baseUrl,
    model: p.model,
    hasKey: decryptProviderKey(ctx, p) !== null,
    jsonMode: p.jsonMode,
    official: p.id === OFFICIAL_ID,
    free: p.id === RELAY_ID
  }))
  const view = providers.find((p) => p.id === active.id) ?? providers[0]
  return { ...view, providerId: view.id, providerName: view.name, providers }
}

/**
 * 改动 AI 设置：当前供应商（或它的地址、模型、Key、JSON 模式）变了就让作业列表重新加载，
 * 有 Key 时重新提取，之前的提取失败记录也随之作废（见 extractionFailures）。
 */
function changeAi(ctx: AppContext, mutate: (d: AppConfig['deepseek']) => void): void {
  const before = aiFingerprint(ctx)
  ctx.config.update((c) => mutate(c.deepseek))
  if (aiFingerprint(ctx) !== before) ctx.emit({ type: 'assignments-changed' })
}

/** Allow a legacy endpoint to upgrade transport without sending its key to another path. */
function isSecureUpgrade(next: string, previous: string): boolean {
  try {
    const a = new URL(next), b = new URL(previous)
    return b.protocol === 'http:' && a.protocol === 'https:' && !a.port && !b.port && a.hostname === b.hostname && a.pathname === b.pathname
  } catch { return false }
}

function requiredText(value: string | undefined, error: string): string | undefined {
  if (value === undefined) return undefined
  const v = value.trim()
  if (!v) throw new UserError(error)
  return v
}

/**
 * 修改当前 AI 供应商。apiKey：undefined 或空串 = 不变，null = 清除；其它字段传了就不能为空。
 * DeepSeek 官方只能改 Key 和模型（名称和地址固定）。
 */
export function updateDeepseek(
  ctx: AppContext,
  opts: AIProviderUpdate
): void {
  if (opts.removeProvider) { removeAiProvider(ctx, opts.removeProvider); return }
  if (opts.activateProvider) {
    const target = aiProviders(ctx).find(p => p.id === opts.activateProvider)
    if (!target) throw new UserError('找不到这个供应商')
    if (!target.baseUrl || !target.model || !decryptProviderKey(ctx, target)) throw new UserError('请先保存该供应商的 API 地址、Key 和模型')
    normalizeAiBaseUrl(target.baseUrl)
    selectAiProvider(ctx, target.id)
    return
  }
  if (opts.createProvider) {
    addAiProvider(ctx, { name: opts.name ?? '', baseUrl: opts.baseUrl ?? '', model: opts.model ?? '', apiKey: opts.apiKey ?? undefined, jsonMode: opts.jsonMode }, false)
    return
  }
  const p = opts.providerId === undefined ? chosenAiProvider(ctx) : aiProviders(ctx).find(p => p.id === opts.providerId)
  if (!p) throw new UserError('找不到这个供应商')
  if (p.id === RELAY_ID) throw new UserError('免费 AI 不用设置 Key 和模型')
  const official = p.id === OFFICIAL_ID
  if (official && (opts.name !== undefined || opts.baseUrl !== undefined || opts.jsonMode !== undefined))
    throw new UserError('DeepSeek 官方的名称、接口地址和 JSON 模式不能修改')
  const model = requiredText(opts.model, '模型名称不能为空')
  const name = requiredText(opts.name, '供应商名称不能为空')
  const baseUrl = opts.baseUrl === undefined ? undefined : normalizeAiBaseUrl(opts.baseUrl)
  const key = opts.apiKey?.trim()
  const apiKeyEnc = opts.apiKey === null ? null : key ? ctx.secrets.encrypt(key) : undefined
  changeAi(ctx, (d) => {
    if (official) {
      if (apiKeyEnc !== undefined) d.apiKeyEnc = apiKeyEnc
      if (model) d.model = model
      return
    }
    const x = d.providers?.find((x) => x.id === p.id)
    if (!x) return
    // 换了接口地址：Key 只能用于原地址；原址从 HTTP 升级到 HTTPS 时保留
    if (baseUrl && apiKeyEnc === undefined && baseUrl !== x.baseUrl && !isSecureUpgrade(baseUrl, x.baseUrl)) x.apiKeyEnc = null
    if (apiKeyEnc !== undefined) x.apiKeyEnc = apiKeyEnc
    if (model) x.model = model
    if (name) x.name = name
    if (baseUrl) x.baseUrl = baseUrl
    if (opts.jsonMode !== undefined) x.jsonMode = opts.jsonMode
  })
}

/** 添加兼容 OpenAI 接口的供应商（如中转站）并切换过去；填齐、校验通过才保存，不会留下半成品 */
export function addAiProvider(ctx: AppContext, input: { name: string; baseUrl: string; apiKey?: string; model: string; jsonMode?: boolean }, activate = true): void {
  const name = requiredText(input.name, '请填写供应商名称')!
  const baseUrl = normalizeAiBaseUrl(input.baseUrl)
  const model = requiredText(input.model, '请填写模型名称')!
  const key = input.apiKey?.trim()
  const id = `custom-${randomUUID().slice(0, 8)}`
  changeAi(ctx, (d) => {
    const providers = (d.providers ?? []).filter((p) => p.id !== OFFICIAL_ID)
    providers.push({ id, name, baseUrl, model, apiKeyEnc: key ? ctx.secrets.encrypt(key) : null, jsonMode: input.jsonMode ?? true })
    d.providers = providers
    if (activate) d.providerId = id
  })
}

/** 切换当前 AI 供应商 */
export function selectAiProvider(ctx: AppContext, id: string): void {
  if (!aiProviders(ctx).some((p) => p.id === id)) throw new UserError('找不到这个供应商')
  changeAi(ctx, (d) => {
    d.providerId = id
  })
}

/** 删除自定义供应商（连同它的 Key）；删的是当前的就切回 DeepSeek 官方 */
export function removeAiProvider(ctx: AppContext, id: string): void {
  if (id === OFFICIAL_ID) throw new UserError('DeepSeek 官方不能删除')
  if (id === RELAY_ID) throw new UserError('免费 AI 不能删除')
  if (!aiProviders(ctx).some((p) => p.id === id)) throw new UserError('找不到这个供应商')
  changeAi(ctx, (d) => {
    d.providers = (d.providers ?? []).filter((p) => p.id !== id)
    if (d.providerId === id) d.providerId = OFFICIAL_ID
  })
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
