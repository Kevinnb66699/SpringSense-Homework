// 命令行工具 springsense（src/agent）：命令和退出码（0 成功 / 1 出错 / 2 用法不对）、--json、写文件的内容从哪来；
// 连应用（client.ts）：没在运行时在后台打开它（假的启动器）、等它准备好、打开的命令（open -g -a … --ss-background）；
// MCP（mcp.ts）：用官方 SDK 的 Client 连上（initialize、tools/list、tools/call、出错的结果），以及 stdio 上一行一个消息
import { chmodSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_BACKGROUND_ARG, AgentError } from '@shared/agent'
import { AGENT_TOOLS } from '@shared/agentTools'
import { AgentClient, launcherFor, socketOf, type ClientTarget } from '../src/agent/client'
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

  it('<命令> --help / -h（AI 工具常这样查用法）：说明写到 stdout、退出码 0、不连应用；--version 就是 version；写在 -- 后面的不算', async () => {
    for (const argv of [['--help'], ['-h'], ['write', '--help'], ['write', 'CSF/assignment-6', 'a.md', '-h'], ['memos', 'add', '--help'], ['manual', '--help'], ['nope', '--help'], ['--json', 'submit', '-h']])
      expect(await cli(argv), argv.join(' ')).toMatchObject({ code: 0, out: HELP, err: '', calls: [] })
    expect(await cli(['--version'], () => ({ app: 'SpringSense Homework', version: '0.2.42', protocol: 1 }))).toMatchObject({ code: 0, out: 'SpringSense Homework 0.2.42\n', calls: [['ping', {}]] })
    const literal = await cli(['memos', 'add', '--', '--help'], () => ({ id: 'abcdefgh1', title: '--help' }))
    expect(literal.calls).toEqual([['add_memo', { title: '--help' }]])
    // 不认识的选项：说怎么看用法
    expect((await cli(['write', 'a', 'b', '--bogus'])).err).toContain('springsense write --help')
  })

  it('不认识的命令、选项，参数个数不对：退出码 2，不连应用', async () => {
    for (const argv of [
      ['nope'],
      ['assignments', '--bogus'],
      ['show'],
      ['show', 'a', 'b'],
      ['read', 'a'],
      ['memos', 'xyz'],
      ['submit', 'a', '-m'],
      ['manual', 'add', 'x', '--weekly', '一,八'],
      // 对象原型上的名字不是命令、不是选项
      ['constructor'],
      ['toString'],
      ['__proto__'],
      ['memos', 'hasOwnProperty'],
      ['manual', 'constructor'],
      ['courses', '--constructor'],
      ['memos', 'add', 'x', '--toString', 'y']
    ]) {
      const r = await cli(argv)
      expect(r.code, argv.join(' ')).toBe(2)
      expect(r.calls).toEqual([])
      expect(r.err).toMatch(/^springsense：/)
    }
  })

  it('--json 写在命令前面也行', async () => {
    const r = await cli(['--json', 'courses'], () => [{ code: 'CSF' }])
    expect(r).toMatchObject({ code: 0, err: '' })
    expect(JSON.parse(r.out)).toEqual([{ code: 'CSF' }])
    expect(r.calls).toEqual([['list_courses', {}]])
    expect((await cli(['--json'])).code).toBe(2)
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
    const r = await cli(['read', 'CSF/assignment-6', 'a.md'], () => ({ kind: 'text', path: 'a.md', content: 'x\ny', size: 3, offset: 0, truncated: false, assignment: 'CSF/assignment-6' }))
    expect(r).toMatchObject({ code: 0, out: 'x\ny' })
    // 命令行一次读 1 MB（输出可以接 head、sed；MCP 默认一次 40 KB）
    expect(r.calls).toEqual([['read_file', { assignment: 'CSF/assignment-6', path: 'a.md', max_bytes: 1024 * 1024 }]])
    const written = { assignment: 'CSF/assignment-6', path: 'a.md', created: true, bytes: 5 }
    const w1 = await cli(['write', 'CSF/assignment-6', 'a.md', '--file', '/tmp/x.md'], () => written, { readFile: () => Buffer.from('hello') })
    expect(w1.calls).toEqual([['write_file', { assignment: 'CSF/assignment-6', path: 'a.md', content: 'hello' }]])
    expect(w1.out).toContain('已新建 a.md')
    const w2 = await cli(['write', 'CSF/assignment-6', 'a.md'], () => written, { readStdin: async () => Buffer.from('﻿管道') })
    expect(w2.calls[0][1].content).toBe('管道')
    expect((await cli(['write', 'CSF/assignment-6', 'a.md'])).code).toBe(2)
    // stdin 是 /dev/null、关着的（AI 工具忘了接管道）：什么都没传进来，不是「写成空文件」——用法不对，不连应用
    const empty = await cli(['write', 'CSF/assignment-6', 'a.md'], () => written, { readStdin: async () => Buffer.alloc(0) })
    expect(empty).toMatchObject({ code: 2, calls: [] })
    expect(empty.err).toContain('--file /dev/null')
    // 要写空文件：--file /dev/null
    const blank = await cli(['write', 'CSF/assignment-6', 'a.md', '--file', '/dev/null'], () => written, { readFile: () => Buffer.alloc(0) })
    expect(blank.code).toBe(0)
    expect(blank.calls).toEqual([['write_file', { assignment: 'CSF/assignment-6', path: 'a.md', content: '' }]])
    expect((await cli(['write', 'a', 'b', '--file', 'x'], () => written, { readFile: () => Buffer.from([0xff, 0xfe, 0x00]) })).code).toBe(2)
    expect((await cli(['write', 'a', 'b', '--file', '/nope'])).code).toBe(2)
  })

  it('files 一次列 2000 个（多了说一共多少个）；refresh：只下载了没合并的课程说出来', async () => {
    const f = await cli(['files', 'CSF/assignment-6'], () => ({ assignment: 'CSF/assignment-6', files: [{ path: 'a.md', size: 3 }], total: 2500, truncated: true, nextOffset: 1 }))
    expect(f.calls).toEqual([['list_files', { assignment: 'CSF/assignment-6', limit: 2000 }]])
    expect(f.out).toBe('a.md  3 B\n……文件太多，只列了前 1 个（一共 2500 个）\n')
    const held = { courses: [{ course: 'CSF', ok: true, newCommits: 0, conflict: false, heldBack: true }], newAssignments: [], note: '编辑器里有没保存的修改' }
    expect(await cli(['refresh'], () => held)).toMatchObject({ code: 0, out: 'CSF  只下载了老师的更新，还没合并\n没有新作业\n编辑器里有没保存的修改\n' })
  })

  it('submit：-m 写提交说明；推送上去了 0，没推送上去 1（说原因）', async () => {
    const ok = { assignment: 'CSF/assignment-6', files: ['a', 'b'], message: '第一题', committed: true, commit: 'abc', pushed: true, conflict: false }
    const r = await cli(['submit', 'CSF/assignment-6', '-m', '第一题'], () => ok)
    expect(r.calls).toEqual([['submit_assignment', { assignment: 'CSF/assignment-6', message: '第一题' }]])
    expect(r).toMatchObject({ code: 0, out: '已提交并推送 CSF/assignment-6（2 个文件）：第一题\n' })
    const bad = await cli(['submit', 'x', '--message=说明'], () => ({ ...ok, pushed: false, pushError: '网络连接失败' }))
    expect(bad.code).toBe(1)
    expect(bad.out).toContain('还没推送上去：网络连接失败')
    expect(bad.out).toContain('再运行一次 submit')
    // 再运行一次：重试推送上次的提交
    const retry = { assignment: 'CSF/assignment-6', retriedPush: true, files: [], message: '', committed: false, commit: null, pushed: true, conflict: false }
    expect(await cli(['submit', 'CSF/assignment-6'], () => retry)).toMatchObject({ code: 0, out: '已推送 CSF/assignment-6 上次没推送上去的提交\n' })
    const still = await cli(['submit', 'CSF/assignment-6'], () => ({ ...retry, pushed: false, pushError: '网络连接失败' }))
    expect(still).toMatchObject({ code: 1, out: 'CSF/assignment-6 上次没推送上去的提交还是没推送上去：网络连接失败。可以稍后再运行一次 submit\n' })
  })

  it('memos / manual 的子命令变成对应的操作和参数', async () => {
    const memo = { id: '12345678-aaaa', title: 't', content: '', done: false, remindAt: null, createdAt: '', updatedAt: '', images: 0 }
    const manual = { id: 'm-123456789', title: '周练', note: '', course: null, schedule: { kind: 'weekly' }, scheduleText: '每周一 21:00', folder: null, cycles: [] }
    const cases: [string[], string, Record<string, unknown>][] = [
      [['memos'], 'list_memos', {}],
      [['memos', 'add', '交报告', '--content', '第三章', '--remind', '2026-11-20 20:00'], 'add_memo', { title: '交报告', content: '第三章', remind_at: '2026-11-20 20:00' }],
      [['memos', 'edit', '1234', '--no-remind'], 'update_memo', { id: '1234', remind_at: '' }],
      [['memos', 'done', '1234', '--undo'], 'set_memo_done', { id: '1234', done: false }],
      [['memos', 'delete', '1234'], 'delete_memo', { id: '1234' }],
      [['manual', 'add', '周练', '--weekly', '周一、三', '--time', '21:00', '--course', 'CSF'], 'add_manual_assignment', { title: '周练', weekdays: [1, 3], time: '21:00', course: 'CSF' }],
      [['manual', 'edit', 'm-12', '--course', 'none', '--deadline', '2026-11-20 21:00'], 'update_manual_assignment', { id: 'm-12', course: '', deadline: '2026-11-20 21:00' }],
      // 添加时 --course none 就是不写
      [['manual', 'add', '读书', '--deadline', '2026-11-20 21:00', '--course', 'none'], 'add_manual_assignment', { title: '读书', deadline: '2026-11-20 21:00' }],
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

const fixed =
  (socket: string, launch: ClientTarget['launch'] = null): (() => ClientTarget) =>
  () => ({ socket, launch })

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
    const c = new AgentClient(fixed(sock))
    expect(await c.call('ping')).toEqual({ op: 'ping' })
    await expect(c.call('bad')).rejects.toMatchObject({ code: 'not_found', message: '找不到' })
  })

  it('没在运行、不能打开（开发运行、测试）：not_running', async () => {
    await expect(new AgentClient(fixed(sock)).call('ping')).rejects.toMatchObject({ code: 'not_running', message: expect.stringContaining('没有在运行') })
  })

  it('没在运行：同时几个调用只打开一次、一起等 socket 准备好再做（打开时说一声）；一直没好：超时说明，下一次再打开', async () => {
    const launch = vi.fn(() => {
      setTimeout(() => {
        server = createAgentServer({ path: sock, handle: async (op) => ({ op, ok: true }), redact: (t) => t })
        void server.listen()
      }, 400)
    })
    const onLaunch = vi.fn()
    const c = new AgentClient(fixed(sock, launch), { startTimeoutMs: 10_000, onLaunch })
    expect(await Promise.all([c.call('list_courses'), c.call('ping')])).toEqual([
      { op: 'list_courses', ok: true },
      { op: 'ping', ok: true }
    ])
    expect(await c.call('ping')).toEqual({ op: 'ping', ok: true })
    expect(launch).toHaveBeenCalledTimes(1)
    expect(onLaunch).toHaveBeenCalledTimes(1)
    const never = vi.fn()
    const n = new AgentClient(fixed(join(dir, 'never.sock'), never), { startTimeoutMs: 700 })
    await expect(n.call('ping')).rejects.toMatchObject({ code: 'not_running', message: expect.stringMatching(/没准备好.*完全退出（⌘Q）/) })
    await expect(n.call('ping')).rejects.toMatchObject({ code: 'not_running' })
    expect(never).toHaveBeenCalledTimes(2)
  })

  it('MCP 服务一直开着：在后台打开过的应用之后退出了，下一次调用再打开它（不是干等 60 秒）', async () => {
    const launch = vi.fn(() => {
      setTimeout(() => {
        server = createAgentServer({ path: sock, handle: async (op) => ({ op }), redact: (t) => t })
        void server.listen()
      }, 200)
    })
    const c = new AgentClient(fixed(sock, launch), { startTimeoutMs: 5_000 })
    expect(await c.call('list_courses')).toEqual({ op: 'list_courses' })
    // 学生 ⌘Q 退出了应用
    await server!.close()
    server = null
    expect(await c.call('ping')).toEqual({ op: 'ping' })
    expect(launch).toHaveBeenCalledTimes(2)
  })

  it('每次连之前重新问 socket 在哪（应用重启后 agent.json 里的可能换了）', async () => {
    server = createAgentServer({ path: sock, handle: async () => 'first', redact: (t) => t })
    await server.listen()
    let where = sock
    const c = new AgentClient(() => ({ socket: where, launch: null }))
    expect(await c.call('ping')).toBe('first')
    const other = createAgentServer({ path: join(dir, 'run2', 's.sock'), handle: async () => 'second', redact: (t) => t })
    await other.listen()
    try {
      where = join(dir, 'run2', 's.sock')
      expect(await c.call('ping')).toBe('second')
    } finally {
      await other.close()
    }
  })

  it('socket 所在的文件夹别人也能进、或者是符号链接（/tmp 下可能被别的账号先建好了）：不连，说清楚；不在后台打开应用', async () => {
    server = createAgentServer({ path: sock, handle: async () => 'ok', redact: (t) => t })
    await server.listen()
    const launch = vi.fn()
    chmodSync(join(dir, 'run'), 0o777)
    await expect(new AgentClient(fixed(sock, launch)).call('ping')).rejects.toMatchObject({ code: 'not_running', message: expect.stringContaining('不是只有你自己能进的文件夹') })
    chmodSync(join(dir, 'run'), 0o700)
    expect(await new AgentClient(fixed(sock, launch)).call('ping')).toBe('ok')
    symlinkSync(join(dir, 'run'), join(dir, 'link'))
    await expect(new AgentClient(fixed(join(dir, 'link', 's.sock'), launch)).call('ping')).rejects.toMatchObject({ message: expect.stringContaining('为了安全没有连它') })
    // 文件夹还没有（应用还没开过）：照常当没在运行
    await expect(new AgentClient(fixed(join(dir, 'nothing', 's.sock'))).call('ping')).rejects.toMatchObject({ message: expect.stringContaining('没有在运行') })
    expect(launch).not.toHaveBeenCalled()
  })

  it('崩溃后留下的 socket 文件（没人在听）也算没在运行', async () => {
    const s: Server = createServer()
    await new Promise<void>((r) => s.listen(join(dir, 'stale.sock'), r))
    // 不让 Node 删掉 socket 文件：直接关掉听的 fd（模拟崩溃）
    ;(s as unknown as { _handle: { close(): void } })._handle.close()
    await expect(new AgentClient(fixed(join(dir, 'stale.sock'))).call('ping')).rejects.toMatchObject({ code: 'not_running' })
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

  it('一批（JSON-RPC batch，2025-03-26 及以前的协议版本）：每条照常做，回一个数组（通知不回）；都是通知时不回；空的一批是 Invalid Request', async () => {
    const out: unknown[] = []
    const handle = createMcpServer({ call: async (op) => ({ op }), version: '1', write: (line) => out.push(JSON.parse(line)) })
    await handle(
      JSON.stringify([
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_courses', arguments: {} } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'ping' },
        { nope: true }
      ])
    )
    expect(out).toEqual([
      [
        { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"op":"list_courses"}' }], isError: false } },
        { jsonrpc: '2.0', id: 2, result: {} },
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }
      ]
    ])
    out.length = 0
    await handle(JSON.stringify([{ jsonrpc: '2.0', method: 'notifications/initialized' }]))
    expect(out).toEqual([])
    await handle('[]')
    expect(out).toEqual([{ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }])
  })

  it('每个参数只有一种 JSON 类型（有的客户端认不了 ["string", "null"]）', () => {
    const walk = (schema: Record<string, unknown>, where: string): void => {
      expect(Array.isArray(schema.type), where).toBe(false)
      for (const [k, v] of Object.entries((schema.properties as Record<string, Record<string, unknown>>) ?? {})) walk(v, `${where}.${k}`)
      if (schema.items) walk(schema.items as Record<string, unknown>, `${where}[]`)
    }
    for (const t of AGENT_TOOLS) walk(t.inputSchema as unknown as Record<string, unknown>, t.name)
  })
})
