// 命令行工具（MCP 也是它：springsense mcp）放在哪、怎么启动，socket 在哪。
// 应用每次启动都把这一版的 out/main/agent.cjs 复制到 userData/agent/agent.cjs，并重写一个小脚本 userData/agent/springsense：
//   ELECTRON_RUN_AS_NODE=1 exec "<这个应用的可执行文件>" "<userData>/agent/agent.cjs" "$@"
// 这样 AI 工具的配置里写的命令一直不变（热更新、把应用挪了位置之后打开一次应用就好），学生的电脑上也不用装 Node。
// agent.json 记下 socket 在哪、应用没在运行时怎么在后台打开它（见 shared/agent.ts 的 AgentEndpoint）
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AGENT_PROTOCOL, type AgentEndpoint } from '@shared/agent'
import { ensurePrivateDir } from './agentServer'

export const AGENT_SCRIPT = 'agent.cjs'
export const AGENT_ENDPOINT = 'agent.json'

export const agentDir = (userData: string): string => join(userData, 'agent')

/** 小脚本的名字：Windows 上是 .cmd */
export const shimName = (platform: NodeJS.Platform): string => (platform === 'win32' ? 'springsense.cmd' : 'springsense')

export const shimPath = (userData: string, platform: NodeJS.Platform = process.platform): string => join(agentDir(userData), shimName(platform))

/** macOS 的 sun_path 最多 104 字节（含结尾的 0）：再长就放到临时文件夹下自己的文件夹里 */
const SUN_PATH_MAX = 103

const hashOf = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 16)

/**
 * socket 放在哪：SPRINGSENSE_AGENT_SOCKET（测试用，E2E 的临时文件夹路径很长）；Windows 上是每次启动随机起名的命名管道
 * （命名管道不分账号：名字猜得到的话，这台电脑上别的账号可以抢先开一个同名的，冒充应用。名字记在只有自己能读的 agent.json 里）；
 * 别的系统上是 userData/agent/s.sock，路径太长时换成 <临时文件夹>/ss-<uid>/<数据目录的 hash>.sock（文件夹 0700，见 ensurePrivateDir）。
 * 临时文件夹用 os.tmpdir()：macOS 上是每个账号自己的 $TMPDIR（/var/folders/…/T，只有自己能进），不是大家共用的 /tmp——
 * 那里名字猜得到的文件夹，这台电脑上别的账号可以抢先建好，应用就一直开不了这个服务。命令行工具不自己算这个路径，读 agent.json
 */
export function agentSocketPath(userData: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.SPRINGSENSE_AGENT_SOCKET) return env.SPRINGSENSE_AGENT_SOCKET
  if (platform === 'win32') return `\\\\.\\pipe\\springsense-${randomBytes(16).toString('hex')}`
  const p = join(agentDir(userData), 's.sock')
  if (Buffer.byteLength(p) <= SUN_PATH_MAX) return p
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0
  return join(tmpdir(), `ss-${uid}`, `${hashOf(userData)}.sock`)
}

/** sh 里的单引号字符串（里面的 ' 写成 '\''） */
const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * 小脚本的内容：用应用自己的可执行文件当 Node 运行 agent.cjs。应用挪了位置（或者上次是从安装包的磁盘映像里打开的、已经推出了）
 * 还没再打开过时，那个可执行文件不在了：说清楚要做什么，不是 sh 的一句 not found
 */
export function shimText(execPath: string, script: string, platform: NodeJS.Platform): string {
  if (platform === 'win32')
    return ['@echo off', 'rem SpringSense Homework 的命令行工具（应用每次启动时重写这个文件）', 'set ELECTRON_RUN_AS_NODE=1', `"${execPath}" "${script}" %*`, ''].join('\r\n')
  return [
    '#!/bin/sh',
    '# SpringSense Homework 的命令行工具（应用每次启动时重写这个文件）',
    `EXE=${shQuote(execPath)}`,
    'if [ ! -x "$EXE" ]; then',
    '  echo "springsense：找不到 SpringSense Homework（$EXE），可能挪了位置或者删掉了。请打开一次应用（会重新放好命令行工具），再试一次" >&2',
    '  exit 1',
    'fi',
    `ELECTRON_RUN_AS_NODE=1 exec "$EXE" ${shQuote(script)} "$@"`,
    ''
  ].join('\n')
}

/** 内容不一样才写（写临时文件再改名，正在运行的命令行工具不会读到一半的文件） */
function writeIfChanged(file: string, data: Buffer | string, mode: number): void {
  const next = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  let same = false
  try {
    same = readFileSync(file).equals(next)
  } catch {
    // 还没有
  }
  if (!same) {
    const tmp = `${file}.tmp-${process.pid}`
    writeFileSync(tmp, next, { mode })
    renameSync(tmp, file)
  }
  chmodSync(file, mode)
}

export interface InstallHelperOptions {
  userData: string
  /** 这一版的 out/main/agent.cjs */
  source: string
  /** 应用的可执行文件（process.execPath） */
  execPath: string
  socket: string
  version: string
  /** macOS 上打包好的应用的 .app；没有为 null */
  appBundle: string | null
  /** 别的系统上打包好的应用的可执行文件；没有为 null */
  exec: string | null
  platform?: NodeJS.Platform
}

/** 放好命令行工具、小脚本和 agent.json。这一版里没有 agent.cjs（单元测试直接跑源码）时只写 agent.json；返回小脚本的路径 */
export function installHelper(o: InstallHelperOptions): { shim: string; script: string } {
  const platform = o.platform ?? process.platform
  const dir = agentDir(o.userData)
  // Windows 上没有 0700 这回事（用户目录下的 AppData 本来就只有自己能进）
  if (platform === 'win32') mkdirSync(dir, { recursive: true })
  else ensurePrivateDir(dir)
  const script = join(dir, AGENT_SCRIPT)
  const shim = join(dir, shimName(platform))
  if (existsSync(o.source)) {
    writeIfChanged(script, readFileSync(o.source), 0o644)
    writeIfChanged(shim, shimText(o.execPath, script, platform), 0o755)
  }
  const endpoint: AgentEndpoint = { v: AGENT_PROTOCOL, socket: o.socket, app: o.appBundle, exec: o.exec, version: o.version }
  writeIfChanged(join(dir, AGENT_ENDPOINT), JSON.stringify(endpoint, null, 2) + '\n', 0o600)
  return { shim, script }
}

/**
 * agent.json 是装好的应用写的（里面有怎么在后台打开它：app / exec）。开发运行（npm run dev，和装好的应用共用数据目录）时
 * 看到这样的就不换成开发用的：不然 AI 工具的配置都指到开发用的 Electron，删掉那份代码后就用不了了
 */
export function installedByPackagedApp(userData: string): boolean {
  try {
    const e = JSON.parse(readFileSync(join(agentDir(userData), AGENT_ENDPOINT), 'utf8')) as Partial<AgentEndpoint> | null
    return !!(e && (e.app || e.exec))
  } catch {
    return false
  }
}

/** 打包好的 macOS 应用的 .app（可执行文件在 <x>.app/Contents/MacOS/ 下） */
export function appBundleOf(execPath: string): string | null {
  const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)
  return m ? m[1] : null
}
