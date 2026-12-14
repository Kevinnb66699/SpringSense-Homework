// 热更新（应用代码这一侧，本身也会被热更新）：检查 latest.json → 下载更新包 → 校验签名和哈希 → 解包到 userData/hot/<版本>
// → 记为 pending，提示"重启以更新"；下次启动由启动器（src/boot）校验后加载。和安装包不兼容的版本只提示下载新安装包。
// 更新服务地址只写在 src/shared/updateServer.json（发布脚本也读它）：按先后试，前面的连不上才用后面的（见 fetchLatest）
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { AppVersionInfo, UpdateState } from '@shared/types'
import {
  compareVersions,
  confirmBoot,
  isSafeRelPath,
  readState,
  SHELL_ASSET_DIRS,
  SIGNED_MANIFEST_FILE,
  sha256,
  verifyInstalled,
  verifySigned,
  versionDir,
  writeState,
  type BundleManifest,
  type ShellInfo
} from '../../boot/hot'
import updateServer from '@shared/updateServer.json'
import type { AppContext } from './context'

/**
 * 默认的更新服务地址，按先后试：新的下载站（Cloudflare R2），连不上时用原来的服务器。每个地址下面都是 latest.json 和 bundles/，
 * 两边发布同样的文件（scripts/release-hot.mjs）。旧版本的应用只认原来的地址：靠原来的服务器发来的热更新换成这一份
 */
export const DEFAULT_UPDATE_BASES: readonly string[] = updateServer.bases
const FIRST_CHECK_DELAY = 15_000
const CHECK_INTERVAL = 6 * 3600e3

export interface UpdaterDeps {
  ctx: AppContext
  current: AppVersionInfo
  /** null = 开发 / 测试运行（没有启动器），不做热更新 */
  shell: ShellInfo | null
  /** userData/hot */
  hotRoot: string
  /** 安装包自带代码的目录（out），从这里复制编辑器资源 */
  shellOut: string | null
  /** 更新服务地址，按先后试；空的 = 关闭 */
  bases: readonly string[]
  publicKey?: string
  /** 检查和下载更新用的 fetch（默认 ctx.fetch）。应用里传 Electron 的 net.fetch：走系统代理设置，需要代理才能上网的网络也能更新 */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>
  /** 重启应用（走正常退出流程：未保存的修改会先询问，用户可以取消） */
  relaunch(): void
}

export interface Updater {
  getState(): UpdateState
  check(): Promise<UpdateState>
  restart(): void
  /** 界面已显示：这个版本算启动成功（启动器的看门狗据此不再退回） */
  reportReady(): void
  /**
   * 应用开着时又启动了一次（second-instance）：已经报告过就绪的话再确认一次。那个实例的启动器在申请单实例锁之前就改了热更新状态
   * （记启动次数；同时启动好几次、或那份安装包的指纹不一样时还可能把正在用的版本记成坏版本），这里改回来
   */
  reconfirm(): void
  /** 开始定时检查；返回停止函数 */
  start(): () => void
}

/** 更新服务地址（按先后试）：默认 DEFAULT_UPDATE_BASES；SPRINGSENSE_UPDATE_URL 可换成一个地址（off = 关闭；http 只允许本机，供测试）。不合格的地址不用 */
export function updateBasesFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.SPRINGSENSE_UPDATE_URL
  if (raw === 'off') return []
  return (raw ? [raw] : DEFAULT_UPDATE_BASES).map(normalizeBase).filter((b): b is string => b !== null)
}

/** 地址要是 https（http 只允许本机），末尾补上 /；不合格返回 null */
function normalizeBase(url: string): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost'
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null
  return u.href.endsWith('/') ? u.href : `${u.href}/`
}

/** 网络层的报错（Node 的 "fetch failed"、Electron 的 net::ERR_…、超时）换成中文；更新程序自己的中文提示原样显示 */
export function updateErrorMessage(err: unknown): string {
  const e = (err ?? {}) as { name?: string; message?: string; cause?: { code?: string } }
  const message = String(e.message ?? err)
  const code = e.cause?.code ?? /^net::(ERR_\w+)/.exec(message)?.[1] ?? ''
  if (e.name === 'TimeoutError' || e.name === 'AbortError' || /TIMED_OUT|ETIMEDOUT/.test(code))
    return '连接更新服务超时，请检查网络后重试'
  if (/CERT|SSL|TLS/.test(code)) return `更新服务的安全证书校验失败（网络可能被拦截），请换个网络再试（${code}）`
  if (e.name === 'SyntaxError') return '更新信息的格式不对，已忽略'
  if (message === 'fetch failed' || message.startsWith('net::')) return `连不上更新服务，请检查网络后重试${code ? `（${code}）` : ''}`
  return message
}

export function createUpdater(deps: UpdaterDeps): Updater {
  const { ctx, current, shell, hotRoot } = deps
  const fetchUpdate = deps.fetch ?? ((url: string, init?: RequestInit) => ctx.fetch(url, init))
  let state: UpdateState = { status: shell && deps.bases.length ? 'idle' : 'disabled', current, checkedAt: null }
  let running: Promise<UpdateState> | null = null
  /** 这个进程的界面报告过就绪 */
  let ready = false

  const set = (next: Omit<UpdateState, 'current' | 'checkedAt'> & { checkedAt?: string | null }): UpdateState => {
    state = { ...next, current, checkedAt: next.checkedAt ?? state.checkedAt }
    ctx.emit({ type: 'update-state', state })
    return state
  }

  /**
   * 按先后从各个地址取 latest.json：连不上、超时、服务返回错误、内容不是 JSON（比如网页拦截）时换下一个，都不行时报最后一个的错。
   * 取到了就不再换（签名不对直接报错，不拿别的地址的来顶）
   */
  async function fetchLatest(): Promise<{ signed: unknown; base: string }> {
    let failure: unknown = new Error('没有可用的更新服务地址')
    for (const base of deps.bases) {
      try {
        const res = await fetchUpdate(`${base}latest.json`, { headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(20_000) })
        if (!res.ok) throw new Error(`更新服务返回 ${res.status}`)
        return { signed: (await res.json()) as unknown, base }
      } catch (err) {
        failure = err
      }
    }
    throw failure
  }

  /**
   * 下载更新包：先从给出 latest.json 的地址下，不行（连不上、大小或哈希不对）再试别的地址——包的路径是相对地址，每个地址下面都有同样的包，
   * 内容由签名过的 latest.json 里的大小和哈希把关，从哪下都一样
   */
  async function fetchBundle(m: BundleManifest, from: string, onProgress: (percent: number) => void): Promise<Buffer> {
    let failure: unknown = null
    for (const base of [from, ...deps.bases.filter((b) => b !== from)]) {
      try {
        const data = await download(`${base}${bundlePath(m)}`, m.bundle.size, onProgress)
        if (data.length !== m.bundle.size || sha256(data) !== m.bundle.sha256) throw new Error('更新包校验失败（哈希不一致），已放弃')
        return data
      } catch (err) {
        failure = err
      }
    }
    throw failure
  }

  async function doCheck(): Promise<UpdateState> {
    if (!shell || !deps.bases.length) return set({ status: 'disabled' })
    const prev = state
    set({ status: 'checking', version: state.version, notes: state.notes })
    const checkedAt = ctx.now().toISOString()
    try {
      const { signed, base } = await fetchLatest()
      const m = verifySigned(signed, deps.publicKey)
      if (!m) throw new Error('更新信息的签名不对，已忽略')
      const hot = readState(hotRoot)
      // 已经下载好、等重启的版本比这份 latest.json 还新（两个地址一时不同步：发布时先传新的下载站，这次只有落后的那个地址答应了）：
      // 照旧「重启以更新」，不被旧的顶掉、删掉，也不说「已是最新」
      if (hot.pending && compareVersions(hot.pending, m.version) > 0 && compareVersions(hot.pending, current.code) > 0) {
        const pending = verifyInstalled(versionDir(hotRoot, hot.pending), hot.pending, shell, deps.publicKey)
        if (pending) return set({ status: 'ready', version: pending.version, notes: pending.notes, checkedAt })
      }
      if (compareVersions(m.version, current.code) <= 0) return set({ status: 'up-to-date', checkedAt })
      if (m.shell !== shell.fingerprint) {
        const url = m.installer?.url && /^https:\/\//.test(m.installer.url) ? m.installer.url : null
        return set({ status: 'installer-required', version: m.version, notes: m.notes, installerUrl: url, checkedAt })
      }
      const dir = versionDir(hotRoot, m.version)
      // 在这台电脑上启动失败过的版本不再安装（否则会反复"重启以更新 → 失败 → 退回"），等下一个版本
      if (hot.bad.includes(m.version))
        return set({ status: 'error', message: `新版本 ${m.version} 在这台电脑上没能正常启动，已退回当前版本，等下一个版本再更新`, checkedAt })
      if (hot.pending === m.version && verifyInstalled(dir, m.version, shell, deps.publicKey))
        return set({ status: 'ready', version: m.version, notes: m.notes, checkedAt })
      set({ status: 'downloading', version: m.version, notes: m.notes, percent: 0, checkedAt })
      const data = await fetchBundle(m, base, (percent) => set({ status: 'downloading', version: m.version, notes: m.notes, percent, checkedAt }))
      install(m, signed as object, data)
      cleanup()
      return set({ status: 'ready', version: m.version, notes: m.notes, checkedAt })
    } catch (err) {
      // 已经下载好的新版本（或需要新安装包的提示）不因为这次没查成而消失
      if (prev.status === 'ready' || prev.status === 'installer-required') return set({ ...prev, checkedAt })
      return set({ status: 'error', message: updateErrorMessage(err), checkedAt })
    }
  }

  async function download(url: string, size: number, onProgress: (percent: number) => void): Promise<Buffer> {
    const res = await fetchUpdate(url, { signal: AbortSignal.timeout(10 * 60_000) })
    if (!res.ok || !res.body) throw new Error(`下载更新包失败（${res.status}）`)
    const chunks: Buffer[] = []
    let received = 0
    let last = -1
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.length
      if (received > size) throw new Error('更新包大小不对，已放弃')
      chunks.push(Buffer.from(value))
      const percent = Math.floor((received / size) * 100)
      if (percent !== last && percent % 10 === 0) onProgress((last = percent))
    }
    return Buffer.concat(chunks)
  }

  /** 校验并解包到 hot/<版本>，记为 pending */
  function install(m: BundleManifest, signed: object, data: Buffer): void {
    if (data.length !== m.bundle.size || sha256(data) !== m.bundle.sha256) throw new Error('更新包校验失败（哈希不一致），已放弃')
    const raw = gunzipSync(data)
    if (raw.length !== m.files.reduce((n, f) => n + f.size, 0)) throw new Error('更新包内容不完整，已放弃')
    const dir = versionDir(hotRoot, m.version)
    const tmp = `${dir}.tmp`
    rmSync(tmp, { recursive: true, force: true })
    let offset = 0
    for (const f of m.files) {
      const part = raw.subarray(offset, offset + f.size)
      offset += f.size
      if (sha256(part) !== f.sha256) throw new Error(`更新包里的 ${f.path} 校验失败，已放弃`)
      mkdirSync(dirname(join(tmp, f.path)), { recursive: true })
      writeFileSync(join(tmp, f.path), part)
    }
    // 编辑器资源随安装包发布，从安装包复制
    for (const d of SHELL_ASSET_DIRS) {
      if (!deps.shellOut || !existsSync(join(deps.shellOut, d))) throw new Error('找不到安装包里的编辑器资源，无法安装更新')
      copyDir(join(deps.shellOut, d), join(tmp, d))
    }
    writeFileSync(join(tmp, SIGNED_MANIFEST_FILE), JSON.stringify(signed))
    if (!verifyInstalled(tmp, m.version, shell!, deps.publicKey)) throw new Error('解包后的更新校验失败，已放弃')
    rmSync(dir, { recursive: true, force: true })
    renameSync(tmp, dir)
    const s = readState(hotRoot)
    s.pending = m.version
    writeState(hotRoot, s)
  }

  /** 只保留正在用的、确认可用的和下载好的版本 */
  function cleanup(): void {
    const s = readState(hotRoot)
    const keep = new Set([s.active, s.pending, current.source === 'hot' ? current.code : null].filter(Boolean).map((v) => versionDir(hotRoot, v!)))
    for (const name of readdirSync(hotRoot)) {
      const p = join(hotRoot, name)
      if (name === 'state.json' || keep.has(p)) continue
      rmSync(p, { recursive: true, force: true })
    }
  }

  return {
    getState: () => state,
    check() {
      if (!running) running = doCheck().finally(() => (running = null))
      return running
    },
    restart() {
      if (state.status === 'ready') deps.relaunch()
    },
    reportReady() {
      if (!shell) return
      ready = true
      confirmBoot(hotRoot, current.source === 'hot' ? current.code : null)
    },
    reconfirm() {
      if (ready) this.reportReady()
    },
    start() {
      if (state.status === 'disabled') return () => {}
      const first = setTimeout(() => void this.check(), FIRST_CHECK_DELAY)
      const timer = setInterval(() => void this.check(), CHECK_INTERVAL)
      return () => {
        clearTimeout(first)
        clearInterval(timer)
      }
    }
  }
}

function bundlePath(m: BundleManifest): string {
  if (!isSafeRelPath(m.bundle.path)) throw new Error('更新信息里的下载路径不合法')
  return m.bundle.path.split('/').map(encodeURIComponent).join('/')
}

/** 逐个文件复制（安装包里的 app.asar 只能用 readdir / readFile 读取） */
function copyDir(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true })
  for (const e of readdirSync(src, { withFileTypes: true })) {
    const from = join(src, e.name)
    const to = join(dest, e.name)
    if (e.isDirectory()) copyDir(from, to)
    else if (e.isFile()) writeFileSync(to, readFileSync(from))
  }
}
