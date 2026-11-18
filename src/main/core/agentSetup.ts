// 设置页「AI 工具接入」：把命令行工具放进 PATH、一键添加到 Claude Code / Cursor / Codex，以及各自现在的状态。
// 只在学生点了按钮时才改别的工具的配置文件：改之前备份（<文件>.springsense-backup）、写临时文件再改名，读不懂的（JSON / TOML 写坏了）一律不动、说明原因；
// 配置里只有命令的路径，没有 Token、Key。Claude Code 用它自己的命令行（claude mcp add），不直接改 ~/.claude.json（只读出来看状态）
import { execFile } from 'node:child_process'
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { parse as parseToml, TomlError } from 'smol-toml'
import type { AgentSetupState, AgentToolId, AgentToolState } from '@shared/agent'
import { UserError } from './errors'

export const MCP_NAME = 'springsense'
const CLI_NAME = 'springsense'
const BACKUP = '.springsense-backup'
/** 要管理员密码才能写的 PATH 文件夹（macOS 默认的 PATH 里有它，像 VS Code 的「在 PATH 中安装 code 命令」） */
export const ADMIN_DIR = '/usr/local/bin'
/** Codex 默认 60 秒就算工具超时：刷新（下载老师的更新、AI 识别作业）可能要更久 */
const CODEX_TOOL_TIMEOUT = 600

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
}

export interface SetupEnv {
  home: string
  /** userData/agent/springsense（见 agentInstall.ts） */
  shim: string
  platform: NodeJS.Platform
  /** 环境变量（测试用 SPRINGSENSE_AGENT_CLAUDE 指定一个假的 claude） */
  env: NodeJS.ProcessEnv
  /** 学生的登录 shell 里的 PATH（从 Dock 打开的应用拿到的 PATH 很短，没有 Homebrew、~/.local/bin 这些） */
  loginPath(): Promise<string>
  /** 运行一个程序（不经过 shell） */
  run(cmd: string, args: string[], opts?: { env?: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<RunResult>
}

/** 运行一个程序（不经过 shell），等它结束；没能运行（找不到）、超时被结束的 code 是 null */
export function runProgram(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<RunResult> {
  return new Promise((done) => {
    execFile(cmd, args, { env: opts.env, timeout: opts.timeoutMs ?? 30_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      const code = !err ? 0 : typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : null
      done({ code, stdout: stdout ?? '', stderr: stderr || (err && code === null ? err.message : '') })
    })
  })
}

/**
 * 学生的登录 shell 里的 PATH（像 VS Code 一样跑一次 $SHELL -ilc，5 秒没回来就用应用自己的 PATH），这次运行期间记着。
 * SPRINGSENSE_AGENT_LOGIN_PATH（测试）：直接用它，不跑 shell
 */
export function loginPathOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string, run: SetupEnv['run'] = runProgram): () => Promise<string> {
  let cached: Promise<string> | null = null
  return () =>
    (cached ??= (async () => {
      if (env.SPRINGSENSE_AGENT_LOGIN_PATH !== undefined) return env.SPRINGSENSE_AGENT_LOGIN_PATH
      if (platform === 'win32') return env.PATH ?? env.Path ?? ''
      const shell = env.SHELL && isAbsolute(env.SHELL) ? env.SHELL : '/bin/zsh'
      const r = await run(shell, ['-ilc', 'printf "\\n__SS_PATH__%s__SS_END__\\n" "$PATH"'], { env: { ...env, HOME: home }, timeoutMs: 5000 })
      return /__SS_PATH__(.*?)__SS_END__/.exec(r.stdout)?.[1] || env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin'
    })())
}

// ---------------- 通用的配置 ----------------

export const mcpJson = (shim: string): string => JSON.stringify({ mcpServers: { [MCP_NAME]: { command: shim, args: ['mcp'] } } }, null, 2)

/** sh 里的单引号字符串 */
const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** 在终端里添加到 Claude Code 的命令（找不到 claude 时界面上给它） */
export const claudeCommand = (shim: string): string => `claude mcp add --scope user ${MCP_NAME} -- ${shQuote(shim)} mcp`
/** 在终端里从 Claude Code 移除的命令 */
export const claudeRemoveCommand = `claude mcp remove --scope user ${MCP_NAME}`

const sameArgs = (v: unknown): boolean => Array.isArray(v) && v.length === 1 && v[0] === 'mcp'

/** 配置里的这一项：指向现在的命令 = 已添加；有但不是 = 要更新；没有 */
function entryStatus(entry: unknown, shim: string, file: string): AgentToolState {
  if (!entry || typeof entry !== 'object') return { status: 'missing', detail: file }
  const e = entry as { command?: unknown; args?: unknown }
  return { status: e.command === shim && sameArgs(e.args) ? 'added' : 'outdated', detail: file }
}

/** 配置文件是符号链接（放在 dotfiles 仓库里、用 stow / chezmoi 链过来的）时它指着的那个文件；不是链接就是它自己 */
function targetOf(file: string): string {
  try {
    if (!lstatSync(file).isSymbolicLink()) return file
  } catch {
    return file
  }
  try {
    return realpathSync(file)
  } catch {
    // 指着的文件还没有
    return resolve(dirname(file), readlinkSync(file))
  }
}

/**
 * 写临时文件再改名：权限照原来的（没有原来的就只有自己能读写，里面可能有别的工具的 Key）。
 * 是符号链接时写到它指着的文件里、链接留着（不然链接变成一个普通文件，dotfiles 里的那份不再跟着变）
 */
function writeAtomic(file: string, text: string): void {
  const target = targetOf(file)
  const mode = existsSync(target) ? statSync(target).mode & 0o777 : 0o600
  mkdirSync(dirname(target), { recursive: true })
  const tmp = `${target}.tmp-${process.pid}`
  writeFileSync(tmp, text, { mode })
  renameSync(tmp, target)
}

/** 改之前留一份（只留最近的一份） */
function backup(file: string): void {
  if (existsSync(file)) copyFileSync(file, file + BACKUP)
}

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8').replace(/^﻿/, '')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new UserError(`读不了 ${file}：${(err as Error).message}`)
  }
}

/** ~ 开头显示 */
const tilde = (home: string, p: string): string => (p.startsWith(home + '/') ? `~${p.slice(home.length)}` : p)

// ---------------- 命令行工具放进 PATH ----------------

/** 按顺序挑第一个在 PATH 里、自己能写的：~/.local/bin、~/bin、Homebrew 的 /opt/homebrew/bin、/usr/local/bin */
export const cliDirs = (home: string): string[] => [join(home, '.local', 'bin'), join(home, 'bin'), '/opt/homebrew/bin', ADMIN_DIR]

/** p 是指向 shim 的符号链接 */
function isOurLink(p: string, shim: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink() && resolve(dirname(p), readlinkSync(p)) === shim
  } catch {
    return false
  }
}

function writableDir(d: string): boolean {
  try {
    if (!statSync(d).isDirectory()) return false
    accessSync(d, constants.W_OK)
    return true
  } catch {
    return false
  }
}

const pathDirs = async (se: SetupEnv): Promise<Set<string>> =>
  new Set(
    (await se.loginPath())
      .split(delimiter)
      .filter((d) => d && isAbsolute(d))
      .map((d) => d.replace(/\/+$/, '') || '/')
  )

export async function cliState(se: SetupEnv): Promise<AgentSetupState['cli']> {
  if (se.platform === 'win32') return { supported: false, installed: null, target: null, adminDir: null }
  const onPath = await pathDirs(se)
  const dirs = cliDirs(se.home)
  const installed = dirs.map((d) => join(d, CLI_NAME)).find((p) => isOurLink(p, se.shim)) ?? null
  const target = dirs.find((d) => onPath.has(d) && writableDir(d)) ?? null
  return { supported: true, installed, target, adminDir: !target && se.platform === 'darwin' && onPath.has(ADMIN_DIR) ? ADMIN_DIR : null }
}

/** 那里已经有一个不是我们的 springsense：不覆盖 */
function refuseForeign(p: string, shim: string): void {
  let st
  try {
    st = lstatSync(p)
  } catch {
    return
  }
  if (!st || isOurLink(p, shim)) return
  throw new UserError(`${p} 已经有一个别的 springsense，没有覆盖它。可以直接用完整的命令，或者先自己挪走它`)
}

export async function installCli(se: SetupEnv): Promise<void> {
  if (!existsSync(se.shim)) throw new UserError('命令行工具还没准备好，请重新打开一次应用')
  const st = await cliState(se)
  if (!st.supported) throw new UserError('这个系统上请直接用完整的命令')
  if (st.installed) return
  if (!st.target)
    throw new UserError(
      st.adminDir ? `PATH 里没有能直接放命令的文件夹，可以点「用管理员权限安装」放到 ${st.adminDir}` : 'PATH 里没有能直接放命令的文件夹：请直接用完整的命令，或者把 ~/.local/bin 加进 PATH 后再试'
    )
  const p = join(st.target, CLI_NAME)
  refuseForeign(p, se.shim)
  symlinkSync(se.shim, p)
}

/** AppleScript 里的字符串 */
const appleString = (s: string): string => `"${s.replace(/[\\"]/g, '\\$&')}"`

/** 用管理员权限跑一句 sh（macOS 弹出系统的密码框，密码由系统处理，应用拿不到） */
export function adminScript(sh: string, prompt: string): string {
  return `do shell script ${appleString(sh)} with administrator privileges with prompt ${appleString(prompt)}`
}

async function runAdmin(se: SetupEnv, sh: string, prompt: string): Promise<void> {
  const r = await se.run('osascript', ['-e', adminScript(sh, prompt)], { timeoutMs: 120_000 })
  if (r.code === 0) return
  if (/-128|User cancel+ed|用户已取消/i.test(r.stderr)) throw new UserError('已取消')
  throw new UserError(`没能完成：${r.stderr.trim() || '管理员授权失败'}`)
}

export async function installCliAdmin(se: SetupEnv): Promise<void> {
  if (!existsSync(se.shim)) throw new UserError('命令行工具还没准备好，请重新打开一次应用')
  const st = await cliState(se)
  if (st.installed) return
  if (se.platform !== 'darwin' || !st.adminDir) throw new UserError('这里用不了管理员权限安装')
  const p = join(st.adminDir, CLI_NAME)
  refuseForeign(p, se.shim)
  await runAdmin(se, `mkdir -p ${shQuote(st.adminDir)} && ln -sfh ${shQuote(se.shim)} ${shQuote(p)}`, `SpringSense Homework 要在 ${st.adminDir} 里放一个 springsense 命令，让终端和 AI 工具能直接用它。`)
}

/** 拿掉放进 PATH 的（只拿指向我们的）；管理员权限放的要再输一次密码 */
export async function uninstallCli(se: SetupEnv): Promise<void> {
  for (const p of cliDirs(se.home).map((d) => join(d, CLI_NAME))) {
    if (!isOurLink(p, se.shim)) continue
    try {
      unlinkSync(p)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if ((code === 'EACCES' || code === 'EPERM') && se.platform === 'darwin')
        await runAdmin(se, `rm -f ${shQuote(p)}`, `SpringSense Homework 要从 ${dirname(p)} 里拿掉 springsense 命令。`)
      else throw err
    }
  }
}

// ---------------- Cursor：~/.cursor/mcp.json ----------------

export const cursorFile = (home: string): string => join(home, '.cursor', 'mcp.json')

type JsonObject = Record<string, unknown>
const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v)

/** 读出 mcp.json；没有是 {}；写坏了（不是 JSON、mcpServers 不是对象）报错、不动它 */
function readCursor(file: string, home: string): { data: JsonObject; text: string | null } {
  const text = readText(file)
  if (text === null || !text.trim()) return { data: {}, text }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new UserError(`${tilde(home, file)} 不是有效的 JSON，没有改它。请先修好它（或者把它删掉），再点「添加」`)
  }
  if (!isObject(data) || (data.mcpServers !== undefined && !isObject(data.mcpServers)))
    throw new UserError(`${tilde(home, file)} 的格式和 Cursor 的不一样（mcpServers 应该是一个对象），没有改它`)
  return { data, text }
}

/** 原来的缩进（没有就 2 个空格） */
const indentOf = (text: string | null): string | number => (text ? (/^([ \t]+)"/m.exec(text)?.[1] ?? 2) : 2)

export function cursorStatus(home: string, shim: string): AgentToolState {
  const file = cursorFile(home)
  try {
    return entryStatus((readCursor(file, home).data.mcpServers as JsonObject | undefined)?.[MCP_NAME], shim, tilde(home, file))
  } catch (err) {
    return { status: 'error', detail: (err as Error).message }
  }
}

/** 加上（或换成现在的）springsense，别的服务器原样留着 */
export function addCursor(home: string, shim: string): void {
  const file = cursorFile(home)
  const { data, text } = readCursor(file, home)
  const servers = { ...((data.mcpServers as JsonObject | undefined) ?? {}), [MCP_NAME]: { type: 'stdio', command: shim, args: ['mcp'] } }
  backup(file)
  writeAtomic(file, JSON.stringify({ ...data, mcpServers: servers }, null, indentOf(text)) + '\n')
}

export function removeCursor(home: string): void {
  const file = cursorFile(home)
  const { data, text } = readCursor(file, home)
  const servers = data.mcpServers as JsonObject | undefined
  if (!servers || !(MCP_NAME in servers)) return
  const rest = { ...servers }
  delete rest[MCP_NAME]
  backup(file)
  writeAtomic(file, JSON.stringify({ ...data, mcpServers: rest }, null, indentOf(text)) + '\n')
}

// ---------------- Codex：~/.codex/config.toml ----------------

export const codexFile = (home: string): string => join(home, '.codex', 'config.toml')

/** 应用写进去的那一段前面的一行注释（拿掉时一起拿掉） */
const CODEX_MARK = '# SpringSense Homework（「设置 → AI 工具接入」添加的）'
/** [mcp_servers.springsense] 和它下面的子表（[mcp_servers.springsense.env] 等） */
const OUR_TABLE = /^\s*\[\s*mcp_servers\s*\.\s*(?:springsense|"springsense"|'springsense')\s*(?:\.[^\]]*)?\]\s*(?:#.*)?$/
const ANY_TABLE = /^\s*\[/

/** 读到这一行的末尾时还在不在多行字符串（"""、'''）里：表头的 [ 在多行字符串里不算 */
function multiAfter(state: '"""' | "'''" | null, line: string): '"""' | "'''" | null {
  let s = state
  for (let i = 0; i < line.length; ) {
    if (s) {
      const j = line.indexOf(s, i)
      if (j < 0) return s
      i = j + 3
      s = null
      continue
    }
    const ch = line[i]
    if (ch === '#') return null
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
      s = line.slice(i, i + 3) as '"""' | "'''"
      i += 3
    } else if (ch === '"') {
      for (i++; i < line.length && line[i] !== '"'; i++) if (line[i] === '\\') i++
      i++
    } else if (ch === "'") {
      const j = line.indexOf("'", i + 1)
      i = j < 0 ? line.length : j + 1
    } else i++
  }
  return s
}

/**
 * 拿掉 [mcp_servers.springsense]（和它的子表、前面那行注释）；found = 找到了这样写的表头。
 * 表里的键写完之后的空行、注释算后面的（学生自己在后面加的「# Context7」这种）：从那里起不再拿掉。
 * 要是后面又有这张表的键（不是应用写的样子），改完再解析时会看出来、不改（见 editCodex）
 */
function stripCodex(text: string): { text: string; found: boolean } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const out: string[] = []
  let skipping = false
  /** 这张表里已经有过键了 */
  let keys = false
  let found = false
  let multi: '"""' | "'''" | null = null
  for (const line of text.split(/\r?\n/)) {
    const inMulti = multi
    multi = multiAfter(multi, line)
    if (!inMulti && ANY_TABLE.test(line)) {
      skipping = OUR_TABLE.test(line)
      keys = false
      if (skipping) {
        found = true
        if (out.length && out[out.length - 1].trim() === CODEX_MARK) out.pop()
      }
    } else if (skipping && !inMulti && keys && /^\s*(#|$)/.test(line)) {
      skipping = false
      // 拿掉的那一段前后都有空行：只留一个
      if (!line.trim() && out.length && !out[out.length - 1].trim()) continue
    } else if (skipping && !inMulti && /^\s*[^#\s]/.test(line)) keys = true
    if (!skipping) out.push(line)
  }
  return { text: out.join(eol), found }
}

type Toml = Record<string, unknown>

function parseCodex(file: string, text: string, home: string): Toml {
  try {
    return parseToml(text) as Toml
  } catch (err) {
    const where = err instanceof TomlError ? `（第 ${err.line} 行）` : ''
    throw new UserError(`${tilde(home, file)} 里有格式错误${where}，没有改它。请先修好它，再点「添加」`)
  }
}

/** 拿掉 springsense 之后剩下的（比较改之前和改之后别的设置是不是一样）：键按顺序排好 */
function withoutOurs(t: Toml): string {
  const c = structuredClone(t) as Toml
  const servers = c.mcp_servers
  if (isObject(servers)) {
    delete servers[MCP_NAME]
    if (!Object.keys(servers).length) delete c.mcp_servers
  }
  const stable = (v: unknown): unknown =>
    v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.map(stable) : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v
  return JSON.stringify(stable(c))
}

const ourCodexEntry = (shim: string): Toml => ({ command: shim, args: ['mcp'], tool_timeout_sec: CODEX_TOOL_TIMEOUT })

export function codexStatus(home: string, shim: string): AgentToolState {
  const file = codexFile(home)
  try {
    const text = readText(file)
    const servers = text === null ? undefined : parseCodex(file, text, home).mcp_servers
    return entryStatus(isObject(servers) ? servers[MCP_NAME] : undefined, shim, tilde(home, file))
  } catch (err) {
    return { status: 'error', detail: (err as Error).message }
  }
}

/**
 * 改 config.toml：原来的文字（注释、顺序、格式）一个字不动，只拿掉 / 加上应用写的那一段。改完再解析一遍，
 * 别的设置和原来不完全一样、或者 springsense 不是想要的样子（比如它是用 mcp_servers = {…} 写在一行里的），就不写、说明原因
 */
function editCodex(home: string, shim: string, add: boolean): void {
  const file = codexFile(home)
  const old = readText(file)
  const before = old === null ? {} : parseCodex(file, old, home)
  const servers = before.mcp_servers
  const had = isObject(servers) && MCP_NAME in servers
  if (!add && !had) return
  const stripped = old === null ? { text: '', found: false } : stripCodex(old)
  const manual = `没能安全地修改 ${tilde(home, file)}（springsense 在里面不是用 [mcp_servers.springsense] 这样写的），没有动它。请手动修改`
  if (had && !stripped.found) throw new UserError(manual)
  const eol = old?.includes('\r\n') ? '\r\n' : '\n'
  const base = stripped.text.replace(/\s+$/, '')
  const block = [CODEX_MARK, `[mcp_servers.${MCP_NAME}]`, `command = ${JSON.stringify(shim)}`, 'args = ["mcp"]', `tool_timeout_sec = ${CODEX_TOOL_TIMEOUT}`]
  const next = add ? `${base ? base + eol + eol : ''}${block.join(eol)}${eol}` : base ? base + eol : ''
  let after: Toml
  try {
    after = parseToml(next) as Toml
  } catch {
    throw new UserError(manual)
  }
  const ours = isObject(after.mcp_servers) ? after.mcp_servers[MCP_NAME] : undefined
  const right = add ? JSON.stringify(ours) === JSON.stringify(ourCodexEntry(shim)) : ours === undefined
  if (withoutOurs(after) !== withoutOurs(before) || !right) throw new UserError(manual)
  backup(file)
  writeAtomic(file, next)
}

export const addCodex = (home: string, shim: string): void => editCodex(home, shim, true)
export const removeCodex = (home: string, shim: string): void => editCodex(home, shim, false)

// ---------------- Claude Code：用它自己的命令行 ----------------

export const claudeFile = (home: string): string => join(home, '.claude.json')

function isExecutable(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false
    accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** 找 Claude Code 的命令行：登录 shell 的 PATH 里，再看它常装的几个地方。SPRINGSENSE_AGENT_CLAUDE（测试）：用它，'none' = 当作没装 */
export async function findClaude(se: SetupEnv): Promise<string | null> {
  const forced = se.env.SPRINGSENSE_AGENT_CLAUDE
  if (forced !== undefined) return forced && forced !== 'none' && isExecutable(forced) ? forced : null
  const names = se.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']
  const dirs = [...(await pathDirs(se)), join(se.home, '.local', 'bin'), join(se.home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin']
  for (const d of dirs) for (const n of names) if (isExecutable(join(d, n))) return join(d, n)
  return null
}

export function claudeStatus(home: string, shim: string): AgentToolState {
  const file = claudeFile(home)
  try {
    const text = readText(file)
    if (text === null) return { status: 'missing', detail: tilde(home, file) }
    const data = JSON.parse(text) as unknown
    const servers = isObject(data) ? data.mcpServers : undefined
    return entryStatus(isObject(servers) ? servers[MCP_NAME] : undefined, shim, tilde(home, file))
  } catch (err) {
    return { status: 'error', detail: err instanceof SyntaxError ? `${tilde(home, file)} 读不懂` : (err as Error).message }
  }
}

async function runClaude(se: SetupEnv, claude: string, args: string[]): Promise<RunResult> {
  const env: NodeJS.ProcessEnv = { ...se.env, HOME: se.home, PATH: await se.loginPath() }
  delete env.ELECTRON_RUN_AS_NODE
  return se.run(claude, args, { env, timeoutMs: 60_000 })
}

const claudeFailed = (r: RunResult): UserError =>
  new UserError(`Claude Code 没能完成：${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ').slice(0, 300) || `退出码 ${r.code}`}`)

export async function addClaude(se: SetupEnv): Promise<void> {
  const claude = await findClaude(se)
  if (!claude) throw new UserError('没找到 Claude Code 的命令行（claude）：请在终端里运行下面那行命令')
  const add = ['mcp', 'add', '--scope', 'user', MCP_NAME, '--', se.shim, 'mcp']
  let r = await runClaude(se, claude, add)
  // 添加过（指向别处）：先拿掉再加
  if (r.code !== 0 && /already exists/i.test(r.stderr + r.stdout)) {
    await runClaude(se, claude, ['mcp', 'remove', '--scope', 'user', MCP_NAME])
    r = await runClaude(se, claude, add)
  }
  if (r.code !== 0) throw claudeFailed(r)
}

export async function removeClaude(se: SetupEnv): Promise<void> {
  const claude = await findClaude(se)
  if (!claude) throw new UserError(`没找到 Claude Code 的命令行（claude）：请在终端里运行 ${claudeRemoveCommand}`)
  const r = await runClaude(se, claude, ['mcp', 'remove', '--scope', 'user', MCP_NAME])
  if (r.code !== 0 && !/not found|no .*server/i.test(r.stderr + r.stdout)) throw claudeFailed(r)
}

// ---------------- 合起来 ----------------

export async function setupState(se: SetupEnv): Promise<AgentSetupState> {
  const [cli, claudeCli] = await Promise.all([cliState(se), findClaude(se)])
  return {
    ready: existsSync(se.shim),
    command: se.shim,
    cli,
    tools: { claude: claudeStatus(se.home, se.shim), cursor: cursorStatus(se.home, se.shim), codex: codexStatus(se.home, se.shim) },
    claudeCli,
    claudeCommand: claudeCommand(se.shim),
    claudeRemoveCommand,
    mcpJson: mcpJson(se.shim)
  }
}

export async function addTool(se: SetupEnv, tool: AgentToolId): Promise<void> {
  if (!existsSync(se.shim)) throw new UserError('命令行工具还没准备好，请重新打开一次应用')
  if (tool === 'claude') await addClaude(se)
  else if (tool === 'cursor') addCursor(se.home, se.shim)
  else addCodex(se.home, se.shim)
}

export async function removeTool(se: SetupEnv, tool: AgentToolId): Promise<void> {
  if (tool === 'claude') await removeClaude(se)
  else if (tool === 'cursor') removeCursor(se.home)
  else removeCodex(se.home, se.shim)
}
