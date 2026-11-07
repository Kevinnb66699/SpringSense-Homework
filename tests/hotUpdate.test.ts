// 热更新：签名校验、下载安装、启动器选版本与回退（src/boot/hot.ts、src/main/core/updater.ts、scripts/hot-bundle.mjs）
import { generateKeyPairSync, type KeyObject } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppVersionInfo, UpdateState } from '@shared/types'
import {
  chooseBundle,
  compareVersions,
  confirmBoot,
  MAX_BOOT_ATTEMPTS,
  readState,
  undoBootAttempt,
  verifyInstalled,
  verifySigned,
  versionDir,
  watchBoot,
  type ShellInfo
} from '../src/boot/hot'
import { createUpdater, updateBaseFromEnv, updateErrorMessage, type UpdaterDeps } from '../src/main/core/updater'
import { collectFiles, packBundle, unknownRequires, type BundleSourceFile } from '../scripts/hot-bundle.mjs'
import { makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const PUB = publicKey.export({ type: 'spki', format: 'pem' }).toString()
const other = generateKeyPairSync('ed25519').privateKey

const SHELL: ShellInfo = { version: '0.2.0', fingerprint: 'fp-test' }
const BUILTIN: AppVersionInfo = { code: '0.2.0', shell: '0.2.0', source: 'builtin' }

let root = ''
let server: Server | null = null
/** 更新服务器上的文件：路径（相对于 /updates/）→ 内容 */
let served: Map<string, Buffer>

beforeEach(() => {
  root = makeTempDir('hot-')
  served = new Map()
})
afterEach(async () => {
  vi.useRealTimers()
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
  server = null
  removeDir(root)
})

/** 写一份 out/ 目录（安装包自带的代码），返回路径 */
function writeOut(dir: string, label: string): string {
  const files: Record<string, string> = {
    'main/index.js': `require("./chunks/runtime.js"); require("dugite"); require("node:fs"); // ${label}`,
    'main/chunks/runtime.js': `// runtime ${label}`,
    'main/boot.js': '// 启动器',
    'main/shell.json': '{}',
    'preload/index.js': `// preload ${label}`,
    'renderer/index.html': `<html>${label}</html>`,
    'renderer/assets/app.js': `console.log(${JSON.stringify(label)})`,
    'renderer/vditor/dist/index.min.js': '// vditor',
    'renderer/vditor/dist/lute.min.js': '// lute'
  }
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true })
    writeFileSync(join(dir, p), c)
  }
  return dir
}

function publish(version: string, opts: { shell?: string; key?: KeyObject; files?: BundleSourceFile[]; installer?: { version: string; url: string }; notes?: string } = {}): void {
  const files = opts.files ?? collectFiles(writeOut(join(root, `build-${version}`), `v${version}`))
  const { latest, bundle, bundlePath } = packBundle({
    files,
    version,
    shell: opts.shell ?? SHELL.fingerprint,
    notes: opts.notes ?? `更新到 ${version}`,
    installer: opts.installer ?? null,
    privateKey: opts.key ?? privateKey
  })
  served.set('latest.json', Buffer.from(JSON.stringify(latest)))
  served.set(bundlePath, bundle)
}

async function startServer(): Promise<string> {
  server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? '').replace(/^\/updates\//, ''))
    const body = served.get(path)
    if (!body) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-length': body.length }).end(body)
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/updates/`
}

interface Harness {
  ctx: TestContext
  hotRoot: string
  shellOut: string
  relaunch: ReturnType<typeof vi.fn<() => void>>
  make(over?: Partial<UpdaterDeps>): ReturnType<typeof createUpdater>
}

async function harness(): Promise<Harness> {
  const ctx = testContext(root)
  const hotRoot = join(root, 'userData', 'hot')
  const shellOut = writeOut(join(root, 'shell-out'), 'builtin')
  const base = await startServer()
  const relaunch = vi.fn<() => void>()
  return {
    ctx,
    hotRoot,
    shellOut,
    relaunch,
    make: (over = {}) => createUpdater({ ctx, current: BUILTIN, shell: SHELL, hotRoot, shellOut, base, publicKey: PUB, relaunch, ...over })
  }
}

const statuses = (ctx: TestContext): UpdateState['status'][] =>
  ctx.events.flatMap((e) => (e.type === 'update-state' ? [e.state.status] : []))

describe('compareVersions', () => {
  it('orders x.y.z and pre-releases', () => {
    expect(compareVersions('0.2.1', '0.2.0')).toBeGreaterThan(0)
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0)
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('1.0.0-beta', '1.0.0')).toBeLessThan(0)
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.1')).toBeGreaterThan(0)
  })
})

describe('bundle packing and signatures', () => {
  it('leaves out the launcher, shell info and editor assets; signature covers the manifest text', () => {
    const files = collectFiles(writeOut(join(root, 'out'), 'x'))
    expect(files.map((f) => f.path)).toEqual(['main/chunks/runtime.js', 'main/index.js', 'preload/index.js', 'renderer/assets/app.js', 'renderer/index.html'])
    const { latest } = packBundle({ files, version: '0.2.1', shell: 'fp', privateKey })
    expect(verifySigned(latest, PUB)).toMatchObject({ version: '0.2.1', shell: 'fp', bundle: { path: 'bundles/0.2.1.ssb' } })
    // 改了一个字 / 换了私钥 / 不是对象
    expect(verifySigned({ ...latest, manifest: latest.manifest.replace('0.2.1', '0.2.9') }, PUB)).toBeNull()
    expect(verifySigned(packBundle({ files, version: '0.2.1', shell: 'fp', privateKey: other }).latest, PUB)).toBeNull()
    expect(verifySigned('nope', PUB)).toBeNull()
  })

  it('rejects signed manifests whose paths escape the version folder or overwrite editor assets', () => {
    const data = Buffer.from('x')
    for (const path of ['../evil.js', '/abs.js', 'main/../../evil.js', 'renderer/vditor/dist/index.min.js']) {
      expect(verifySigned(packBundle({ files: [{ path, data }], version: '1.0.0', shell: 'fp', privateKey }).latest, PUB)).toBeNull()
    }
  })

  it('flags modules the installed app does not ship', () => {
    const files = [
      { path: 'main/index.js', data: Buffer.from('require("dugite");require("electron");require("node:fs");require("path");require("./x.js");require("left-pad");require("@scope/pkg/sub")') }
    ]
    expect(unknownRequires(files, { dugite: '3.2.3' })).toEqual(['left-pad', '@scope/pkg/sub'])
  })
})

describe('updater', () => {
  it('downloads, verifies and installs a newer version, then asks for a restart', async () => {
    const h = await harness()
    publish('0.2.1')
    const updater = h.make()
    expect(updater.getState().status).toBe('idle')
    const state = await updater.check()
    expect(state).toMatchObject({ status: 'ready', version: '0.2.1', notes: '更新到 0.2.1', current: BUILTIN })
    expect(statuses(h.ctx)).toEqual(expect.arrayContaining(['checking', 'downloading', 'ready']))

    const dir = versionDir(h.hotRoot, '0.2.1')
    expect(readFileSync(join(dir, 'main/index.js'), 'utf8')).toContain('v0.2.1')
    // 编辑器资源从安装包复制
    expect(readFileSync(join(dir, 'renderer/vditor/dist/lute.min.js'), 'utf8')).toBe('// lute')
    expect(existsSync(join(dir, 'main/boot.js'))).toBe(false)
    expect(verifyInstalled(dir, '0.2.1', SHELL, PUB)).toBeTruthy()
    expect(readState(h.hotRoot)).toMatchObject({ pending: '0.2.1', active: null })

    // 再查一次：已经下载好了，不重复下载
    const events = h.ctx.events.length
    expect((await updater.check()).status).toBe('ready')
    expect(statuses(h.ctx).slice(events)).not.toContain('downloading')

    updater.restart()
    expect(h.relaunch).toHaveBeenCalledTimes(1)
  })

  it('a newer release replaces the older downloaded one', async () => {
    const h = await harness()
    publish('0.2.1')
    const updater = h.make()
    await updater.check()
    publish('0.2.2')
    expect((await updater.check()).version).toBe('0.2.2')
    expect(readdirSync(h.hotRoot).sort()).toEqual(['0.2.2', 'state.json'])
    expect(readState(h.hotRoot).pending).toBe('0.2.2')
  })

  it('is up to date when the server has nothing newer; does not restart without a download', async () => {
    const h = await harness()
    publish('0.2.0')
    const updater = h.make()
    expect((await updater.check()).status).toBe('up-to-date')
    expect(existsSync(h.hotRoot)).toBe(false)
    updater.restart()
    expect(h.relaunch).not.toHaveBeenCalled()
  })

  it('a version built for a different installer asks for the new installer instead of installing', async () => {
    const h = await harness()
    publish('0.3.0', { shell: 'fp-new', installer: { version: '0.3.0', url: 'https://homework.jiling.chat/downloads/SpringSense-Homework-0.3.0-arm64.dmg' } })
    expect(await h.make().check()).toMatchObject({
      status: 'installer-required',
      version: '0.3.0',
      installerUrl: 'https://homework.jiling.chat/downloads/SpringSense-Homework-0.3.0-arm64.dmg'
    })
    expect(existsSync(h.hotRoot)).toBe(false)
    // 下载地址只接受 https
    publish('0.3.0', { shell: 'fp-new', installer: { version: '0.3.0', url: 'http://evil.example/x.dmg' } })
    expect((await h.make().check()).installerUrl).toBeNull()
  })

  it('ignores updates signed with another key', async () => {
    const h = await harness()
    publish('0.2.1', { key: other })
    const state = await h.make().check()
    expect(state).toMatchObject({ status: 'error' })
    expect(state.message).toContain('签名')
    expect(existsSync(versionDir(h.hotRoot, '0.2.1'))).toBe(false)
  })

  it('throws away a bundle whose hash does not match the signed manifest', async () => {
    const h = await harness()
    publish('0.2.1')
    const path = 'bundles/0.2.1.ssb'
    const bad = Buffer.from(served.get(path)!)
    bad[bad.length - 5] ^= 0xff
    served.set(path, bad)
    const state = await h.make().check()
    expect(state).toMatchObject({ status: 'error' })
    expect(state.message).toContain('校验失败')
    expect(existsSync(versionDir(h.hotRoot, '0.2.1'))).toBe(false)
    expect(readState(h.hotRoot).pending).toBeNull()
  })

  it('reports an unreachable server as an error and stays disabled for dev runs', async () => {
    const h = await harness()
    const state = await h.make({ base: 'http://127.0.0.1:9/updates/' }).check()
    expect(state.status).toBe('error')
    const dev = h.make({ shell: null, current: { code: '0.2.0', shell: '0.2.0', source: 'dev' } })
    expect(dev.getState().status).toBe('disabled')
    expect((await dev.check()).status).toBe('disabled')
  })

  it('uses the fetch it is given (the app passes Electron net.fetch, which honours the system proxy)', async () => {
    const h = await harness()
    publish('0.2.1')
    const seen: string[] = []
    const updater = h.make({
      fetch: (url, init) => {
        seen.push(url)
        return fetch(url, init)
      }
    })
    expect((await updater.check()).status).toBe('ready')
    expect(seen.map((u) => u.replace(/^.*\/updates\//, ''))).toEqual(['latest.json', 'bundles/0.2.1.ssb'])
  })

  it('network errors are shown in Chinese', () => {
    const undici = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })
    expect(updateErrorMessage(undici)).toBe('连不上更新服务，请检查网络后重试（ENOTFOUND）')
    expect(updateErrorMessage(new Error('net::ERR_INTERNET_DISCONNECTED'))).toBe('连不上更新服务，请检查网络后重试（ERR_INTERNET_DISCONNECTED）')
    expect(updateErrorMessage(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))).toBe('连接更新服务超时，请检查网络后重试')
    expect(updateErrorMessage(new Error('net::ERR_CONNECTION_TIMED_OUT'))).toBe('连接更新服务超时，请检查网络后重试')
    expect(updateErrorMessage(new Error('net::ERR_CERT_AUTHORITY_INVALID'))).toContain('证书校验失败')
    expect(updateErrorMessage(Object.assign(new TypeError('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } }))).toContain('证书校验失败')
    expect(updateErrorMessage(new SyntaxError('Unexpected token < in JSON'))).toBe('更新信息的格式不对，已忽略')
    expect(updateErrorMessage(new Error('更新服务返回 404'))).toBe('更新服务返回 404')
  })

  it('update server address: https by default, http only on this machine, off disables', () => {
    expect(updateBaseFromEnv({})).toBe('https://homework.jiling.chat/updates/')
    expect(updateBaseFromEnv({ SPRINGSENSE_UPDATE_URL: 'off' })).toBeNull()
    expect(updateBaseFromEnv({ SPRINGSENSE_UPDATE_URL: 'http://127.0.0.1:8123/u' })).toBe('http://127.0.0.1:8123/u/')
    expect(updateBaseFromEnv({ SPRINGSENSE_UPDATE_URL: 'http://example.com/u/' })).toBeNull()
    expect(updateBaseFromEnv({ SPRINGSENSE_UPDATE_URL: 'not a url' })).toBeNull()
  })
})

describe('launcher: choosing a version, confirming and rolling back', () => {
  async function installed(version = '0.2.1'): Promise<Harness> {
    const h = await harness()
    publish(version)
    await h.make().check()
    return h
  }

  it('starts the downloaded version, and keeps it once the window reports ready', async () => {
    const h = await installed()
    expect(chooseBundle(h.hotRoot, SHELL, PUB)).toEqual({ version: '0.2.1', dir: versionDir(h.hotRoot, '0.2.1') })
    expect(readState(h.hotRoot).booting).toEqual({ version: '0.2.1', attempts: 1 })
    // 应用代码报告界面已显示
    h.make({ current: { code: '0.2.1', shell: '0.2.0', source: 'hot' } }).reportReady()
    expect(readState(h.hotRoot)).toMatchObject({ active: '0.2.1', pending: null, booting: null })
    expect(chooseBundle(h.hotRoot, SHELL, PUB)?.version).toBe('0.2.1')
  })

  it(`gives up on a version that failed to start ${MAX_BOOT_ATTEMPTS} times and falls back to the installer's code`, async () => {
    const h = await installed()
    for (let i = 0; i < MAX_BOOT_ATTEMPTS; i++) expect(chooseBundle(h.hotRoot, SHELL, PUB)?.version).toBe('0.2.1')
    expect(chooseBundle(h.hotRoot, SHELL, PUB)).toBeNull()
    expect(readState(h.hotRoot)).toMatchObject({ pending: null, bad: ['0.2.1'], booting: null })
    // 启动失败过的版本不再下载安装，等下一个版本
    const state = await h.make().check()
    expect(state).toMatchObject({ status: 'error' })
    expect(state.message).toContain('没能正常启动')
    expect(readState(h.hotRoot).pending).toBeNull()
    publish('0.2.2')
    expect((await h.make().check()).status).toBe('ready')
  })

  it('falls back to the last good version when the new one is broken on disk', async () => {
    const h = await installed('0.2.1')
    chooseBundle(h.hotRoot, SHELL, PUB)
    h.make({ current: { code: '0.2.1', shell: '0.2.0', source: 'hot' } }).reportReady()
    publish('0.2.2')
    await h.make({ current: { code: '0.2.1', shell: '0.2.0', source: 'hot' } }).check()
    writeFileSync(join(versionDir(h.hotRoot, '0.2.2'), 'main/index.js'), 'tampered')
    expect(chooseBundle(h.hotRoot, SHELL, PUB)?.version).toBe('0.2.1')
    expect(readState(h.hotRoot)).toMatchObject({ active: '0.2.1', pending: null, bad: ['0.2.2'] })
  })

  it('ignores downloaded versions once a newer installer is installed', async () => {
    const h = await installed('0.2.1')
    expect(chooseBundle(h.hotRoot, { ...SHELL, version: '0.3.0' }, PUB)).toBeNull()
    expect(readState(h.hotRoot)).toMatchObject({ pending: null, active: null })
  })

  it('a hot version whose window never reports ready is marked bad and the app restarts', async () => {
    const h = await installed()
    chooseBundle(h.hotRoot, SHELL, PUB)
    vi.useFakeTimers()
    const fallBack = vi.fn()
    watchBoot(h.hotRoot, '0.2.1', 90_000, fallBack)
    vi.advanceTimersByTime(90_000)
    expect(fallBack).toHaveBeenCalledTimes(1)
    expect(readState(h.hotRoot)).toMatchObject({ bad: ['0.2.1'], pending: null, booting: null })
  })

  it('reporting ready in time keeps the version', async () => {
    const h = await installed()
    chooseBundle(h.hotRoot, SHELL, PUB)
    vi.useFakeTimers()
    const fallBack = vi.fn()
    watchBoot(h.hotRoot, '0.2.1', 90_000, fallBack)
    h.make({ current: { code: '0.2.1', shell: '0.2.0', source: 'hot' } }).reportReady()
    vi.advanceTimersByTime(120_000)
    expect(fallBack).not.toHaveBeenCalled()
    expect(readState(h.hotRoot)).toMatchObject({ active: '0.2.1', bad: [] })
  })

  it('second instances that quit at once (app already open) give back their boot attempt: the running version is never marked bad', async () => {
    const h = await installed()
    const ready = (): void => h.make({ current: { code: '0.2.1', shell: '0.2.0', source: 'hot' } }).reportReady()
    chooseBundle(h.hotRoot, SHELL, PUB)
    ready()
    // 应用开着时又启动了好几次：每次启动器都记一次，拿不到锁的应用代码马上退回
    for (let i = 0; i < MAX_BOOT_ATTEMPTS + 3; i++) {
      expect(chooseBundle(h.hotRoot, SHELL, PUB)?.version).toBe('0.2.1')
      undoBootAttempt(h.hotRoot, '0.2.1')
    }
    expect(readState(h.hotRoot)).toEqual({ active: '0.2.1', pending: null, bad: [], booting: null })
    expect(chooseBundle(h.hotRoot, SHELL, PUB)?.version).toBe('0.2.1')
  })

  it('a second launch while the first is still starting keeps the first one\'s attempt; its watchdog no longer misfires after it reported ready', async () => {
    const h = await installed()
    chooseBundle(h.hotRoot, SHELL, PUB)
    vi.useFakeTimers()
    const fallBack = vi.fn()
    watchBoot(h.hotRoot, '0.2.1', 90_000, fallBack)
    // 第一个实例还没报告就绪时第二个实例来了又走：第一个实例的那次还在
    chooseBundle(h.hotRoot, SHELL, PUB)
    undoBootAttempt(h.hotRoot, '0.2.1')
    expect(readState(h.hotRoot).booting).toEqual({ version: '0.2.1', attempts: 1 })
    h.make({ current: { code: '0.2.1', shell: '0.2.0', source: 'hot' } }).reportReady()
    // 报告就绪之后（90 秒内）又启动一次
    chooseBundle(h.hotRoot, SHELL, PUB)
    undoBootAttempt(h.hotRoot, '0.2.1')
    vi.advanceTimersByTime(120_000)
    expect(fallBack).not.toHaveBeenCalled()
    expect(readState(h.hotRoot)).toMatchObject({ active: '0.2.1', bad: [], booting: null })
  })

  it('a first instance that never reports ready is still rolled back after a second instance comes and goes', async () => {
    const h = await installed()
    chooseBundle(h.hotRoot, SHELL, PUB)
    vi.useFakeTimers()
    const fallBack = vi.fn()
    watchBoot(h.hotRoot, '0.2.1', 90_000, fallBack)
    chooseBundle(h.hotRoot, SHELL, PUB)
    undoBootAttempt(h.hotRoot, '0.2.1')
    vi.advanceTimersByTime(90_000)
    expect(fallBack).toHaveBeenCalledTimes(1)
    expect(readState(h.hotRoot)).toMatchObject({ active: null, pending: null, bad: ['0.2.1'], booting: null })
  })

  it('a version that reached a ready window is taken off the bad list (second launch while the first was on its last attempt)', async () => {
    const h = await installed()
    // 上一次真的启动没到界面就被关了：这次是最后一次机会
    chooseBundle(h.hotRoot, SHELL, PUB)
    expect(chooseBundle(h.hotRoot, SHELL, PUB)?.version).toBe('0.2.1')
    // 第一个实例还在启动时又启动了一次：启动器（改不了）直接把它记成坏版本，跑安装包自带的代码，拿不到锁退出
    expect(chooseBundle(h.hotRoot, SHELL, PUB)).toBeNull()
    expect(readState(h.hotRoot).bad).toEqual(['0.2.1'])
    // 第一个实例的界面显示出来了
    h.make({ current: { code: '0.2.1', shell: '0.2.0', source: 'hot' } }).reportReady()
    expect(readState(h.hotRoot)).toEqual({ active: '0.2.1', pending: null, bad: [], booting: null })
    expect(chooseBundle(h.hotRoot, SHELL, PUB)?.version).toBe('0.2.1')
  })

  it('reconfirm repairs what second instances changed, but only once this process has reported ready', async () => {
    const h = await installed()
    const updater = h.make({ current: { code: '0.2.1', shell: '0.2.0', source: 'hot' } })
    chooseBundle(h.hotRoot, SHELL, PUB)
    updater.reconfirm()
    // 还没报告就绪：不替自己确认（启动卡住了还要能退回）
    expect(readState(h.hotRoot).booting).toEqual({ version: '0.2.1', attempts: 1 })
    updater.reportReady()
    // 几个实例同时启动、互相覆盖：次数没退干净，甚至被记成坏版本
    chooseBundle(h.hotRoot, SHELL, PUB)
    chooseBundle(h.hotRoot, SHELL, PUB)
    expect(chooseBundle(h.hotRoot, SHELL, PUB)).toBeNull()
    expect(readState(h.hotRoot)).toMatchObject({ active: null, bad: ['0.2.1'] })
    updater.reconfirm()
    expect(readState(h.hotRoot)).toEqual({ active: '0.2.1', pending: null, bad: [], booting: null })
    expect(readdirSync(h.hotRoot).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('undoBootAttempt only touches its own version', async () => {
    const h = await installed()
    chooseBundle(h.hotRoot, SHELL, PUB)
    undoBootAttempt(h.hotRoot, '0.2.9')
    expect(readState(h.hotRoot).booting).toEqual({ version: '0.2.1', attempts: 1 })
    undoBootAttempt(join(h.hotRoot, 'missing'), '0.2.1')
    expect(readState(join(h.hotRoot, 'missing')).booting).toBeNull()
  })

  it('a failed check keeps an already downloaded version ready', async () => {
    const h = await installed()
    const updater = h.make()
    await updater.check()
    served.clear()
    expect(await updater.check()).toMatchObject({ status: 'ready', version: '0.2.1' })
  })

  it('confirmBoot without a hot version only clears the boot counter', async () => {
    const h = await installed()
    chooseBundle(h.hotRoot, SHELL, PUB)
    confirmBoot(h.hotRoot, null)
    expect(readState(h.hotRoot)).toMatchObject({ pending: '0.2.1', booting: null })
  })
})
