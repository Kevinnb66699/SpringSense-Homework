// 命令行工具这边：连上应用的本机 socket（协议见 shared/agent.ts），发一个请求、等回复。
// 应用没在运行时（socket 不在、连不上）在后台打开它（macOS：open -g -a，不抢焦点），等它准备好再接着做
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { AGENT_BACKGROUND_ARG, AGENT_PROTOCOL, AgentError, type AgentEndpoint, type AgentErrorCode, type AgentResponse } from '@shared/agent'

/** 在后台打开应用后最多等多久（第一次打开、刚热更新完会慢一些） */
export const START_TIMEOUT_MS = 60_000
const RETRY_MS = 300

/** 命令行工具旁边的 agent.json（应用每次启动时写的）；没有、读不懂为 null */
export function readEndpoint(dir: string): AgentEndpoint | null {
  try {
    const e = JSON.parse(readFileSync(join(dir, 'agent.json'), 'utf8')) as AgentEndpoint
    return e && typeof e.socket === 'string' ? e : null
  } catch {
    return null
  }
}

/** socket 在哪：SPRINGSENSE_AGENT_SOCKET（测试、检查脚本），否则 agent.json 里的 */
export function socketOf(env: NodeJS.ProcessEnv, endpoint: AgentEndpoint | null): string {
  const s = env.SPRINGSENSE_AGENT_SOCKET || endpoint?.socket
  if (!s) throw new AgentError('not_running', '找不到 SpringSense Homework：请先打开一次应用（打开时会放好命令行工具），再试一次')
  return s
}

type SpawnFn = (cmd: string, args: string[], opts: SpawnOptions) => Pick<ChildProcess, 'unref' | 'on'>

/**
 * 怎么在后台打开应用：macOS 上 open -g -a <.app> --args --ss-background（-g 不切到前台；应用看到参数后先不显示窗口），
 * 别的系统直接启动可执行文件。开发运行（agent.json 里两个都是 null）、SPRINGSENSE_AGENT_NO_LAUNCH=1（测试）时不打开，返回 null
 */
export function launcherFor(endpoint: AgentEndpoint | null, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, spawnFn: SpawnFn = spawn): (() => void) | null {
  if (!endpoint || env.SPRINGSENSE_AGENT_NO_LAUNCH === '1') return null
  // 应用不是用 Node 的方式跑的：去掉 ELECTRON_RUN_AS_NODE（小脚本给命令行工具设的）
  const clean = { ...env }
  delete clean.ELECTRON_RUN_AS_NODE
  const opts: SpawnOptions = { stdio: 'ignore', detached: true, env: clean }
  const start = (cmd: string, args: string[]): void => {
    const child = spawnFn(cmd, args, opts)
    child.on('error', () => {})
    child.unref()
  }
  if (platform === 'darwin' && endpoint.app) return () => start('/usr/bin/open', ['-g', '-a', endpoint.app!, '--args', AGENT_BACKGROUND_ARG])
  if (endpoint.exec) return () => start(endpoint.exec!, [AGENT_BACKGROUND_ARG])
  return null
}

/**
 * 连之前看一眼 socket 所在的文件夹（macOS、Linux）：要是自己的、真的文件夹（不是符号链接）、别人进不去（0700）——
 * 临时文件夹是共用的 /tmp 时（Linux），备用位置可能被这台电脑上别的账号先建好了，在那里听着的就不是 SpringSense Homework（会把作业内容交给别人）。
 * 只有自己能进的文件夹里别人放不进 socket，所以不用再看 socket 本身。文件夹还没有（应用还没开过）时不管
 */
export function checkSocketDir(socket: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32' || typeof process.getuid !== 'function') return
  const dir = dirname(socket)
  let st
  try {
    st = lstatSync(dir)
  } catch {
    return
  }
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077) !== 0)
    throw new AgentError('not_running', `${dir} 不是只有你自己能进的文件夹（可能是这台电脑上别的账号建的），为了安全没有连它`)
}

function connectOnce(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = connect(path)
    s.once('connect', () => {
      s.off('error', reject)
      resolve(s)
    })
    s.once('error', reject)
  })
}

/** 应用没在运行（socket 不在，或者是崩溃后留下的、没人在听） */
const notRunning = (err: unknown): boolean => ['ENOENT', 'ECONNREFUSED'].includes((err as NodeJS.ErrnoException).code ?? '')

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** 连哪、没在运行时怎么打开 */
export interface ClientTarget {
  socket: string
  /** 没在运行时在后台打开应用；null = 不打开，直接说没在运行 */
  launch: (() => void) | null
}

export interface ClientOptions {
  startTimeoutMs?: number
  /** 要在后台打开应用了（命令行在 stderr 说一声，不然等着的时候像卡住了） */
  onLaunch?(): void
  platform?: NodeJS.Platform
}

export class AgentClient {
  private seq = 0
  /**
   * 正在后台打开应用：同时有几个调用（MCP 里可以）时只打开一次、一起等。这一次连上了或者超时了就清掉——
   * MCP 服务一开就是几个小时，之间应用又退出了的话，下一次调用还会再打开它
   */
  private launching = false

  /** target：每次连之前问一次（命令行工具重新读 agent.json：应用重启后 socket 可能换了、应用可能挪了位置） */
  constructor(
    private readonly target: () => ClientTarget,
    private readonly opts: ClientOptions = {}
  ) {}

  /** 做一个操作（每次一个新连接：两次调用之间应用重启了也没关系） */
  async call(op: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const socket = await this.open()
    try {
      return await this.request(socket, op, args)
    } finally {
      socket.end()
    }
  }

  private async open(): Promise<Socket> {
    const { socket, launch } = this.target()
    const platform = this.opts.platform ?? process.platform
    /** 连上了返回 socket；没在运行返回 null */
    const attempt = async (): Promise<Socket | null> => {
      checkSocketDir(socket, platform)
      try {
        return await connectOnce(socket)
      } catch (err) {
        if (!notRunning(err)) throw new AgentError('not_running', `连不上 SpringSense Homework：${(err as Error).message}`)
        return null
      }
    }
    const first = await attempt()
    if (first) return first
    if (!launch) throw new AgentError('not_running', 'SpringSense Homework 没有在运行：请先打开应用，再试一次')
    const owner = !this.launching
    if (owner) {
      this.launching = true
      this.opts.onLaunch?.()
      launch()
    }
    try {
      const timeout = this.opts.startTimeoutMs ?? START_TIMEOUT_MS
      const end = Date.now() + timeout
      while (Date.now() < end) {
        await sleep(RETRY_MS)
        const s = await attempt()
        if (s) return s
      }
      // 应用其实开着、只是没开这个服务（退回了没有它的旧版本等）时，再打开一次也没用：说要完全退出再打开
      throw new AgentError(
        'not_running',
        `在后台打开了 SpringSense Homework，但它 ${Math.round(timeout / 1000)} 秒内没准备好：如果它已经开着，请完全退出（⌘Q）再打开一次；没开着的话请手动打开它，再试一次`
      )
    } finally {
      if (owner) this.launching = false
    }
  }

  private request(socket: Socket, op: string, args: Record<string, unknown>): Promise<unknown> {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      let buf = ''
      const finish = (fn: () => void): void => {
        socket.removeAllListeners('data')
        socket.removeAllListeners('close')
        fn()
      }
      socket.setEncoding('utf8')
      socket.on('data', (chunk: string) => {
        buf += chunk
        for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          let res: AgentResponse
          try {
            res = JSON.parse(line) as AgentResponse
          } catch {
            return finish(() => reject(new AgentError('internal', 'SpringSense Homework 回的不是有效的 JSON')))
          }
          if (res.id !== id && res.id !== null) continue
          if (res.ok) return finish(() => resolve(res.result))
          const e = res.error ?? { code: 'internal' as AgentErrorCode, message: '出错了' }
          return finish(() => reject(new AgentError(e.code, e.message)))
        }
      })
      socket.on('close', () => finish(() => reject(new AgentError('not_running', 'SpringSense Homework 中途断开了连接（可能退出了）'))))
      socket.on('error', () => {})
      socket.write(JSON.stringify({ v: AGENT_PROTOCOL, id, op, args }) + '\n')
    })
  }
}
