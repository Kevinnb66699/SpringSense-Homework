// AI 工具接入的本机服务（main/core/agentServer.ts）：一行一个 JSON、按顺序回复、出错的种类、过长的请求、redact；
// socket 的位置和权限（文件夹 0700、socket 0600）、上次崩溃留下的 socket 文件、别的东西占着那个位置
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_MAX_LINE, AgentError } from '@shared/agent'
import { agentSocketPath, appBundleOf, installedByPackagedApp, installHelper, shimText } from '../src/main/core/agentInstall'
import { canConnect, createAgentServer, type AgentServer } from '../src/main/core/agentServer'
import { removeDir } from './helpers/fixtures'

let root: string
let sock: string
let server: AgentServer | null

beforeEach(() => {
  // socket 的路径不能太长（macOS 104 字节）：放在 /tmp 下
  root = mkdtempSync('/tmp/ssa-')
  sock = join(root, 'run', 's.sock')
  server = null
})
afterEach(async () => {
  await server?.close()
  removeDir(root)
})

/** 发几行（可以分几块发），收齐 n 行回复 */
function exchange(path: string, chunks: string[], n: number): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const s = connect(path)
    let buf = ''
    const out: unknown[] = []
    s.setEncoding('utf8')
    s.on('data', (d: string) => {
      buf += d
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        out.push(JSON.parse(buf.slice(0, nl)))
        buf = buf.slice(nl + 1)
      }
      if (out.length >= n) {
        s.end()
        resolve(out)
      }
    })
    s.on('error', reject)
    s.on('connect', async () => {
      for (const c of chunks) {
        s.write(c)
        await new Promise((r) => setTimeout(r, 5))
      }
    })
  })
}

async function start(handle: (op: string, args: unknown) => Promise<unknown> = async (op, args) => ({ op, args }), redact = (t: string) => t): Promise<AgentServer> {
  server = createAgentServer({ path: sock, handle, redact, log: () => {} })
  await server.listen()
  return server
}

describe('协议', () => {
  it('一行一个请求，拆成几块、几个挤在一块都行，按顺序回复；回复带 v 和 id', async () => {
    await start()
    const a = JSON.stringify({ v: 1, id: 1, op: 'list_courses', args: {} })
    const b = JSON.stringify({ v: 1, id: 'two', op: 'ping' })
    const r = await exchange(sock, [a.slice(0, 10), a.slice(10) + '\n' + b + '\n'], 2)
    expect(r).toEqual([
      { v: 1, id: 1, ok: true, result: { op: 'list_courses', args: {} } },
      { v: 1, id: 'two', ok: true, result: { op: 'ping' } }
    ])
  })

  it('不是 JSON、缺 id / op、版本不一样：各有各的错误', async () => {
    await start()
    const r = (await exchange(sock, ['nope\n', '{"v":1,"op":"x"}\n', '{"v":2,"id":3,"op":"x"}\n'], 3)) as { ok: boolean; error: { code: string; message: string } }[]
    expect(r.map((x) => x.error.code)).toEqual(['bad_request', 'bad_request', 'version'])
    expect(r[2].error.message).toMatch(/版本对不上/)
  })

  it('AgentError 原样回；别的错误算 internal（带中文说明）', async () => {
    await start(async (op) => {
      if (op === 'a') throw new AgentError('not_found', '找不到作业「x」')
      throw new Error('boom')
    })
    const r = (await exchange(sock, ['{"v":1,"id":1,"op":"a"}\n{"v":1,"id":2,"op":"b"}\n'], 2)) as { error: { code: string; message: string } }[]
    expect(r[0].error).toEqual({ code: 'not_found', message: '找不到作业「x」' })
    expect(r[1].error.code).toBe('internal')
    expect(r[1].error.message).toContain('boom')
  })

  it('回复发出去之前过一遍 redact（Token 换成 ***）', async () => {
    await start(async () => ({ text: 'token ghp_secret123 here' }), (t) => t.split('ghp_secret123').join('***'))
    const [r] = await exchange(sock, ['{"v":1,"id":1,"op":"x"}\n'], 1)
    expect(JSON.stringify(r)).not.toContain('ghp_secret123')
    expect(r).toMatchObject({ result: { text: 'token *** here' } })
  })

  it('一行太长（超过上限还没有换行）：回 bad_request 并断开', async () => {
    await start()
    const big = 'x'.repeat(AGENT_MAX_LINE + 10)
    const [r] = await exchange(sock, [big], 1)
    expect(r).toMatchObject({ ok: false, error: { code: 'bad_request' } })
  })
})

describe('socket 的位置和权限', () => {
  it('文件夹只有自己能进（0700），socket 是 0600；关掉后 socket 文件没了', async () => {
    await start()
    expect(statSync(join(root, 'run')).mode & 0o777).toBe(0o700)
    expect(lstatSync(sock).mode & 0o777).toBe(0o600)
    expect(await canConnect(sock)).toBe(true)
    await server!.close()
    server = null
    expect(existsSync(sock)).toBe(false)
  })

  it('上次崩溃留下的 socket 文件（没人在听）：删掉重新听', async () => {
    mkdirSync(join(root, 'run'), { mode: 0o700 })
    // 另一个进程听着这个 socket，然后被直接杀掉：socket 文件留在那里
    await new Promise<void>((resolve) => {
      const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(sock)}, () => process.kill(process.pid, 'SIGKILL'))`])
      child.on('exit', () => resolve())
    })
    expect(lstatSync(sock).isSocket()).toBe(true)
    expect(await canConnect(sock)).toBe(false)
    await start()
    expect(await canConnect(sock)).toBe(true)
  })

  it('那里有人在听（另一个应用）、或者是普通文件：不抢、不删', async () => {
    await start()
    const other = createAgentServer({ path: sock, handle: async () => null, redact: (t) => t, log: () => {} })
    await expect(other.listen()).rejects.toThrow(/别的程序在用/)
    await server!.close()
    server = null
    writeFileSync(sock, 'not a socket')
    await expect(createAgentServer({ path: sock, handle: async () => null, redact: (t) => t }).listen()).rejects.toThrow(/别的文件/)
    expect(statSync(sock).isFile()).toBe(true)
  })

  it('路径：SPRINGSENSE_AGENT_SOCKET 优先；太长的换到临时文件夹（macOS 上是每个账号自己的 $TMPDIR，不是共用的 /tmp）下的 ss-<uid>/；Windows 是每次随机起名的命名管道（别的账号猜不到、抢不了）', () => {
    expect(agentSocketPath('/u', { SPRINGSENSE_AGENT_SOCKET: '/x/s.sock' }, 'darwin')).toBe('/x/s.sock')
    expect(agentSocketPath('/Users/me/Library/Application Support/SpringSense Homework', {}, 'darwin')).toBe('/Users/me/Library/Application Support/SpringSense Homework/agent/s.sock')
    const long = `/Users/${'x'.repeat(80)}/Library/Application Support/SpringSense Homework`
    const p = agentSocketPath(long, {}, 'darwin')
    // 共用的 /tmp 下名字猜得到的文件夹，别的账号可以抢先建好（应用就开不了服务）
    expect(dirname(dirname(p))).toBe(tmpdir())
    expect(p).toMatch(new RegExp(`/ss-${process.getuid!()}/[0-9a-f]{16}\\.sock$`))
    if (process.platform === 'darwin') expect(p.startsWith('/tmp/')).toBe(false)
    expect(Buffer.byteLength(p)).toBeLessThan(104)
    expect(agentSocketPath(long, {}, 'darwin')).toBe(p)
    const ud = 'C:\\Users\\me\\AppData\\Roaming\\SpringSense Homework'
    const pipe = agentSocketPath(ud, {}, 'win32')
    expect(pipe).toMatch(/^\\\\\.\\pipe\\springsense-[0-9a-f]{32}$/)
    expect(agentSocketPath(ud, {}, 'win32')).not.toBe(pipe)
  })
})

describe('命令行工具的文件', () => {
  it('小脚本用应用的可执行文件当 Node 跑 agent.cjs：路径里的空格、引号都转义好', () => {
    const t = shimText("/Applications/Spring Sense's.app/Contents/MacOS/SpringSense Homework", '/Users/me/Library/Application Support/SpringSense Homework/agent/agent.cjs', 'darwin')
    expect(t.split('\n')[0]).toBe('#!/bin/sh')
    expect(t).toContain(`EXE='/Applications/Spring Sense'\\''s.app/Contents/MacOS/SpringSense Homework'\n`)
    expect(t).toContain(`ELECTRON_RUN_AS_NODE=1 exec "$EXE" '/Users/me/Library/Application Support/SpringSense Homework/agent/agent.cjs' "$@"`)
    expect(shimText('C:\\App\\SpringSense Homework.exe', 'C:\\d\\agent.cjs', 'win32')).toContain('set ELECTRON_RUN_AS_NODE=1\r\n"C:\\App\\SpringSense Homework.exe" "C:\\d\\agent.cjs" %*')
  })

  it('installHelper：复制 agent.cjs、写小脚本（可执行）和 agent.json；这一版里没有 agent.cjs 时只写 agent.json', async () => {
    const src = join(root, 'agent.cjs')
    writeFileSync(src, 'console.log(1)')
    const userData = join(root, 'ud')
    const r = installHelper({ userData, source: src, execPath: '/App.app/Contents/MacOS/App', socket: '/tmp/x.sock', version: '9.9.9', appBundle: '/App.app', exec: null, platform: 'darwin' })
    expect(r.shim).toBe(join(userData, 'agent', 'springsense'))
    expect(statSync(r.shim).mode & 0o777).toBe(0o755)
    expect(statSync(join(userData, 'agent')).mode & 0o777).toBe(0o700)
    const endpoint = JSON.parse(readFileSync(join(userData, 'agent', 'agent.json'), 'utf8'))
    expect(endpoint).toEqual({ v: 1, socket: '/tmp/x.sock', app: '/App.app', exec: null, version: '9.9.9' })
    const other = join(root, 'ud2')
    installHelper({ userData: other, source: join(root, 'missing.cjs'), execPath: '/e', socket: '/s', version: '1', appBundle: null, exec: null, platform: 'darwin' })
    expect(existsSync(join(other, 'agent', 'agent.json'))).toBe(true)
    expect(existsSync(join(other, 'agent', 'springsense'))).toBe(false)
  })

  it('小脚本真的跑得起来：参数原样传过去、设好 ELECTRON_RUN_AS_NODE；可执行文件不在了（应用挪了位置）：说清楚，退出码 1', () => {
    const dir = join(root, 'with space')
    mkdirSync(dir)
    const script = join(dir, "it's.cjs")
    writeFileSync(script, 'process.stdout.write(JSON.stringify({ args: process.argv.slice(2), node: process.env.ELECTRON_RUN_AS_NODE }))')
    const shim = join(dir, 'springsense')
    writeFileSync(shim, shimText(process.execPath, script, 'darwin'))
    chmodSync(shim, 0o755)
    const ok = spawnSync(shim, ['show', 'CSF/a b', "it's"], { encoding: 'utf8' })
    expect(ok.status).toBe(0)
    expect(JSON.parse(ok.stdout)).toEqual({ args: ['show', 'CSF/a b', "it's"], node: '1' })
    writeFileSync(shim, shimText(join(root, 'Moved.app/Contents/MacOS/SpringSense Homework'), script, 'darwin'))
    const gone = spawnSync(shim, ['courses'], { encoding: 'utf8' })
    expect(gone.status).toBe(1)
    expect(gone.stderr).toContain('找不到 SpringSense Homework')
    expect(gone.stderr).toContain('请打开一次应用')
  })

  it('agent.json 是装好的应用写的（有 app / exec）：开发运行时不换掉它', () => {
    const ud = join(root, 'ud3')
    expect(installedByPackagedApp(ud)).toBe(false)
    const base = { userData: ud, source: join(root, 'missing.cjs'), execPath: '/e', socket: '/s', version: '1', exec: null, platform: 'darwin' as const }
    installHelper({ ...base, appBundle: null })
    expect(installedByPackagedApp(ud)).toBe(false)
    installHelper({ ...base, appBundle: '/Applications/S.app' })
    expect(installedByPackagedApp(ud)).toBe(true)
    writeFileSync(join(ud, 'agent', 'agent.json'), 'not json')
    expect(installedByPackagedApp(ud)).toBe(false)
  })

  it('appBundleOf：打包好的 macOS 应用的 .app', () => {
    expect(appBundleOf('/Applications/SpringSense Homework.app/Contents/MacOS/SpringSense Homework')).toBe('/Applications/SpringSense Homework.app')
    expect(appBundleOf('/usr/bin/node')).toBeNull()
  })
})
