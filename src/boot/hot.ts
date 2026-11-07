// 热更新的公共逻辑：签名校验、已安装版本的校验、选择启动哪个版本、启动失败计数与回退。
// 启动器（src/boot/index.ts，随安装包发布）和更新程序（src/main/core/updater.ts，可热更新）共用。只用 Node 内置模块。
import { createHash, verify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import { UPDATE_PUBLIC_KEY } from './updateKey'

/** 安装包信息：版本号与兼容指纹（Electron / 内置 git / 编辑器资源 / 启动器约定，见 scripts/shell-fingerprint.mjs） */
export interface ShellInfo {
  version: string
  fingerprint: string
}

export interface BundleFile {
  path: string // 相对于版本目录的 posix 路径，如 main/index.js
  size: number
  sha256: string
}

/** 发布脚本生成、私钥签名的更新说明 */
export interface BundleManifest {
  format: 1
  version: string
  /** 需要的安装包兼容指纹；和本机安装包不同 = 这个版本必须装新安装包 */
  shell: string
  files: BundleFile[]
  bundle: { path: string; size: number; sha256: string }
  notes: string | null
  publishedAt: string
  /** 需要新安装包时的下载地址 */
  installer: { version: string; url: string } | null
}

/** latest.json / 已安装版本目录里的 manifest.signed.json：manifest 原文 + 对原文的 Ed25519 签名 */
export interface SignedManifest {
  manifest: string
  signature: string
}

export interface HotState {
  /** 已确认能正常启动的热更新版本 */
  active: string | null
  /** 下载好、下次启动先试的版本 */
  pending: string | null
  /** 启动失败或校验失败的版本，不再尝试 */
  bad: string[]
  /** 正在尝试启动的版本与次数；启动成功（界面加载完）后清掉 */
  booting: { version: string; attempts: number } | null
}

export const SIGNED_MANIFEST_FILE = 'manifest.signed.json'
/** 更新包不带编辑器资源（23MB，属于安装包），安装时从安装包复制 */
export const SHELL_ASSET_DIRS = ['renderer/vditor']
const STATE_FILE = 'state.json'
/** 同一个版本连续启动失败这么多次就退回 */
export const MAX_BOOT_ATTEMPTS = 2

/** 比较版本号 x.y.z[-pre]：返回负数 / 0 / 正数 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): { nums: number[]; pre: string | null } => {
    const [main, ...rest] = v.trim().replace(/^v/, '').split('-')
    return { nums: main.split('.').map((n) => Number(n) || 0), pre: rest.length ? rest.join('-') : null }
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length, 3); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0)
    if (d) return d
  }
  if (x.pre === y.pre) return 0
  if (x.pre === null) return 1 // 1.0.0 > 1.0.0-beta
  if (y.pre === null) return -1
  return x.pre < y.pre ? -1 : 1
}

/** 校验签名并解析；签名不对、格式不对都返回 null */
export function verifySigned(signed: unknown, publicKey: string = UPDATE_PUBLIC_KEY): BundleManifest | null {
  if (!signed || typeof signed !== 'object') return null
  const { manifest, signature } = signed as Partial<SignedManifest>
  if (typeof manifest !== 'string' || typeof signature !== 'string') return null
  try {
    if (!verify(null, Buffer.from(manifest, 'utf8'), publicKey, Buffer.from(signature, 'base64'))) return null
    const m = JSON.parse(manifest) as BundleManifest
    if (m.format !== 1 || typeof m.version !== 'string' || typeof m.shell !== 'string' || !Array.isArray(m.files)) return null
    if (!m.files.every((f) => isSafeRelPath(f.path) && typeof f.sha256 === 'string' && Number.isInteger(f.size))) return null
    return m
  } catch {
    return null
  }
}

/** 更新包里的路径只能是版本目录里的相对路径（签了名也再查一遍） */
export function isSafeRelPath(p: unknown): p is string {
  if (typeof p !== 'string' || !p || p.startsWith('/') || p.includes('\\') || p.includes('\0')) return false
  const n = normalize(p)
  return !n.startsWith('..') && !n.split(sep).includes('..') && !SHELL_ASSET_DIRS.some((d) => n === d || n.startsWith(d + sep))
}

export function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

export function readState(root: string): HotState {
  try {
    const s = JSON.parse(readFileSync(join(root, STATE_FILE), 'utf8')) as Partial<HotState>
    return {
      active: typeof s.active === 'string' ? s.active : null,
      pending: typeof s.pending === 'string' ? s.pending : null,
      bad: Array.isArray(s.bad) ? s.bad.filter((v): v is string => typeof v === 'string') : [],
      booting: s.booting && typeof s.booting.version === 'string' ? { version: s.booting.version, attempts: Number(s.booting.attempts) || 0 } : null
    }
  } catch {
    return { active: null, pending: null, bad: [], booting: null }
  }
}

export function writeState(root: string, state: HotState): void {
  mkdirSync(root, { recursive: true })
  // 每个进程用自己的临时文件：几个实例（应用开着时又启动的、第一个实例）同时写时不会互相把写了一半的文件改名过去
  const tmp = join(root, `${STATE_FILE}.${process.pid}.tmp`)
  writeFileSync(tmp, JSON.stringify(state, null, 2))
  renameSync(tmp, join(root, STATE_FILE))
}

export function versionDir(root: string, version: string): string {
  return join(root, version.replace(/[^\w.+-]/g, '_'))
}

/**
 * 校验一个已安装的版本目录：签名、版本号、兼容指纹、每个文件的大小和哈希、编辑器资源目录在不在。
 * 通过返回 manifest，否则返回 null。
 */
export function verifyInstalled(dir: string, version: string, shell: ShellInfo, publicKey: string = UPDATE_PUBLIC_KEY): BundleManifest | null {
  let signed: unknown
  try {
    signed = JSON.parse(readFileSync(join(dir, SIGNED_MANIFEST_FILE), 'utf8'))
  } catch {
    return null
  }
  const m = verifySigned(signed, publicKey)
  if (!m || m.version !== version || m.shell !== shell.fingerprint) return null
  for (const f of m.files) {
    try {
      const data = readFileSync(join(dir, f.path))
      if (data.length !== f.size || sha256(data) !== f.sha256) return null
    } catch {
      return null
    }
  }
  if (!SHELL_ASSET_DIRS.every((d) => existsSync(join(dir, d)) && statSync(join(dir, d)).isDirectory())) return null
  return m
}

/**
 * 启动器选择要启动的热更新版本（null = 用安装包自带的代码）。
 * 先试刚下载的 pending，再试已确认的 active；比安装包旧的、校验不过的、连续启动失败的都跳过并记为 bad。
 * 选中后把启动次数 +1 写回状态；界面加载完由 confirmBoot 清零。
 */
export function chooseBundle(root: string, shell: ShellInfo, publicKey: string = UPDATE_PUBLIC_KEY): { version: string; dir: string } | null {
  const state = readState(root)
  const drop = (v: string): void => {
    if (!state.bad.includes(v)) state.bad.push(v)
    if (state.pending === v) state.pending = null
    if (state.active === v) state.active = null
    if (state.booting?.version === v) state.booting = null
  }
  const candidates = [state.pending, state.active].filter((v, i, a): v is string => !!v && a.indexOf(v) === i)
  for (const v of candidates) {
    if (state.bad.includes(v)) {
      drop(v)
      continue
    }
    // 装了更新的安装包后，旧的热更新版本不再使用
    if (compareVersions(v, shell.version) <= 0) {
      if (state.pending === v) state.pending = null
      if (state.active === v) state.active = null
      continue
    }
    const attempts = state.booting?.version === v ? state.booting.attempts : 0
    if (attempts >= MAX_BOOT_ATTEMPTS) {
      drop(v)
      continue
    }
    const dir = versionDir(root, v)
    if (!verifyInstalled(dir, v, shell, publicKey)) {
      drop(v)
      continue
    }
    state.booting = { version: v, attempts: attempts + 1 }
    writeState(root, state)
    return { version: v, dir }
  }
  state.booting = null
  writeState(root, state)
  return null
}

/** 界面正常加载后调用：这个版本算启动成功 */
export function confirmBoot(root: string, version: string | null): void {
  const state = readState(root)
  if (version) {
    state.active = version
    if (state.pending === version) state.pending = null
    // 界面已经显示过，这个版本能启动：应用开着时又启动的几次（启动器在申请单实例锁之前就记次数、校验）可能把它误记成了坏版本，去掉
    state.bad = state.bad.filter((v) => v !== version)
  }
  state.booting = null
  writeState(root, state)
}

/**
 * 第二个实例（应用已经开着，拿不到单实例锁、马上退出）调用：把启动器刚给这个版本记的那次启动退回去。
 * 启动器（chooseBundle）在应用代码申请单实例锁之前就记了次数，第二个实例又不会报告界面就绪：
 * 不退回的话，应用开着时再启动几次（终端里、从 dmg 里再开一份）就会把正在用的版本算成连续启动失败、记为坏版本；
 * 第一个实例启动后 90 秒内多启动一次，它的看门狗（watchBoot）也会看到 booting 还在，以为自己没启动成功、退回旧版本。
 * 只退回自己这次：booting 不是这个版本（别的实例已经改过）就不动。
 * 前提：拿不到锁只因为已经有一个实例在运行（应用代码在申请锁之前不做别的事）；几个实例同时启动的竞争由第一个实例收拾（second-instance 时 reconfirm）。
 */
export function undoBootAttempt(root: string, version: string): void {
  const state = readState(root)
  if (state.booting?.version !== version) return
  state.booting = state.booting.attempts > 1 ? { version, attempts: state.booting.attempts - 1 } : null
  writeState(root, state)
}

/**
 * 启动热更新版本后的看门狗（在启动器里，新版本的代码怎么出错都管得到）：
 * timeoutMs 内界面还没报告就绪（confirmBoot），就记为坏版本并调用 onFail（重启回旧版本）。
 */
export function watchBoot(root: string, version: string, timeoutMs: number, onFail: () => void): void {
  setTimeout(() => {
    if (readState(root).booting?.version !== version) return
    markBad(root, version)
    onFail()
  }, timeoutMs)
}

/** 记为坏版本，以后不再启动它 */
export function markBad(root: string, version: string): void {
  const state = readState(root)
  if (!state.bad.includes(version)) state.bad.push(version)
  if (state.pending === version) state.pending = null
  if (state.active === version) state.active = null
  if (state.booting?.version === version) state.booting = null
  writeState(root, state)
}
