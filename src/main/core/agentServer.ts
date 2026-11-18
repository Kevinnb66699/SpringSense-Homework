// AI 工具接入的本机服务（协议见 shared/agent.ts）：只听一个 Unix domain socket（Windows 上是命名管道），不开 TCP 端口——
// 浏览器、局域网、这台电脑上的别的账号都连不上（socket 在只有自己能进的文件夹里，文件本身也是 0600）。
// 一行一个请求，按顺序一个一个做；回复里的 Token、Key 等一律换成 ***（redact）。具体做什么交给 handle（见 agentOps.ts）
import { chmodSync, lstatSync, mkdirSync, statSync, unlinkSync } from 'node:fs'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { dirname } from 'node:path'
import { AGENT_MAX_LINE, AGENT_PROTOCOL, AgentError, type AgentResponse } from '@shared/agent'

export interface AgentServerOptions {
  /** socket 的路径（Windows 上是 \\.\pipe\… 的命名管道） */
  path: string
  /** 做一个操作；抛 AgentError 是给调用方看的错误，别的错误当成 internal */
  handle(op: string, args: unknown): Promise<unknown>
  /** 回复发出去之前过一遍：把 Token、Key 换掉 */
  redact(text: string): string
  platform?: NodeJS.Platform
  log?(message: string, err?: unknown): void
}

export interface AgentServer {
  listen(): Promise<void>
  close(): Promise<void>
}

/** 那里有没有正在听的 socket（连得上就是有） */
export function canConnect(path: string, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect(path)
    const done = (ok: boolean): void => {
      clearTimeout(timer)
      s.destroy()
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), timeoutMs)
    s.once('connect', () => done(true))
    s.once('error', () => done(false))
  })
}

/**
 * socket 所在的文件夹：建好、只有自己能进（0700）。已经有了的要是自己的、不是符号链接（临时文件夹是共用的 /tmp 时，备用位置可能被别人先建了）
 */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = lstatSync(dir)
  if (!st.isDirectory()) throw new Error(`${dir} 不是文件夹`)
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error(`${dir} 不是当前用户的`)
  if ((st.mode & 0o077) !== 0) chmodSync(dir, 0o700)
}

/**
 * 上次没正常退出（崩溃了）留下的 socket 文件：没人在听就删掉；有人在听（另一个应用在用同一个位置）就不抢。
 * 那里是普通文件、符号链接等别的东西时不删（不是我们的）
 */
async function clearStale(path: string): Promise<void> {
  let st
  try {
    st = lstatSync(path)
  } catch {
    return
  }
  if (!st.isSocket()) throw new Error(`${path} 已经有别的文件，没有覆盖它`)
  if (await canConnect(path)) throw new Error(`${path} 已经有别的程序在用`)
  unlinkSync(path)
}

const errorReply = (id: AgentResponse['id'], code: AgentError['code'], message: string): AgentResponse => ({ v: AGENT_PROTOCOL, id, ok: false, error: { code, message } })

export function createAgentServer(opts: AgentServerOptions): AgentServer {
  const platform = opts.platform ?? process.platform
  const log = opts.log ?? ((m, e) => console.error(`[agent] ${m}`, e ?? ''))
  const sockets = new Set<Socket>()
  let server: Server | null = null

  const answer = async (line: string): Promise<AgentResponse> => {
    let req: unknown
    try {
      req = JSON.parse(line)
    } catch {
      return errorReply(null, 'bad_request', '请求不是有效的 JSON')
    }
    const r = req as { v?: unknown; id?: unknown; op?: unknown; args?: unknown } | null
    const id = r && (typeof r.id === 'number' || typeof r.id === 'string') ? r.id : null
    if (!r || typeof r !== 'object' || Array.isArray(r) || id === null || typeof r.op !== 'string') return errorReply(id, 'bad_request', '请求的格式不对')
    if (r.v !== AGENT_PROTOCOL) return errorReply(id, 'version', '命令行工具和 SpringSense Homework 的版本对不上：请完全退出应用（⌘Q）再打开一次')
    try {
      return { v: AGENT_PROTOCOL, id, ok: true, result: (await opts.handle(r.op, r.args)) ?? null }
    } catch (err) {
      if (err instanceof AgentError) return errorReply(id, err.code, err.message)
      log(`${r.op} 出错`, err)
      return errorReply(id, 'internal', `SpringSense Homework 内部出错：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const onConnection = (socket: Socket): void => {
    sockets.add(socket)
    let buf: Buffer = Buffer.alloc(0)
    let queue = Promise.resolve()
    const send = (res: AgentResponse): void => {
      if (!socket.destroyed) socket.write(opts.redact(JSON.stringify(res)) + '\n')
    }
    socket.on('data', (chunk: Buffer) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
      for (let nl = buf.indexOf(10); nl >= 0; nl = buf.indexOf(10)) {
        const line = buf.subarray(0, nl).toString('utf8').trim()
        buf = buf.subarray(nl + 1)
        if (line) queue = queue.then(async () => send(await answer(line)))
      }
      if (buf.length > AGENT_MAX_LINE) {
        buf = Buffer.alloc(0)
        queue = queue.then(() => {
          send(errorReply(null, 'bad_request', '请求太长了'))
          socket.end()
        })
      }
    })
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))
  }

  return {
    async listen() {
      if (platform !== 'win32') {
        ensurePrivateDir(dirname(opts.path))
        await clearStale(opts.path)
      }
      const s = createServer(onConnection)
      await new Promise<void>((resolve, reject) => {
        s.once('error', reject)
        s.listen(opts.path, () => {
          s.off('error', reject)
          resolve()
        })
      })
      s.on('error', (err) => log('服务出错', err))
      // 不拖着进程（测试里、退出时）
      s.unref()
      server = s
      if (platform !== 'win32') {
        chmodSync(opts.path, 0o600)
        if (!statSync(opts.path).isSocket()) throw new Error('socket 没有建好')
      }
    },
    async close() {
      const s = server
      server = null
      for (const socket of sockets) socket.destroy()
      if (!s) return
      await new Promise<void>((resolve) => s.close(() => resolve()))
      // Node 关掉服务时会删 socket 文件；万一没删（被别的程序占着）再删一次
      if (platform !== 'win32')
        try {
          if (lstatSync(opts.path).isSocket()) unlinkSync(opts.path)
        } catch {
          // 已经没了
        }
    }
  }
}
