import { spawn, type ChildProcess } from 'node:child_process'
import { exec as dugiteExec } from 'dugite'
import { GitError } from './errors'
import type { GitSource } from '@shared/types'

export interface GitResult {
  stdout: string
  stderr: string
  exitCode: number
}

export interface GitRunOptions {
  cwd: string
  /** 访问远端（clone / fetch / push / ls-remote）时设为 true，会注入 Token / SSH 认证环境变量 */
  network?: boolean
  env?: Record<string, string>
  stdin?: string
  /** 逐行回调 stderr，用于解析 --progress 输出 */
  onStderrLine?: (line: string) => void
}

export interface GitRunner {
  /** 非 0 退出码不会抛错，调用方自己看 exitCode */
  run(args: string[], opts: GitRunOptions): Promise<GitResult>
  /** 非 0 退出码抛 GitError（带 stderr） */
  runOk(args: string[], opts: GitRunOptions): Promise<string>
  /** 以 Buffer 读取 stdout（git show <sha>:<path> 读二进制文件） */
  runBuffer(args: string[], opts: GitRunOptions): Promise<{ stdout: Buffer; stderr: string; exitCode: number }>
  version(): Promise<string | null>
}

export interface AuthConfig {
  token: string | null
  sshKeyPath: string | null
  knownHostsPath: string
}

export interface GitRunnerConfig {
  getSource(): { source: GitSource; systemPath: string | null }
  getAuth(): AuthConfig
}

/** 每条 git 命令都带的参数：路径按字面匹配（文件名里的 [ ] * 不当通配符）、关闭路径转义（中文文件名原样输出）、关闭颜色 */
const BASE_ARGS = ['--literal-pathspecs', '-c', 'core.quotepath=false', '-c', 'color.ui=false']

const BASE_ENV: Record<string, string> = {
  GIT_TERMINAL_PROMPT: '0',
  // 只读命令（git status）不去抢 index.lock，避免和锁内的写操作冲突
  GIT_OPTIONAL_LOCKS: '0',
  GCM_INTERACTIVE: 'never',
  GIT_ASKPASS: '',
  SSH_ASKPASS: '',
  LANGUAGE: 'C',
  LC_MESSAGES: 'C'
}

/**
 * 认证环境变量：
 * - HTTPS：有 Token 时清空 credential.helper，并通过 http.<github>.extraheader 注入 Basic 认证（同 actions/checkout），
 *   用 GIT_CONFIG_COUNT 环境变量传入，Token 不会出现在命令行参数里。
 * - SSH：GIT_SSH_COMMAND 指定密钥（可选）、BatchMode（不弹交互）、应用自己的 known_hosts。
 */
export function buildAuthEnv(auth: AuthConfig): Record<string, string> {
  const env: Record<string, string> = {}
  const cfg: [string, string][] = []
  if (auth.token) {
    const basic = Buffer.from(`x-access-token:${auth.token}`).toString('base64')
    cfg.push(['credential.helper', ''])
    cfg.push(['http.https://github.com/.extraheader', `AUTHORIZATION: basic ${basic}`])
  }
  cfg.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k
    env[`GIT_CONFIG_VALUE_${i}`] = v
  })
  if (cfg.length) env.GIT_CONFIG_COUNT = String(cfg.length)

  const q = (p: string): string => (/^[\w./:=@-]+$/.test(p) ? p : `"${p.replace(/"/g, '\\"')}"`)
  env.GIT_SSH_COMMAND = sshArgv(auth).map(q).join(' ')
  return env
}

/** ssh 的 argv（不含目标主机）；git 用它拼 GIT_SSH_COMMAND，"测试 SSH 连接"直接 spawn 它 */
export function sshArgv(auth: Pick<AuthConfig, 'sshKeyPath' | 'knownHostsPath'>): string[] {
  const slash = (p: string): string => p.replace(/\\/g, '/')
  const argv = ['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', `UserKnownHostsFile=${slash(auth.knownHostsPath)}`]
  if (auth.sshKeyPath) argv.push('-i', slash(auth.sshKeyPath), '-o', 'IdentitiesOnly=yes')
  return argv
}

export function createGitRunner(config: GitRunnerConfig): GitRunner {
  function envFor(opts: GitRunOptions): Record<string, string> {
    return { ...BASE_ENV, ...(opts.network ? buildAuthEnv(config.getAuth()) : {}), ...(opts.env ?? {}) }
  }

  function attachLines(child: ChildProcess, onLine?: (line: string) => void): void {
    if (!onLine || !child.stderr) return
    let buf = ''
    child.stderr.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      const parts = buf.split(/[\r\n]/)
      buf = parts.pop() ?? ''
      for (const p of parts) if (p.trim()) onLine(p)
    })
  }

  async function exec(args: string[], opts: GitRunOptions, binary: boolean): Promise<{ stdout: string | Buffer; stderr: string; exitCode: number }> {
    const full = [...BASE_ARGS, ...args]
    const env = envFor(opts)
    const { source, systemPath } = config.getSource()
    if (source === 'bundled') {
      const r = await dugiteExec(full, opts.cwd, {
        env,
        stdin: opts.stdin,
        encoding: binary ? 'buffer' : 'utf8',
        processCallback: (child) => attachLines(child, opts.onStderrLine)
      })
      const stderr = Buffer.isBuffer(r.stderr) ? r.stderr.toString('utf8') : r.stderr
      return { stdout: r.stdout, stderr, exitCode: r.exitCode }
    }
    return new Promise((resolve, reject) => {
      const child = spawn(systemPath || 'git', full, { cwd: opts.cwd, env: { ...process.env, ...env } })
      const out: Buffer[] = []
      const err: Buffer[] = []
      child.stdout.on('data', (c: Buffer) => out.push(c))
      child.stderr.on('data', (c: Buffer) => err.push(c))
      attachLines(child, opts.onStderrLine)
      child.on('error', reject)
      child.on('close', (code) => {
        const stdout = Buffer.concat(out)
        resolve({ stdout: binary ? stdout : stdout.toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), exitCode: code ?? 1 })
      })
      if (opts.stdin !== undefined) child.stdin.end(opts.stdin)
      else child.stdin.end()
    })
  }

  const runner: GitRunner = {
    async run(args, opts) {
      const r = await exec(args, opts, false)
      return { stdout: r.stdout as string, stderr: r.stderr, exitCode: r.exitCode }
    },
    async runOk(args, opts) {
      const r = await runner.run(args, opts)
      if (r.exitCode !== 0) throw new GitError(args, r.exitCode, r.stderr || r.stdout)
      return r.stdout
    },
    async runBuffer(args, opts) {
      const r = await exec(args, opts, true)
      return { stdout: r.stdout as Buffer, stderr: r.stderr, exitCode: r.exitCode }
    },
    async version() {
      try {
        const r = await runner.run(['--version'], { cwd: process.cwd() })
        return r.exitCode === 0 ? r.stdout.trim().replace(/^git version\s*/, '') : null
      } catch {
        return null
      }
    }
  }
  return runner
}
