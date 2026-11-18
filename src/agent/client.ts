// 命令行工具这边：连上应用的本机 socket（协议见 shared/agent.ts），发一个请求、等回复。
// 应用没在运行时（socket 不在、连不上）在后台打开它（macOS：open -g -a，不抢焦点），等它准备好再接着做
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { join } from 'node:path'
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

export interface ClientOptions {
  socket: string
  /** 没在运行时在后台打开应用；null = 不打开，直接说没在运行 */
  launch: (() => void) | null
  startTimeoutMs?: number
}

export class AgentClient {
  private seq = 0
  private launched = false

  constructor(private readonly opts: ClientOptions) {}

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
    try {
      return await connectOnce(this.opts.socket)
    } catch (err) {
      if (!notRunning(err)) throw new AgentError('not_running', `连不上 SpringSense Homework：${(err as Error).message}`)
    }
    if (!this.opts.launch) throw new AgentError('not_running', 'SpringSense Homework 没有在运行：请先打开应用，再试一次')
    if (!this.launched) {
      this.launched = true
      this.opts.launch()
    }
    const end = Date.now() + (this.opts.startTimeoutMs ?? START_TIMEOUT_MS)
    while (Date.now() < end) {
      await sleep(RETRY_MS)
      try {
        return await connectOnce(this.opts.socket)
      } catch (err) {
        if (!notRunning(err)) throw new AgentError('not_running', `连不上 SpringSense Homework：${(err as Error).message}`)
      }
    }
    throw new AgentError('not_running', `在后台打开了 SpringSense Homework，但它 ${Math.round((this.opts.startTimeoutMs ?? START_TIMEOUT_MS) / 1000)} 秒内没准备好：请手动打开应用，再试一次`)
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
