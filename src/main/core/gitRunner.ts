import { spawn, type ChildProcess } from 'node:child_process'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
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
  /** 访问远端（clone / fetch / push / ls-remote）时设为 true：注入 Token / SSH 认证环境变量，长时间没有输出时中止 */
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
  /** 网络命令连续多久没有任何输出就判定卡住并中止（毫秒），默认 5 分钟；测试里调小 */
  networkIdleTimeoutMs?: number
}

/**
 * 每条 git 命令都带的参数：路径按字面匹配（文件名里的 [ ] * 不当通配符）、关闭路径转义（中文文件名原样输出）、关闭颜色、
 * 关闭 fsmonitor（仓库自己的 .git/config 可以把 core.fsmonitor 设成任意命令，git status 时会运行；别人给的仓库也一样。应用用不到它）
 */
const BASE_ARGS = ['--literal-pathspecs', '-c', 'core.quotepath=false', '-c', 'color.ui=false', '-c', 'core.fsmonitor=false']

/** 网络命令额外的参数：HTTPS 连续 60 秒低于 1KB/s 即中止（git 默认永不超时） */
const NETWORK_ARGS = ['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=60']
/**
 * 网络命令没有总时长上限（慢但仍在传输的大仓库 clone 不能被杀掉，clone/fetch 无法续传），
 * 只在连续这么久 stdout/stderr 都没有输出时中止；clone/fetch/push 自动加 --progress，传输中约每秒都有输出
 */
const NETWORK_IDLE_TIMEOUT_MS = 5 * 60 * 1000
const PROGRESS_COMMANDS = new Set(['clone', 'fetch', 'push'])
/** 中止时先 SIGTERM（让 git 清理半成品），过了宽限期还没退出再 SIGKILL */
const KILL_GRACE_MS = 5000

/** GitHub 官方公布的 SSH 主机公钥，预置进应用的 known_hosts，首次连接不再"信任第一次见到的" */
export const GITHUB_HOST_KEYS = [
  'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl',
  'github.com ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEmKSENjQEezOmxkZMy7opKgwFB9nkt5YRrYMjNuG5N87uRgg6CLrbo5wAdT/y6v0mKV0U2w0WZ2YB/++Tpockg=',
  'github.com ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQCj7ndNxQowgcQnjshcLrqPEiiphnt+VTTvDP6mHBL9j1aNUkY4Ue1gvwnGLVlOhGeYrnZaMgRK6+PKCUXaDbC7qtbW8gIkhL7aGCsOr/C56SJMy/BCZfxd1nWzAOxSDPgVsmerOBYfNqltV9/hWCqBywINIR+5dIg6JTJ72pcEpEjcYgXkE2YEFXV1JHnsKgbLWNlhScqb2UmyRkQyytRLtL+38TGxkxCflmO+5Z8CSSNY7GidjMIZ7Q4zMjA2n1nGrlTDkzwDCsw+wqFPGQA179cnfGWOWRVruj16z6XyvxvjJwbz0wQZ75XK5tKSb7FNyeIEs4TT4jk+S4dhPeAUC5y+bDYirYgM4GC7uEnztnZyaVWQ7B381AK4Qdrwt51ZqExKbQpTUNn+EjqoTwvqNj4kqx5QUCI0ThS/YkOxJCXmPUWZbhjpCg56i+2aB6CmK2JGhn57K5mj0MNdBXA4/WnwH6XoPWJzK5Nyu2zB3nAZp+S5hpQs+p1vN1/wsjk='
]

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

  env.GIT_SSH_COMMAND = sshArgv(auth).map(shellQuote).join(' ')
  return env
}

/** POSIX shell 单引号转义：git 用 sh 执行 GIT_SSH_COMMAND，双引号里 $( ) 和反引号仍会被展开 */
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** ssh 按空白切分 -o 选项的值（UserKnownHostsFile 可以列多个文件），含空格的路径要在值里加双引号 */
function sshQuote(s: string): string {
  return `"${s.replace(/[\\"]/g, '\\$&')}"`
}

/**
 * ssh 的 argv（不含目标主机）；git 用它拼 GIT_SSH_COMMAND，"测试 SSH 连接"直接 spawn 它。
 * 先查应用的 known_hosts（预置了 GitHub 官方公钥，新主机也记在这里），再查用户自己的 ~/.ssh/known_hosts。
 */
export function sshArgv(auth: Pick<AuthConfig, 'sshKeyPath' | 'knownHostsPath'>): string[] {
  const slash = (p: string): string => p.replace(/\\/g, '/')
  const argv = [
    'ssh',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    `UserKnownHostsFile=${sshQuote(slash(auth.knownHostsPath))} ${sshQuote('~/.ssh/known_hosts')}`,
    '-o',
    'ConnectTimeout=20',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=4'
  ]
  if (auth.sshKeyPath) argv.push('-i', slash(auth.sshKeyPath), '-o', 'IdentitiesOnly=yes')
  return argv
}

/** 确保应用的 known_hosts 含 GitHub 官方主机公钥：文件不存在则创建，缺哪行补哪行 */
export async function ensureKnownHosts(path: string): Promise<void> {
  const text = await readFile(path, 'utf8').catch(() => '')
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()))
  const missing = GITHUB_HOST_KEYS.filter((k) => !have.has(k))
  if (!missing.length) return
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await appendFile(path, `${text && !text.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`)
}

type ExecResult = { stdout: string | Buffer; stderr: string; exitCode: number }

export function createGitRunner(config: GitRunnerConfig): GitRunner {
  const networkIdleTimeoutMs = config.networkIdleTimeoutMs ?? NETWORK_IDLE_TIMEOUT_MS

  async function envFor(opts: GitRunOptions): Promise<Record<string, string>> {
    if (!opts.network) return { ...BASE_ENV, ...(opts.env ?? {}) }
    const auth = config.getAuth()
    // ssh 用 known_hosts 之前先补好 GitHub 官方公钥；写入失败不影响 HTTPS
    if (auth.knownHostsPath) await ensureKnownHosts(auth.knownHostsPath).catch(() => {})
    return { ...BASE_ENV, ...buildAuthEnv(auth), ...(opts.env ?? {}) }
  }

  /** 无响应被杀掉：按 git 的 fatal 返回 128，stderr 末尾的 "timed out" 让 explainGitError 给出"网络超时" */
  function timedOut(stderr: string, binary: boolean): ExecResult {
    const note = `fatal: timed out: no network activity for ${Math.round(networkIdleTimeoutMs / 1000)}s, killed by SpringSense Homework`
    return { stdout: binary ? Buffer.alloc(0) : '', stderr: `${stderr}\n${note}`.trim(), exitCode: 128 }
  }

  /**
   * stdout / stderr 连续 networkIdleTimeoutMs 没有输出就杀掉进程，并把 state.timedOut 置为 true。
   * 只发信号：调用方照常等进程真正退出（'close'）再返回，免得 git 还在清理半成品时调用方就去删目录或重试。
   */
  function watchIdle(child: ChildProcess, state: { timedOut: boolean }): void {
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = (): void => {
      if (state.timedOut) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        state.timedOut = true
        child.kill()
        timer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS)
      }, networkIdleTimeoutMs)
    }
    child.stdout?.on('data', arm)
    child.stderr?.on('data', arm)
    child.once('exit', () => {
      clearTimeout(timer)
      // git 已退出，但它启动的 ssh 等子进程可能还占着同一个输出管道，'close' 不再等它们
      if (state.timedOut) {
        child.stdout?.destroy()
        child.stderr?.destroy()
      }
    })
    child.once('error', () => clearTimeout(timer))
    arm()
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

  async function exec(args: string[], opts: GitRunOptions, binary: boolean): Promise<ExecResult> {
    const progress = opts.network && PROGRESS_COMMANDS.has(args[0]) && !args.includes('--progress')
    const full = [...BASE_ARGS, ...(opts.network ? NETWORK_ARGS : []), ...(progress ? [args[0], '--progress', ...args.slice(1)] : args)]
    const env = await envFor(opts)
    // 网络命令卡住（长时间没有任何输出）时中止，保证 fetch/push 不会一直占着课程锁
    const idle = { timedOut: false }
    const { source, systemPath } = config.getSource()
    if (source === 'bundled') {
      try {
        const r = await dugiteExec(full, opts.cwd, {
          env,
          stdin: opts.stdin,
          encoding: binary ? 'buffer' : 'utf8',
          processCallback: (child) => {
            attachLines(child, opts.onStderrLine)
            if (opts.network) watchIdle(child, idle)
          }
        })
        const stderr = Buffer.isBuffer(r.stderr) ? r.stderr.toString('utf8') : r.stderr
        if (idle.timedOut) return timedOut(stderr, binary)
        return { stdout: r.stdout, stderr, exitCode: r.exitCode }
      } catch (err) {
        if (!idle.timedOut) throw err
        return timedOut(String((err as { stderr?: unknown }).stderr ?? ''), binary)
      }
    }
    return new Promise((resolve, reject) => {
      const child = spawn(systemPath || 'git', full, { cwd: opts.cwd, env: { ...process.env, ...env } })
      const out: Buffer[] = []
      const err: Buffer[] = []
      child.stdout.on('data', (c: Buffer) => out.push(c))
      child.stderr.on('data', (c: Buffer) => err.push(c))
      attachLines(child, opts.onStderrLine)
      if (opts.network) watchIdle(child, idle)
      child.on('error', reject)
      child.on('close', (code) => {
        const stderr = Buffer.concat(err).toString('utf8')
        if (idle.timedOut) return resolve(timedOut(stderr, binary))
        const stdout = Buffer.concat(out)
        resolve({ stdout: binary ? stdout : stdout.toString('utf8'), stderr, exitCode: code ?? 1 })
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
