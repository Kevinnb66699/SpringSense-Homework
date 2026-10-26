// 作业工作区里的终端。macOS 自带的 script 给登录 shell 一个真正的伪终端（颜色、交互程序、Ctrl+C、改大小都正常），
// 不需要 node-pty 这样的原生模块，所以能热更新。
// - node 的子进程管道在 macOS 上是 socket，script 不接受（tcgetattr/ioctl: Operation not supported on socket）：前面接一个 cat，
//   script 的标准输入就是普通管道。
// - 改大小：script 里先打出这个终端的设备名（/dev/ttysNNN，带随机标记，转给界面前去掉），之后 stty -f 设备 rows/cols，
//   内核同时给前台程序发 SIGWINCH。
// - 结束：script 退出（shell 退出了）后在 stderr 写出退出码，再把整组进程（cat 等）结束掉；用户结束时同样结束整组，
//   script 关掉伪终端，shell 和前台程序收到 SIGHUP。应用没走正常退出就没了（崩溃、被强制退出）时，cat 读到输入结束，
//   也把整组结束掉：终端里的程序不会变成没人管的孤儿进程。
// 每个作业一个终端，离开作业页面也在后台继续跑，直到用户结束它或退出应用（退出前有程序在跑会先问，见 busy）。
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename, delimiter } from 'node:path'
import type { AppEvent, TerminalSession } from '@shared/types'
import { UserError } from './errors'

/** 每个终端留着的最近输出（重新打开面板时补上），超过就从前面按整行丢掉 */
const KEEP = 400_000
/** 输出攒一小会儿再发给界面（cat 一个大文件时不至于每几个字节一条消息） */
const FLUSH_MS = 12
/** 流量控制：界面还没确认画出来的输出超过这么多就先不读（程序会停在输出上），降到 RESUME 以下再接着读。
 *  不然一直输出的程序会让 xterm 的写入队列满了丢数据，Ctrl+C 之后旧输出还要滚好几秒 */
const PAUSE_AT = 1_000_000
const RESUME_AT = 250_000
/** 丢掉的输出里设过的终端模式（DEC 私有模式、小键盘模式；ESC c 是全部复位）：重新打开面板时补在前面，不然还在运行的全屏程序
 *  （top、vim、less）被画在普通屏幕上、退出后最后一屏留着不走，方向键、鼠标、括号粘贴也不对 */
const MODE_RE = /\x1b\[\?([\d;]+)([hl])|\x1b([=>c])/g
const MODES = new Set(['1', '7', '25', '47', '1047', '1049', '1000', '1002', '1003', '1004', '1005', '1006', '1015', '1016', '2004'])
/** 默认开着的模式（其余默认关）。界面重新显示前会 reset，和默认一样的不用补 */
const MODES_ON = new Set(['7', '25'])

export interface TerminalOptions {
  emit(event: AppEvent): void
  /** 启动的 shell 和参数；默认是用户的登录 shell（$SHELL -il，会读 .zprofile / .zshrc，conda、python 等都在 PATH 里） */
  shell?: { path: string; args: string[] }
}

interface Session {
  id: string
  key: string
  cwd: string
  child: ChildProcessWithoutNullStreams
  /** 伪终端的设备名，打出来之前为 null */
  tty: string | null
  /** 拿到设备名之前收到的改大小（之后补上） */
  size: { cols: number; rows: number }
  /** 拿到设备名之前的输出（第一行是设备名）；headDone：已经拿到（或放弃找）设备名，之后的输出直接转给界面 */
  head: string
  headDone: boolean
  output: string
  /** 已经发给界面的输出块的序号（界面按它去掉打开时已经包含在 output 里的块） */
  seq: number
  pending: string
  timer: ReturnType<typeof setTimeout> | null
  exitCode: number | null
  exited: boolean
  nonce: string
  /** 有界面接着（面板开着）：只有这时才等界面确认（ack），收起面板、离开页面时不能让程序卡住 */
  viewing: boolean
  /** 丢掉的输出里每个模式最后的状态（按最后改动的先后） */
  modes: Map<string, string>
  /** 发给界面、还没确认画出来的字符数 */
  unacked: number
  paused: boolean
}

const clampSize = (n: unknown, min: number, max: number, fallback: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback

function defaultShell(): { path: string; args: string[] } {
  const custom = process.env.SPRINGSENSE_TERMINAL_SHELL?.trim()
  if (custom) {
    const [path, ...args] = custom.split(/\s+/)
    return { path, args }
  }
  const sh = process.env.SHELL
  return { path: sh && sh.startsWith('/') && existsSync(sh) ? sh : '/bin/zsh', args: ['-il'] }
}

/** 给 shell 的环境：去掉 Electron / 应用自己的变量，终端类型和 UTF-8 */
function shellEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(ELECTRON_|SPRINGSENSE_)/.test(k) && k !== 'NODE_OPTIONS') env[k] = v
  // 热更新的启动器把安装包里的 node_modules 加进了 NODE_PATH（src/boot）：学生在终端里跑的 node 不该看到它
  const nodePath = env.NODE_PATH?.split(delimiter).filter((p) => p && !p.includes('.asar'))
  if (nodePath?.length) env.NODE_PATH = nodePath.join(delimiter)
  else delete env.NODE_PATH
  // 从 Finder 打开的应用没有 LANG：中文文件名、输出会变成乱码
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = 'en_US.UTF-8'
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'SpringSense'
  return env
}

export interface TerminalManager {
  /** 这个作业的终端：没有（或已经结束了）就在 cwd 里新开一个；有就返回它和最近的输出 */
  open(key: string, cwd: string, size: { cols: number; rows: number }): TerminalSession
  write(id: string, data: string): void
  resize(id: string, cols: number, rows: number): void
  /** 结束这个终端（连同里面在跑的程序） */
  close(id: string): void
  closeAll(): void
  /** 还没结束的终端有几个 */
  live(): number
  /** 还没结束的终端里在运行的程序（前台、后台 & 和 Ctrl+Z 暂停的；不算 shell 自己），如 ['python3']；退出应用前用来问一下 */
  busy(): Promise<string[]>
  /** 界面已经把这么多字符画出来了（流量控制） */
  ack(id: string, chars: number): void
  /** 界面不再显示这个终端（收起面板、离开页面）：不再等它确认 */
  detach(id: string): void
  /** 界面没了（窗口关了、重新加载、渲染进程崩了） */
  detachAll(): void
}

export function createTerminalManager(opts: TerminalOptions): TerminalManager {
  const sessions = new Map<string, Session>()
  const byKey = new Map<string, string>()
  const shell = opts.shell ?? defaultShell()

  // 按最后改动的先后排（几个鼠标模式同时开着时最后开的那个起作用）
  const setMode = (s: Session, mode: string, value: string): void => {
    s.modes.delete(mode)
    s.modes.set(mode, value)
  }
  /** 丢掉的输出里设过、现在不是默认值的模式 */
  const modePrefix = (s: Session): string => {
    let out = ''
    for (const [mode, value] of s.modes) {
      if (mode === 'keypad') {
        if (value === '=') out += '\x1b='
      } else if ((value === 'h') !== MODES_ON.has(mode)) out += `\x1b[?${mode}${value}`
    }
    return out
  }

  // 超过 KEEP 就丢掉前面的：尽量从附近的行首开始，没有的话从回车或转义序列的开头开始（重新打开面板时不会从半个转义序列、半个字开始）
  const keep = (s: Session, data: string): void => {
    s.output += data
    if (s.output.length <= KEEP) return
    const cut = s.output.length - KEEP
    const near = s.output.slice(cut, cut + 4096)
    const nl = near.indexOf('\n')
    let at = nl !== -1 ? nl + 1 : near.search(/[\r\x1b]/)
    if (at === -1) at = 0
    let pos = cut + at
    const c = s.output.charCodeAt(pos)
    if (c >= 0xdc00 && c <= 0xdfff) pos++
    for (const m of s.output.slice(0, pos).matchAll(MODE_RE)) {
      if (m[3] === 'c') s.modes.clear()
      else if (m[3]) setMode(s, 'keypad', m[3])
      else for (const p of m[1].split(';')) if (MODES.has(p)) setMode(s, p, m[2])
    }
    s.output = s.output.slice(pos)
  }
  const flush = (s: Session): void => {
    if (s.timer) clearTimeout(s.timer)
    s.timer = null
    if (!s.pending) return
    const data = s.pending
    s.pending = ''
    keep(s, data)
    opts.emit({ type: 'terminal-output', id: s.id, seq: ++s.seq, data })
    if (!s.viewing) return
    s.unacked += data.length
    if (s.unacked > PAUSE_AT && !s.paused) {
      s.paused = true
      s.child.stdout.pause()
    }
  }
  /** 不再等界面确认：接着读 */
  const release = (s: Session): void => {
    s.viewing = false
    s.unacked = 0
    if (s.paused) {
      s.paused = false
      s.child.stdout.resume()
    }
  }
  const push = (s: Session, data: string): void => {
    if (!data) return
    s.pending += data
    if (s.pending.length > 64_000) flush(s)
    else if (!s.timer) s.timer = setTimeout(() => flush(s), FLUSH_MS)
  }

  const applySize = (s: Session): void => {
    if (!s.tty || s.exited) return
    execFile('/bin/stty', ['-f', s.tty, 'rows', String(s.size.rows), 'cols', String(s.size.cols)], { timeout: 3000 }, (err) => {
      if (err && !s.exited) console.error('[terminal] stty', err.message)
    })
  }

  const finish = (s: Session, code: number | null): void => {
    if (s.exited) return
    // 剩下的输出照常读完
    release(s)
    flush(s)
    s.exited = true
    s.exitCode = code
    opts.emit({ type: 'terminal-exit', id: s.id, code })
  }

  const kill = (s: Session): void => {
    // 已经结束、被回收了：这个进程号可能已经给了别的程序，不能再发信号
    if (!s.child.pid || s.child.exitCode !== null || s.child.signalCode !== null) return
    // detached：整组进程（sh、cat、script）一起结束；script 关掉伪终端后 shell 和前台程序收到 SIGHUP
    try {
      process.kill(-s.child.pid, 'SIGHUP')
    } catch {
      /* 已经结束了 */
    }
  }

  const start = (key: string, cwd: string, size: { cols: number; rows: number }): Session => {
    if (process.platform !== 'darwin') throw new UserError('终端目前只支持 macOS')
    if (!existsSync(cwd)) throw new UserError(`找不到作业文件夹：${cwd}`)
    const nonce = randomBytes(6).toString('hex')
    const env = {
      ...shellEnv(),
      SS_SHELL: shell.path,
      // 先打出设备名（带标记，转给界面前去掉）、设好大小，去掉这几个启动用的变量，再换成用户的 shell
      SS_INIT: `printf '%s\\n' "__SS_TTY_${nonce}__$(tty)"; stty rows ${size.rows} cols ${size.cols}; s=$SS_SHELL; unset SS_INIT SS_SHELL SS_EXIT; exec "$s" ${shell.args.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ')}`,
      SS_EXIT: `__SS_EXIT_${nonce}__`
    }
    const child = spawn('/bin/sh', ['-c', '{ /bin/cat; kill -HUP 0; } | { /usr/bin/script -q /dev/null /bin/sh -c "$SS_INIT"; echo "$SS_EXIT$?" >&2; kill -HUP 0; }'], {
      cwd,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const s: Session = {
      id: randomBytes(8).toString('hex'),
      key,
      cwd,
      child,
      tty: null,
      size,
      head: '',
      headDone: false,
      output: '',
      seq: 0,
      pending: '',
      timer: null,
      exitCode: null,
      exited: false,
      nonce,
      viewing: true,
      modes: new Map(),
      unacked: 0,
      paused: false
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    const ttyMark = new RegExp(`__SS_TTY_${nonce}__(\\S+)\\r?\\n`)
    child.stdout.on('data', (chunk: string) => {
      if (s.headDone) return push(s, chunk)
      // 第一行是设备名
      s.head += chunk
      const m = ttyMark.exec(s.head)
      if (!m) {
        // 一直没有标记（script 出错等）：原样显示，不能改大小
        if (s.head.length > 4096) {
          s.headDone = true
          push(s, s.head)
          s.head = ''
        }
        return
      }
      s.headDone = true
      s.tty = m[1]
      const rest = s.head.slice(0, m.index) + s.head.slice(m.index + m[0].length)
      s.head = ''
      applySize(s)
      push(s, rest)
    })
    let errText = ''
    child.stderr.on('data', (chunk: string) => {
      errText += chunk
      const m = new RegExp(`__SS_EXIT_${nonce}__(\\d+)`).exec(errText)
      if (m) finish(s, Number(m[1]))
      // script 自己的错误（只在启动失败时会有）显示在终端里
      else if (!errText.includes('__SS_EXIT_') && errText.length < 2000) push(s, chunk.replace(/\n/g, '\r\n'))
    })
    child.stdin.on('error', () => {
      /* 结束后再输入 */
    })
    child.on('error', (err) => {
      push(s, `\r\n[无法启动终端：${err.message}]\r\n`)
      finish(s, null)
    })
    child.on('exit', () => {
      if (s.head) push(s, s.head)
      finish(s, s.exitCode)
    })
    return s
  }

  /** 打开时给界面的样子：先把攒着的输出发出去，output 正好包含序号 ≤ seq 的输出块（前面补上丢掉的部分里设过的模式） */
  const view = (s: Session): TerminalSession => {
    flush(s)
    return {
      id: s.id,
      key: s.key,
      cwd: s.cwd,
      shell: basename(shell.path),
      output: modePrefix(s) + s.output,
      seq: s.seq,
      exited: s.exited ? { code: s.exitCode } : null
    }
  }

  return {
    open(key, cwd, size) {
      const cols = clampSize(size?.cols, 10, 1000, 80)
      const rows = clampSize(size?.rows, 3, 500, 24)
      const existing = sessions.get(byKey.get(key) ?? '')
      if (existing && !existing.exited) {
        // 新接上的界面从 0 开始确认
        release(existing)
        existing.viewing = true
        existing.size = { cols, rows }
        applySize(existing)
        return view(existing)
      }
      if (existing) sessions.delete(existing.id)
      const s = start(key, cwd, { cols, rows })
      sessions.set(s.id, s)
      byKey.set(key, s.id)
      return view(s)
    },
    write(id, data) {
      const s = sessions.get(id)
      if (!s || s.exited || typeof data !== 'string') return
      s.child.stdin.write(data)
    },
    resize(id, cols, rows) {
      const s = sessions.get(id)
      if (!s) return
      s.size = { cols: clampSize(cols, 10, 1000, s.size.cols), rows: clampSize(rows, 3, 500, s.size.rows) }
      applySize(s)
    },
    close(id) {
      const s = sessions.get(id)
      if (!s) return
      kill(s)
      sessions.delete(id)
      if (byKey.get(s.key) === id) byKey.delete(s.key)
    },
    closeAll() {
      for (const s of sessions.values()) kill(s)
      sessions.clear()
      byKey.clear()
    },
    live: () => [...sessions.values()].filter((s) => !s.exited).length,
    ack(id, chars) {
      const s = sessions.get(id)
      if (!s || !s.viewing || typeof chars !== 'number' || !(chars > 0)) return
      s.unacked = Math.max(0, s.unacked - chars)
      if (s.paused && s.unacked < RESUME_AT) {
        s.paused = false
        s.child.stdout.resume()
      }
    },
    detach(id) {
      const s = sessions.get(id)
      if (s) release(s)
    },
    detachAll() {
      for (const s of sessions.values()) release(s)
    },
    async busy() {
      const names: string[] = []
      const shellName = basename(shell.path)
      await Promise.all(
        [...sessions.values()]
          .filter((s) => !s.exited && s.tty)
          .map(
            (s) =>
              new Promise<void>((done) =>
                // 这个伪终端上除了 shell 自己（会话首进程，STAT 带 s）以外的进程：前台程序、后台任务（&）、Ctrl+Z 暂停的，退出时都会被结束。
                // 登录 shell 显示成 -zsh；shell 开的子 shell 和提示符插件的后台助手（powerlevel10k 的 gitstatusd）不算
                execFile('/bin/ps', ['-o', 'stat=,comm=', '-t', basename(s.tty!)], { timeout: 3000 }, (err, stdout) => {
                  if (!err)
                    for (const line of stdout.split('\n')) {
                      const m = /^\s*(\S+)\s+(.+?)\s*$/.exec(line)
                      if (!m || m[1].includes('s')) continue
                      const name = basename(m[2]).replace(/^-/, '')
                      if (name !== shellName && name !== 'sh' && !name.startsWith('gitstatusd') && !names.includes(name)) names.push(name)
                    }
                  done()
                })
              )
          )
      )
      return names
    }
  }
}
