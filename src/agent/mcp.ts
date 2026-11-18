// springsense mcp：MCP 服务（stdio，一行一个 JSON-RPC 2.0 消息）。工具就是 shared/agentTools.ts 那张表，调用时转给应用（client.ts）。
// initialize、tools/list、ping 自己回答，不用连应用；tools/call 时才连（应用没在运行时在后台打开它）。
// stdout 只写 MCP 的消息，别的（出错的细节）写 stderr
import { AgentError } from '@shared/agent'
import { AGENT_TOOL_MAP, AGENT_TOOLS } from '@shared/agentTools'

/** 认得的 MCP 协议版本（新的在前）：客户端要的在里面就用它，不在就回最新的、由客户端决定还连不连 */
export const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

const INSTRUCTIONS =
  'SpringSense Homework is the student\'s desktop app for SpringSense course homework kept in GitHub repositories. With these tools you can see the courses and assignments (with deadlines), read an assignment\'s description and files, create / edit / delete files inside an assignment folder (the student can undo with ⌘Z in the app), refresh from the teachers\' repositories, submit an assignment (commit and push to GitHub: immediate and visible to the teacher, so only when the student asks), and manage memos and hand-added assignments. Assignments are named like "CSF/assignment-6" (course code / folder). If the app is not running it is started in the background on the first tool call.'

type Id = string | number | null
interface Message {
  jsonrpc?: unknown
  id?: unknown
  method?: unknown
  params?: unknown
}

export interface McpServerOptions {
  /** 做一个操作（转给应用） */
  call(op: string, args: Record<string, unknown>): Promise<unknown>
  /** 写一行到 stdout */
  write(line: string): void
  version: string
  log?(message: string): void
}

type Reply = Record<string, unknown>

/** 一行进来（一条消息，或者一批），按需回一行（通知不回） */
export function createMcpServer(opts: McpServerOptions): (line: string) => Promise<void> {
  const send = (msg: unknown): void => opts.write(JSON.stringify(msg))
  const result = (id: Id, r: unknown): Reply => ({ jsonrpc: '2.0', id, result: r })
  const error = (id: Id, code: number, message: string): Reply => ({ jsonrpc: '2.0', id, error: { code, message } })

  const callTool = async (params: Record<string, unknown>): Promise<unknown> => {
    const name = params.name
    const tool = typeof name === 'string' ? AGENT_TOOL_MAP.get(name) : undefined
    if (!tool) throw Object.assign(new Error(`Unknown tool: ${String(name)}`), { rpc: -32602 })
    const args = params.arguments === undefined ? {} : params.arguments
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw Object.assign(new Error('arguments must be an object'), { rpc: -32602 })
    try {
      const r = await opts.call(tool.name, args as Record<string, unknown>)
      return { content: [{ type: 'text', text: JSON.stringify(r) }], isError: false }
    } catch (err) {
      // 应用说做不了（参数不对、找不到、有没保存的修改、没在运行…）：照 MCP 的规矩当工具的结果回去，让 AI 看到原因
      const message = err instanceof AgentError ? err.message : `出错了：${(err as Error).message}`
      if (!(err instanceof AgentError)) opts.log?.(`[mcp] ${tool.name} 出错: ${(err as Error).stack ?? err}`)
      return { content: [{ type: 'text', text: message }], isError: true }
    }
  }

  /** 一条消息：要回的返回回复；回复（我们不发请求）、通知（notifications/initialized、cancelled…）返回 undefined */
  const answer = async (raw: unknown): Promise<Reply | undefined> => {
    const msg = raw as Message
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0') return error(null, -32600, 'Invalid Request')
    const hasId = typeof msg.id === 'string' || typeof msg.id === 'number'
    if (typeof msg.method !== 'string') return
    if (!hasId) return
    const id = msg.id as string | number
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>
    try {
      switch (msg.method) {
        case 'initialize': {
          const want = params.protocolVersion
          return result(id, {
            protocolVersion: typeof want === 'string' && MCP_VERSIONS.includes(want) ? want : MCP_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'springsense', title: 'SpringSense Homework', version: opts.version },
            instructions: INSTRUCTIONS
          })
        }
        case 'ping':
          return result(id, {})
        case 'tools/list':
          return result(id, {
            tools: AGENT_TOOLS.map((t) => ({ name: t.name, title: t.annotations.title, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations }))
          })
        case 'tools/call':
          return result(id, await callTool(params))
        default:
          return error(id, -32601, `Method not found: ${msg.method}`)
      }
    } catch (err) {
      const rpc = (err as { rpc?: number }).rpc
      return error(id, rpc ?? -32603, (err as Error).message)
    }
  }

  return async (line) => {
    let msg: unknown
    try {
      msg = JSON.parse(line)
    } catch {
      return send(error(null, -32700, 'Parse error'))
    }
    // 一批（JSON-RPC 的 batch：2025-03-26 及以前的协议版本里客户端可以这样发）：每条照常做，回一个数组；都是通知时什么都不回
    if (Array.isArray(msg)) {
      if (!msg.length) return send(error(null, -32600, 'Invalid Request'))
      const replies = (await Promise.all(msg.map(answer))).filter((r): r is Reply => !!r)
      if (replies.length) send(replies)
      return
    }
    const reply = await answer(msg)
    if (reply) send(reply)
  }
}

/** 从 stdin 一行一行读，几个工具调用可以同时进行；stdin 关了（客户端退出）等手上的做完再结束 */
export function runMcp(input: NodeJS.ReadableStream, opts: McpServerOptions): Promise<void> {
  const handle = createMcpServer(opts)
  const pending = new Set<Promise<void>>()
  let buf = ''
  return new Promise((resolve) => {
    input.setEncoding('utf8')
    input.on('data', (chunk: string) => {
      buf += chunk
      for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        const p = handle(line).catch((err: unknown) => opts.log?.(`[mcp] ${String(err)}`))
        pending.add(p)
        void p.finally(() => pending.delete(p))
      }
    })
    input.on('end', () => {
      const last = buf.trim()
      if (last) pending.add(handle(last))
      void Promise.allSettled([...pending]).then(() => resolve())
    })
  })
}
