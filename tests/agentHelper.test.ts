// 命令行工具 springsense（src/agent）：命令和退出码（0 成功 / 1 出错 / 2 用法不对）、--json、写文件的内容从哪来；
// 连应用（client.ts）：没在运行时在后台打开它（假的启动器）、等它准备好、打开的命令（open -g -a … --ss-background）；
// MCP（mcp.ts）：用官方 SDK 的 Client 连上（initialize、tools/list、tools/call、出错的结果），以及 stdio 上一行一个消息
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_BACKGROUND_ARG, AgentError } from '@shared/agent'
import { AGENT_TOOLS } from '@shared/agentTools'
import { AgentClient, launcherFor, socketOf } from '../src/agent/client'
import { HELP, parseWeekdays, runCli, when, type Call, type CliIo } from '../src/agent/cli'
import { createMcpServer, MCP_VERSIONS, runMcp } from '../src/agent/mcp'
import { createAgentServer, type AgentServer } from '../src/main/core/agentServer'

// ---------------- 命令行 ----------------

interface Run {
  code: number
  out: string
  err: string
  calls: [string, Record<string, unknown>][]
}

async function cli(argv: string[], respond: (op: string, args: Record<string, unknown>) => unknown = () => ({}), io: Partial<CliIo> = {}): Promise<Run> {
  const r: Run = { code: -1, out: '', err: '', calls: [] }
  const call: Call = async (op, args) => {
    r.calls.push([op, args])
    return respond(op, args)
  }
  r.code = await runCli(argv, call, {
    stdout: (t) => void (r.out += t),
    stderr: (t) => void (r.err += t),
    readStdin: async () => null,
    readFile: () => {
      throw new Error('ENOENT: no such file')
    },
    now: () => new Date('2026-11-17T12:00:00+08:00'),
    ...io
  })
  return r
}

const assignment = {
  name: 'CSF/assignment-6',
  id: 'me__2026-CSF/assignment-6',
  course: 'CSF',
  courseName: '2026-CSF',
  folder: 'assignment-6',
  title: '作业 6',
  deadline: '2026-11-20T21:00:00+08:00',
  deadlineSource: 'readme',
  category: 'ongoing',
  status: 'editing',
  submitted: false,
  lastSubmittedAt: null,
  unsubmittedChanges: 3,
  hidden: false,
  manual: false
}

describe('命令行：用法和退出码', () => {
  it('help：说明写到 stdout、退出码 0；什么都不写：说明写到 stderr、退出码 2', async () => {
    expect(await cli(['help'])).toMatchObject({ code: 0, out: HELP, calls: [] })
    expect(await cli([])).toMatchObject({ code: 2, err: HELP })
  })

  it('不认识的命令、选项，参数个数不对：退出码 2，不连应用', async () => {
    for (const argv of [['nope'], ['assignments', '--bogus'], ['show'], ['show', 'a', 'b'], ['read', 'a'], ['memos', 'xyz'], ['submit', 'a', '-m'], ['manual', 'add', 'x', '--weekly', '一,八']]) {
      const r = await cli(argv)
      expect(r.code, argv.join(' ')).toBe(2)
      expect(r.calls).toEqual([])
      expect(r.err).toMatch(/^springsense：/)
    }
  })

  it('应用说参数不对（invalid_args）：退出码 2；别的错误（找不到、没在运行）：1', async () => {
    const fail = (code: AgentError['code']) => () => {
      throw new AgentError(code, `出错 ${code}`)
    }
    expect(await cli(['show', 'x'], fail('invalid_args'))).toMatchObject({ code: 2, err: 'springsense：出错 invalid_args\n' })
    expect(await cli(['show', 'x'], fail('not_found'))).toMatchObject({ code: 1, err: 'springsense：出错 not_found\n' })
    expect(await cli(['courses', '--json'], fail('not_running'))).toMatchObject({ code: 1, err: '{"error":{"code":"not_running","message":"出错 not_running"}}\n' })
  })

  it('assignments：中文的一行一个作业；--json 原样给程序；--course / --all 变成参数', async () => {
    const r = await cli(['assignments', '--course', 'CSF', '--all'], () => [assignment])
    expect(r.calls).toEqual([['list_assignments', { course: 'CSF', include_history: true }]])
    // 时间按这台电脑的时区显示
    expect(r.out).toBe(`CSF/assignment-6  作业 6\n    截止 ${when(assignment.deadline)}（还有 3 天） · 编辑中，3 个文件没提交\n`)
    expect(when('2026-11-20T21:00:00+08:00')).toMatch(/^2026-11-2\d 周. \d\d:00$/)
    const j = await cli(['assignments', '--json'], () => [assignment])
    expect(JSON.parse(j.out)).toEqual([assignment])
    expect(j.calls).toEqual([['list_assignments', {}]])
  })

  it('read 原样输出内容（不加换行）；write 的内容来自 --file 或者管道，不是 UTF-8 的不收', async () => {
    const r = await cli(['read', 'CSF/assignment-6', 'a.md'], () => ({ kind: 'text', path: 'a.md', content: 'x\ny', size: 3, truncated: false, assignment: 'CSF/assignment-6' }))
    expect(r).toMatchObject({ code: 0, out: 'x\ny' })
    const written = { assignment: 'CSF/assignment-6', path: 'a.md', created: true, bytes: 5 }
    const w1 = await cli(['write', 'CSF/assignment-6', 'a.md', '--file', '/tmp/x.md'], () => written, { readFile: () => Buffer.from('hello') })
    expect(w1.calls).toEqual([['write_file', { assignment: 'CSF/assignment-6', path: 'a.md', content: 'hello' }]])
    expect(w1.out).toContain('已新建 a.md')
    const w2 = await cli(['write', 'CSF/assignment-6', 'a.md'], () => written, { readStdin: async () => Buffer.from('﻿管道') })
    expect(w2.calls[0][1].content).toBe('管道')
    expect((await cli(['write', 'CSF/assignment-6', 'a.md'])).code).toBe(2)
    expect((await cli(['write', 'a', 'b', '--file', 'x'], () => written, { readFile: () => Buffer.from([0xff, 0xfe, 0x00]) })).code).toBe(2)
    expect((await cli(['write', 'a', 'b', '--file', '/nope'])).code).toBe(2)
  })

  it('submit：-m 写提交说明；推送上去了 0，没推送上去 1（说原因）', async () => {
    const ok = { assignment: 'CSF/assignment-6', files: ['a', 'b'], message: '第一题', committed: true, commit: 'abc', pushed: true, conflict: false }
    const r = await cli(['submit', 'CSF/assignment-6', '-m', '第一题'], () => ok)
    expect(r.calls).toEqual([['submit_assignment', { assignment: 'CSF/assignment-6', message: '第一题' }]])
    expect(r).toMatchObject({ code: 0, out: '已提交并推送 CSF/assignment-6（2 个文件）：第一题\n' })
    const bad = await cli(['submit', 'x', '--message=说明'], () => ({ ...ok, pushed: false, pushError: '网络连接失败' }))
    expect(bad.code).toBe(1)
    expect(bad.out).toContain('还没推送上去：网络连接失败')
  })

  it('memos / manual 的子命令变成对应的操作和参数', async () => {
    const memo = { id: '12345678-aaaa', title: 't', content: '', done: false, remindAt: null, createdAt: '', updatedAt: '', images: 0 }
    const manual = { id: 'm-123456789', title: '周练', note: '', course: null, schedule: { kind: 'weekly' }, scheduleText: '每周一 21:00', folder: null, cycles: [] }
    const cases: [string[], string, Record<string, unknown>][] = [
      [['memos'], 'list_memos', {}],
      [['memos', 'add', '交报告', '--content', '第三章', '--remind', '2026-11-20 20:00'], 'add_memo', { title: '交报告', content: '第三章', remind_at: '2026-11-20 20:00' }],
      [['memos', 'edit', '1234', '--no-remind'], 'update_memo', { id: '1234', remind_at: null }],
      [['memos', 'done', '1234', '--undo'], 'set_memo_done', { id: '1234', done: false }],
      [['memos', 'delete', '1234'], 'delete_memo', { id: '1234' }],
      [['manual', 'add', '周练', '--weekly', '周一、三', '--time', '21:00', '--course', 'CSF'], 'add_manual_assignment', { title: '周练', weekdays: [1, 3], time: '21:00', course: 'CSF' }],
      [['manual', 'edit', 'm-12', '--course', 'none', '--deadline', '2026-11-20 21:00'], 'update_manual_assignment', { id: 'm-12', course: null, deadline: '2026-11-20 21:00' }],
      [['manual', 'done', 'm-12', '--cycle', '2026-11-20T21:00'], 'set_manual_assignment_done', { id: 'm-12', done: true, cycle: '2026-11-20T21:00' }],
      [['manual', 'delete', 'm-12'], 'delete_manual_assignment', { id: 'm-12' }]
    ]
    for (const [argv, op, args] of cases) {
      const r = await cli(argv, (o) => (o.includes('memo') ? (o === 'list_memos' ? [memo] : memo) : o === 'list_manual_assignments' ? [manual] : manual))
      expect(r.code, argv.join(' ')).toBe(0)
      expect(r.calls).toEqual([[op, args]])
    }
    expect((await cli(['memos', 'edit', '1234'])).code).toBe(2)
    expect(parseWeekdays('mon,wed,日')).toEqual([0, 1, 3])
    expect(parseWeekdays('7,1')).toEqual([0, 1])
  })
})

// ---------------- 连应用 ----------------

describe('连应用、没在运行时在后台打开', () => {
  let dir: string
  let sock: string
  let server: AgentServer | null
  beforeEach(() => {
    dir = mkdtempSync('/tmp/ssa-')
    sock = join(dir, 'run', 's.sock')
    server = null
  })
  afterEach(async () => {
    await server?.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('应用在运行：直接连上，回结果；应用说出错：AgentError（code、中文说明）', async () => {
    server = createAgentServer({ path: sock, handle: async (op) => (op === 'bad' ? Promise.reject(new AgentError('not_found', '找不到')) : { op }), redact: (t) => t })
    await server.listen()
    const c = new AgentClient({ socket: sock, launch: null })
    expect(await c.call('ping')).toEqual({ op: 'ping' })
    await expect(c.call('bad')).rejects.toMatchObject({ code: 'not_found', message: '找不到' })
  })

  it('没在运行、不能打开（开发运行、测试）：not_running', async () => {
    await expect(new AgentClient({ socket: sock, launch: null }).call('ping')).rejects.toMatchObject({ code: 'not_running', message: expect.stringContaining('没有在运行') })
  })

  it('没在运行：调一次启动器（只一次），等 socket 准备好再做；一直没好：超时说明', async () => {
    const launch = vi.fn(() => {
      setTimeout(() => {
        server = createAgentServer({ path: sock, handle: async (op) => ({ op, ok: true }), redact: (t) => t })
        void server.listen()
      }, 400)
    })
    const c = new AgentClient({ socket: sock, launch, startTimeoutMs: 10_000 })
    expect(await c.call('list_courses')).toEqual({ op: 'list_courses', ok: true })
    expect(await c.call('ping')).toEqual({ op: 'ping', ok: true })
    expect(launch).toHaveBeenCalledTimes(1)
    const never = vi.fn()
    await expect(new AgentClient({ socket: join(dir, 'never.sock'), launch: never, startTimeoutMs: 700 }).call('ping')).rejects.toMatchObject({ code: 'not_running', message: expect.stringContaining('没准备好') })
    expect(never).toHaveBeenCalledTimes(1)
  })

  it('崩溃后留下的 socket 文件（没人在听）也算没在运行', async () => {
    const s: Server = createServer()
    await new Promise<void>((r) => s.listen(join(dir, 'stale.sock'), r))
    // 不让 Node 删掉 socket 文件：直接关掉听的 fd（模拟崩溃）
    ;(s as unknown as { _handle: { close(): void } })._handle.close()
    await expect(new AgentClient({ socket: join(dir, 'stale.sock'), launch: null }).call('ping')).rejects.toMatchObject({ code: 'not_running' })
  })

  it('怎么打开：macOS 上 open -g -a <.app> --args --ss-background（去掉 ELECTRON_RUN_AS_NODE）；别的系统直接启动；开发运行 / NO_LAUNCH 不打开', () => {
    const spawned: { cmd: string; args: string[]; env: NodeJS.ProcessEnv | undefined; detached?: boolean }[] = []
    const spawnFn = (cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; detached?: boolean }) => {
      spawned.push({ cmd, args, env: opts.env, detached: opts.detached })
      return { unref: () => {}, on: () => ({}) } as never
    }
    const endpoint = { v: 1, socket: '/s', app: '/Applications/SpringSense Homework.app', exec: null, version: '1' }
    launcherFor(endpoint, { ELECTRON_RUN_AS_NODE: '1', HOME: '/h' }, 'darwin', spawnFn)!()
    expect(spawned[0]).toEqual({ cmd: '/usr/bin/open', args: ['-g', '-a', '/Applications/SpringSense Homework.app', '--args', AGENT_BACKGROUND_ARG], env: { HOME: '/h' }, detached: true })
    launcherFor({ ...endpoint, app: null, exec: '/opt/ss/springsense-homework' }, {}, 'linux', spawnFn)!()
    expect(spawned[1]).toMatchObject({ cmd: '/opt/ss/springsense-homework', args: [AGENT_BACKGROUND_ARG] })
    expect(launcherFor({ ...endpoint, app: null }, {}, 'darwin', spawnFn)).toBeNull()
    expect(launcherFor(endpoint, { SPRINGSENSE_AGENT_NO_LAUNCH: '1' }, 'darwin', spawnFn)).toBeNull()
    expect(launcherFor(null, {}, 'darwin', spawnFn)).toBeNull()
    expect(socketOf({ SPRINGSENSE_AGENT_SOCKET: '/env.sock' }, endpoint)).toBe('/env.sock')
    expect(socketOf({}, endpoint)).toBe('/s')
    expect(() => socketOf({}, null)).toThrow(/请先打开一次应用/)
  })
})

// ---------------- MCP ----------------

/** SDK 的 Client 和我们的 MCP 服务之间：一行一个 JSON，和 stdio 上一样（只是不经过进程） */
class LineTransport implements Transport {
  onmessage?: (m: JSONRPCMessage) => void
  onclose?: () => void
  onerror?: (e: Error) => void
  private handle: (line: string) => Promise<void>
  constructor(call: Call) {
    this.handle = createMcpServer({ call, version: '9.9.9', write: (line) => queueMicrotask(() => this.onmessage?.(JSON.parse(line) as JSONRPCMessage)) })
  }
  async start(): Promise<void> {}
  async send(m: JSONRPCMessage): Promise<void> {
    void this.handle(JSON.stringify(m))
  }
  async close(): Promise<void> {
    this.onclose?.()
  }
}

describe('MCP（用官方 SDK 的 Client 连）', () => {
  it('initialize：版本协商、服务的名字和说明；tools/list：全部工具，带 JSON Schema 和 annotations', async () => {
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(new LineTransport(async () => ({})))
    expect(client.getServerVersion()).toMatchObject({ name: 'springsense', version: '9.9.9' })
    expect(client.getServerCapabilities()).toMatchObject({ tools: {} })
    expect(client.getInstructions()).toMatch(/SpringSense Homework/)
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name)).toEqual(AGENT_TOOLS.map((t) => t.name))
    const submit = tools.find((t) => t.name === 'submit_assignment')!
    expect(submit.description).toMatch(/PUSH TO THE STUDENT'S GITHUB HOMEWORK REPOSITORY/)
    expect(submit.inputSchema).toMatchObject({ type: 'object', required: ['assignment'] })
    expect(submit.annotations).toMatchObject({ openWorldHint: true, readOnlyHint: false })
    expect(tools.find((t) => t.name === 'list_assignments')!.annotations).toMatchObject({ readOnlyHint: true })
    for (const t of tools) expect(t.name).toMatch(/^[a-z][a-z_]*$/)
    await client.close()
  })

  it('tools/call：转给应用（工具名就是操作名），结果是一段 JSON 文字；应用说不行时 isError；不认识的工具是协议错误', async () => {
    const calls: [string, Record<string, unknown>][] = []
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(
      new LineTransport(async (op, args) => {
        calls.push([op, args])
        if (op === 'write_file') throw new AgentError('unsaved', '「a.md」在 SpringSense Homework 的编辑器里还有没保存的修改')
        return [assignment]
      })
    )
    const r = await client.callTool({ name: 'list_assignments', arguments: { include_history: true } })
    expect(calls).toEqual([['list_assignments', { include_history: true }]])
    expect(r.isError).toBe(false)
    expect(JSON.parse((r.content as { type: string; text: string }[])[0].text)).toEqual([assignment])
    const bad = await client.callTool({ name: 'write_file', arguments: { assignment: 'x', path: 'a.md', content: 'y' } })
    expect(bad.isError).toBe(true)
    expect((bad.content as { text: string }[])[0].text).toContain('没保存的修改')
    await expect(client.callTool({ name: 'rm_rf', arguments: {} })).rejects.toThrow(/Unknown tool/)
    await client.close()
  })

  it('stdio：一行一个消息；客户端要的版本认得就用它、不认得回最新的；通知不回；不是 JSON 回 Parse error；stdin 关了等手上的做完', async () => {
    const input = new PassThrough()
    const out: unknown[] = []
    let release!: () => void
    const slow = new Promise<void>((r) => (release = r))
    const done = runMcp(input, {
      call: async () => {
        await slow
        return { ok: 1 }
      },
      version: '1',
      write: (line) => out.push(JSON.parse(line))
    })
    const send = (m: unknown): boolean => input.write(JSON.stringify(m) + '\n')
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'x', version: '1' } } })
    send({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: 'x', version: '1' } } })
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_courses', arguments: {} } })
    input.write('not json\n')
    send({ jsonrpc: '2.0', id: 4, method: 'resources/list' })
    send({ jsonrpc: '2.0', id: 5, method: 'ping' })
    input.end()
    setTimeout(release, 50)
    await done
    const byId = (id: unknown) => out.find((m) => (m as { id: unknown }).id === id) as Record<string, any>
    expect(byId(1).result.protocolVersion).toBe('2024-11-05')
    expect(byId(2).result.protocolVersion).toBe(MCP_VERSIONS[0])
    expect(byId(3).result).toEqual({ content: [{ type: 'text', text: '{"ok":1}' }], isError: false })
    expect(byId(null).error.code).toBe(-32700)
    expect(byId(4).error.code).toBe(-32601)
    expect(byId(5).result).toEqual({})
    expect(out).toHaveLength(6)
  })
})
