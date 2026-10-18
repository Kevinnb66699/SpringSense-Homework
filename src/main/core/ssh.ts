// SSH 密钥：列出 ~/.ssh 与应用专用密钥、生成、选用、上传公钥到 GitHub、测试连接。
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { SshKeyInfo, SshMode } from '@shared/types'
import type { AppContext } from './context'
import { UserError } from './errors'
import { uploadSshKey, type UploadKeyResult } from './githubApi'
import { ensureKnownHosts, sshArgv } from './gitRunner'
import { currentPublicKey, findExecutable } from './settings'

const execFileAsync = promisify(execFile)

/** 应用专用密钥（私钥）路径 */
export function appKeyPath(ctx: AppContext): string {
  return join(ctx.paths.ssh, 'id_ed25519')
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/** 读取 `<privatePath>.pub`（`type base64 comment`）；私钥不存在或格式不对返回 null */
async function readKey(privatePath: string): Promise<SshKeyInfo | null> {
  if (!isFile(privatePath)) return null
  let text: string
  try {
    text = await readFile(`${privatePath}.pub`, 'utf8')
  } catch {
    return null
  }
  const line = text.trim().split(/\r?\n/)[0]?.trim() ?? ''
  const [type, data, ...comment] = line.split(/\s+/)
  if (!type || !data) return null
  return { privatePath, publicKey: line, type, comment: comment.join(' ') }
}

export async function listSshKeys(ctx: AppContext): Promise<SshKeyInfo[]> {
  const dir = join(ctx.paths.home, '.ssh')
  let names: string[] = []
  try {
    names = await readdir(dir)
  } catch {
    // 没有 ~/.ssh
  }
  const candidates = names
    .filter((n) => n.endsWith('.pub'))
    .sort()
    .map((n) => join(dir, n.slice(0, -'.pub'.length)))
  candidates.push(appKeyPath(ctx))
  const keys = await Promise.all(candidates.map(readKey))
  return keys.filter((k): k is SshKeyInfo => k !== null)
}

/** 生成应用专用 ed25519 密钥（已存在则复用，不覆盖），并切换到该密钥 */
export async function generateSshKey(ctx: AppContext): Promise<void> {
  const keyPath = appKeyPath(ctx)
  if (!existsSync(keyPath)) {
    const keygen = await findExecutable('ssh-keygen')
    if (!keygen) throw new UserError('没有找到 ssh-keygen，无法生成密钥')
    mkdirSync(ctx.paths.ssh, { recursive: true, mode: 0o700 })
    try {
      await execFileAsync(keygen, ['-q', '-t', 'ed25519', '-N', '', '-C', `springsense-homework@${hostname()}`, '-f', keyPath], {
        timeout: 30000,
        windowsHide: true
      })
    } catch (err) {
      const stderr = (err as { stderr?: unknown }).stderr
      throw new UserError('生成 SSH 密钥失败', typeof stderr === 'string' && stderr.trim() ? stderr.trim() : String(err))
    }
  }
  setSshKey(ctx, 'generated', keyPath)
}

/** 换了密钥（或模式）就要重新测通，清掉上次的验证结果 */
function setSshKey(ctx: AppContext, mode: SshMode, keyPath: string | null): void {
  const prev = ctx.config.get().ssh
  const changed = prev.mode !== mode || prev.keyPath !== keyPath
  ctx.config.update((c) => {
    c.ssh = { mode, keyPath, verifiedLogin: changed ? null : (prev.verifiedLogin ?? null) }
  })
  if (changed) verifiedThisRun.delete(ctx)
  if (changed && prev.verifiedLogin) ctx.emit({ type: 'settings-changed' })
}

/** null = 使用系统默认 ssh 行为；否则只接受 listSshKeys 列出的密钥或应用专用密钥 */
export async function selectSshKey(ctx: AppContext, privatePath: string | null): Promise<void> {
  if (privatePath !== null) {
    const listed = (await listSshKeys(ctx)).some((k) => k.privatePath === privatePath)
    if (!listed && !(privatePath === appKeyPath(ctx) && isFile(privatePath))) throw new UserError('找不到这个密钥文件')
  }
  if (privatePath === null) setSshKey(ctx, 'default', null)
  else setSshKey(ctx, privatePath === appKeyPath(ctx) ? 'generated' : 'existing', privatePath)
}

/** 把当前选用密钥的公钥上传到 GitHub（用已保存的 Token） */
export async function uploadCurrentSshKey(ctx: AppContext): Promise<UploadKeyResult> {
  const { mode, keyPath } = ctx.config.get().ssh
  if (mode === 'default' || !keyPath) throw new UserError('请先选择或生成 SSH 密钥')
  const publicKey = await currentPublicKey(ctx)
  if (!publicKey) throw new UserError(`找不到公钥文件：${keyPath}.pub`)
  return uploadSshKey(ctx, `SpringSense Homework (${hostname()})`, publicKey)
}

/** 解析 `ssh -T git@github.com` 的输出 */
export function parseSshTestOutput(output: string, timedOut = false): { ok: boolean; message: string; login?: string } {
  if (/successfully authenticated/i.test(output)) {
    const login = /Hi ([^!\s]+)!/.exec(output)?.[1]
    return { ok: true, message: login ? `✓ 已以 ${login} 身份连接 GitHub` : '✓ 已连接 GitHub', login }
  }
  if (/permission denied/i.test(output)) return { ok: false, message: 'GitHub 不认这把密钥，请先把公钥添加到 GitHub' }
  if (timedOut) return { ok: false, message: '连接 GitHub 超时，请检查网络' }
  const summary = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^Warning: Permanently added/i.test(l))
    .join('\n')
    .slice(0, 300)
  return { ok: false, message: summary ? `SSH 连接失败：${summary}` : 'SSH 连接失败' }
}

function runCapture(bin: string, args: string[], timeout: number): Promise<{ output: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout, windowsHide: true })
    const chunks: Buffer[] = []
    child.stdout.on('data', (c: Buffer) => chunks.push(c))
    child.stderr.on('data', (c: Buffer) => chunks.push(c))
    child.on('error', reject)
    child.on('close', (_code, signal) => resolve({ output: Buffer.concat(chunks).toString('utf8'), timedOut: signal !== null }))
  })
}

/** 用与 git 相同的 ssh 参数连接 git@github.com，验证密钥是否被 GitHub 接受 */
export async function testSsh(ctx: AppContext): Promise<{ ok: boolean; message: string }> {
  const { mode, keyPath } = ctx.config.get().ssh
  const knownHostsPath = join(ctx.paths.ssh, 'known_hosts')
  const [cmd, ...args] = sshArgv({ sshKeyPath: mode === 'default' ? null : keyPath, knownHostsPath })
  const bin = await findExecutable(cmd)
  if (!bin) throw new UserError('没有找到 ssh 命令')
  await ensureKnownHosts(knownHostsPath)
  const { output, timedOut } = await runCapture(bin, [...args, '-T', 'git@github.com'], 20000)
  const r = parseSshTestOutput(output, timedOut)
  recordSshTest(ctx, mode, keyPath, r)
  return { ok: r.ok, message: r.message }
}

/** 本次运行里已经有过明确测试结果的 ctx（测通或被拒绝；超时、网络错误不算） */
const verifiedThisRun = new WeakSet<AppContext>()

/**
 * 记下测试结果：测通 = GitHub 认出了这把密钥，界面上就算"已连接 GitHub"（不需要 Token）；GitHub 明确拒绝时清掉。
 * 部署密钥（GitHub 回 "Hi owner/repo!"）只能访问一个仓库，不算连上账号。
 * 超时、网络错误不改变已有结果（离线时不该把已经能用的 SSH 显示成没连上）。测试期间换了密钥则丢弃这次结果。
 */
function recordSshTest(ctx: AppContext, mode: SshMode, keyPath: string | null, r: { ok: boolean; login?: string; message: string }): void {
  const cur = ctx.config.get().ssh
  if (cur.mode !== mode || cur.keyPath !== keyPath) return
  const definite = r.ok || /不认这把密钥/.test(r.message)
  if (definite) verifiedThisRun.add(ctx)
  const account = r.ok && r.login && !r.login.includes('/') ? r.login : null
  const next = definite ? account : (cur.verifiedLogin ?? null)
  if (next === (cur.verifiedLogin ?? null)) return
  ctx.config.update((c) => {
    c.ssh = { ...c.ssh, verifiedLogin: next }
  })
  ctx.emit({ type: 'settings-changed' })
}

/**
 * 在用 SSH（选了密钥，或有 SSH 链接的课程）时在后台测一次；失败不报错。
 * 已经测通的每次启动也再测一次：密钥可能已从 GitHub 删除、重启后 ssh-agent 里没有密钥了。
 */
export async function verifySshInBackground(ctx: AppContext): Promise<void> {
  const c = ctx.config.get()
  if (verifiedThisRun.has(ctx)) return
  if (!c.ssh.verifiedLogin && c.ssh.mode === 'default' && !c.courses.some((x) => x.protocol === 'ssh')) return
  await testSsh(ctx).catch(() => {})
}
