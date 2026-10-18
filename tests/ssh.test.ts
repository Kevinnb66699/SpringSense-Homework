import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSshApi } from '../src/main/api/ssh'
import { UserError } from '../src/main/core/errors'
import { GITHUB_HOST_KEYS } from '../src/main/core/gitRunner'
import { settingsView } from '../src/main/core/settings'
import { listSshKeys, parseSshTestOutput, verifySshInBackground } from '../src/main/core/ssh'
import { makeTempDir, removeDir, testContext } from './helpers/fixtures'

const posixOnly = process.platform !== 'win32'

let root = ''
const originalPath = process.env.PATH

beforeEach(() => {
  root = makeTempDir('ssh-')
})
afterEach(() => {
  process.env.PATH = originalPath
  removeDir(root)
})

function writeKeyPair(dir: string, name: string, pub: string | null, priv = true): string {
  mkdirSync(dir, { recursive: true })
  const p = join(dir, name)
  if (priv) writeFileSync(p, '-----BEGIN OPENSSH PRIVATE KEY-----\nfake\n-----END OPENSSH PRIVATE KEY-----\n')
  if (pub !== null) writeFileSync(`${p}.pub`, pub)
  return p
}

describe('listSshKeys', () => {
  it('lists ~/.ssh pairs with a private key plus the app key', async () => {
    const ctx = testContext(root)
    const dotSsh = join(ctx.paths.home, '.ssh')
    const ed = writeKeyPair(dotSsh, 'id_ed25519', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIabc kevin@mac\n')
    const rsa = writeKeyPair(dotSsh, 'id_rsa', 'ssh-rsa AAAAB3NzaC1yc2E with spaces in comment')
    writeKeyPair(dotSsh, 'orphan', 'ssh-ed25519 AAAA orphan', false) // 没有私钥
    writeKeyPair(dotSsh, 'broken', 'garbage') // 格式不对
    writeFileSync(join(dotSsh, 'known_hosts'), 'github.com ssh-ed25519 AAAA\n')
    writeFileSync(join(dotSsh, 'config'), 'Host *\n')
    const app = writeKeyPair(ctx.paths.ssh, 'id_ed25519', 'ssh-ed25519 AAAAapp springsense-homework@test\n')

    expect(await listSshKeys(ctx)).toEqual([
      { privatePath: ed, publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIabc kevin@mac', type: 'ssh-ed25519', comment: 'kevin@mac' },
      { privatePath: rsa, publicKey: 'ssh-rsa AAAAB3NzaC1yc2E with spaces in comment', type: 'ssh-rsa', comment: 'with spaces in comment' },
      { privatePath: app, publicKey: 'ssh-ed25519 AAAAapp springsense-homework@test', type: 'ssh-ed25519', comment: 'springsense-homework@test' }
    ])
  })

  it('returns [] without ~/.ssh', async () => {
    expect(await listSshKeys(testContext(root))).toEqual([])
  })
})

describe('ssh api', () => {
  it('generateKey runs ssh-keygen once and reuses the key afterwards', async () => {
    const ctx = testContext(root)
    const api = createSshApi(ctx)
    const view = await api.generateKey()
    const keyPath = join(ctx.paths.ssh, 'id_ed25519')
    expect(view.ssh.mode).toBe('generated')
    expect(view.ssh.keyPath).toBe(keyPath)
    expect(view.ssh.publicKey).toMatch(new RegExp(`^ssh-ed25519 \\S+ springsense-homework@${hostname().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))
    expect(existsSync(keyPath)).toBe(true)

    const priv = readFileSync(keyPath, 'utf8')
    ctx.config.update((c) => {
      c.ssh = { mode: 'default', keyPath: null }
    })
    const again = await api.generateKey()
    expect(readFileSync(keyPath, 'utf8')).toBe(priv)
    expect(again.ssh).toEqual(view.ssh)
    expect((await api.listKeys()).map((k) => k.privatePath)).toEqual([keyPath])
  })

  it('useKey switches between default, existing and the app key', async () => {
    const ctx = testContext(root)
    const api = createSshApi(ctx)
    const existing = writeKeyPair(join(ctx.paths.home, '.ssh'), 'id_ed25519', 'ssh-ed25519 AAAA me@mac\n')
    const app = writeKeyPair(ctx.paths.ssh, 'id_ed25519', 'ssh-ed25519 BBBB app\n')

    let view = await api.useKey(existing)
    expect(view.ssh).toEqual({ mode: 'existing', keyPath: existing, publicKey: 'ssh-ed25519 AAAA me@mac', verifiedLogin: null })
    view = await api.useKey(app)
    expect(view.ssh.mode).toBe('generated')
    view = await api.useKey(null)
    expect(view.ssh).toEqual({ mode: 'default', keyPath: null, publicKey: null, verifiedLogin: null })
    await expect(api.useKey(join(root, 'nope'))).rejects.toThrow('找不到这个密钥文件')
  })

  it('useKey only accepts keys that listKeys returns (or the app key)', async () => {
    const ctx = testContext(root)
    const api = createSshApi(ctx)
    // 存在但不在列表里的文件：仓库里的文件、~/.ssh 里没有 .pub 的文件
    const elsewhere = writeKeyPair(join(root, 'repo', '$(touch PWNED)'), 'key', 'ssh-ed25519 AAAA x\n')
    const noPub = writeKeyPair(join(ctx.paths.home, '.ssh'), 'config', null)
    for (const p of [elsewhere, noPub]) {
      const err = await api.useKey(p).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(UserError)
    }
    expect(ctx.config.get().ssh).toEqual({ mode: 'default', keyPath: null })
    // 应用专用密钥即使 .pub 丢了也可以选
    const app = writeKeyPair(ctx.paths.ssh, 'id_ed25519', null)
    expect((await api.useKey(app)).ssh.mode).toBe('generated')
  })

  it('uploadKey requires a key, then posts the public key with a host title', async () => {
    const calls: { url: string; body: unknown }[] = []
    const fakeFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(input), body: JSON.parse(String(init.body)) })
      return new Response('{}', { status: 201 })
    }) as typeof fetch
    const ctx = testContext(root, { fetch: fakeFetch })
    const api = createSshApi(ctx)
    const err = await api.uploadKey().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(UserError)
    expect((err as UserError).message).toBe('请先选择或生成 SSH 密钥')

    ctx.config.update((c) => {
      c.github.tokenEnc = ctx.secrets.encrypt('ghp_x')
    })
    await api.useKey(writeKeyPair(join(ctx.paths.home, '.ssh'), 'id_ed25519', 'ssh-ed25519 AAAA me@mac\n'))
    expect((await api.uploadKey()).ok).toBe(true)
    expect(calls).toEqual([
      { url: 'https://api.github.com/user/keys', body: { title: `SpringSense Homework (${hostname()})`, key: 'ssh-ed25519 AAAA me@mac' } }
    ])
  })

  it.runIf(posixOnly)('test spawns ssh with the selected key against git@github.com (fake ssh, no network)', async () => {
    const bin = join(root, 'bin')
    const argsFile = join(root, 'ssh-args.txt')
    mkdirSync(bin, { recursive: true })
    const ctx = testContext(root)
    const knownHosts = join(ctx.paths.ssh, 'known_hosts')
    const khAtSpawn = join(root, 'kh-at-spawn.txt')
    writeFileSync(
      join(bin, 'ssh'),
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\ncp '${knownHosts}' '${khAtSpawn}'\necho "Hi tester! You've successfully authenticated, but GitHub does not provide shell access." >&2\nexit 1\n`
    )
    chmodSync(join(bin, 'ssh'), 0o755)
    process.env.PATH = `${bin}${delimiter}${originalPath}`

    const api = createSshApi(ctx)
    const key = writeKeyPair(join(ctx.paths.home, '.ssh'), 'id_ed25519', 'ssh-ed25519 AAAA me@mac\n')
    await api.useKey(key)
    expect(await api.test()).toEqual({ ok: true, message: '✓ 已以 tester 身份连接 GitHub' })
    const args = readFileSync(argsFile, 'utf8').trim().split('\n')
    expect(args.slice(-2)).toEqual(['-T', 'git@github.com'])
    expect(args).toContain('BatchMode=yes')
    expect(args).toContain(`UserKnownHostsFile="${knownHosts}" "~/.ssh/known_hosts"`)
    expect(args).toContain('ConnectTimeout=20')
    expect(args[args.indexOf('-i') + 1]).toBe(key)
    // ssh 启动时应用 known_hosts 里已经有 GitHub 官方公钥
    expect(readFileSync(khAtSpawn, 'utf8')).toBe(GITHUB_HOST_KEYS.join('\n') + '\n')
  })
})

describe.runIf(posixOnly)('SSH counts as connected once a test passes', () => {
  const OK = `echo "Hi tester! You've successfully authenticated, but GitHub does not provide shell access." >&2\nexit 1`
  function fakeSsh(body: string): string {
    const bin = join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    const count = join(root, 'ssh-count')
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\necho x >> '${count}'\n${body}\n`)
    chmodSync(join(bin, 'ssh'), 0o755)
    process.env.PATH = `${bin}${delimiter}${originalPath}`
    return count
  }

  it('a passing test records the login; network errors keep it; a rejected key or a new key clears it', async () => {
    const ctx = testContext(root)
    const api = createSshApi(ctx)
    const k1 = writeKeyPair(join(ctx.paths.home, '.ssh'), 'id_ed25519', 'ssh-ed25519 AAAA me@mac\n')
    const k2 = writeKeyPair(join(ctx.paths.home, '.ssh'), 'id_other', 'ssh-ed25519 BBBB me@mac\n')
    await api.useKey(k1)
    expect((await settingsView(ctx)).ssh.verifiedLogin).toBeNull()

    fakeSsh(OK)
    expect((await api.test()).ok).toBe(true)
    expect((await settingsView(ctx)).ssh.verifiedLogin).toBe('tester')
    expect(ctx.events).toContainEqual({ type: 'settings-changed' })

    fakeSsh('echo "ssh: connect to host github.com port 22: Operation timed out" >&2\nexit 255')
    expect((await api.test()).ok).toBe(false)
    expect((await settingsView(ctx)).ssh.verifiedLogin).toBe('tester')

    fakeSsh('echo "git@github.com: Permission denied (publickey)." >&2\nexit 255')
    expect((await api.test()).ok).toBe(false)
    expect((await settingsView(ctx)).ssh.verifiedLogin).toBeNull()

    fakeSsh(OK)
    await api.test()
    await api.useKey(k1) // 同一把密钥：不清
    expect((await settingsView(ctx)).ssh.verifiedLogin).toBe('tester')
    await api.useKey(k2) // 换了密钥：要重新测
    expect((await settingsView(ctx)).ssh.verifiedLogin).toBeNull()
  })

  it('background check runs only when SSH is in use and not yet verified', async () => {
    const ctx = testContext(root)
    const count = fakeSsh(OK)
    await verifySshInBackground(ctx) // 默认模式、没有 SSH 课程：不测
    expect(existsSync(count)).toBe(false)
    await createSshApi(ctx).useKey(writeKeyPair(join(ctx.paths.home, '.ssh'), 'id_ed25519', 'ssh-ed25519 AAAA me@mac\n'))
    await verifySshInBackground(ctx)
    expect((await settingsView(ctx)).ssh.verifiedLogin).toBe('tester')
    await verifySshInBackground(ctx) // 这次运行已经测通：不再测
    expect(readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(1)

    // 下次启动（新的 ctx）再测一次：密钥已经从 GitHub 删掉了 → 不再算已连接
    const next = testContext(root)
    fakeSsh('echo "git@github.com: Permission denied (publickey)." >&2\nexit 255')
    await verifySshInBackground(next)
    expect((await settingsView(next)).ssh.verifiedLogin).toBeNull()
    expect(readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(2)
  })

  it('a deploy key (GitHub answers "Hi owner/repo!") does not count as a connected account', async () => {
    const ctx = testContext(root)
    fakeSsh(`echo "Hi me/homework! You've successfully authenticated, but GitHub does not provide shell access." >&2\nexit 1`)
    const api = createSshApi(ctx)
    await api.useKey(writeKeyPair(join(ctx.paths.home, '.ssh'), 'id_ed25519', 'ssh-ed25519 AAAA me@mac\n'))
    expect((await api.test()).ok).toBe(true)
    expect((await settingsView(ctx)).ssh.verifiedLogin).toBeNull()
  })
})

describe('parseSshTestOutput', () => {
  it('success with login', () => {
    const out =
      "Warning: Permanently added 'github.com' (ED25519) to the list of known hosts.\r\nHi Kevinnb66699! You've successfully authenticated, but GitHub does not provide shell access.\n"
    expect(parseSshTestOutput(out)).toEqual({ ok: true, message: '✓ 已以 Kevinnb66699 身份连接 GitHub', login: 'Kevinnb66699' })
  })

  it('permission denied', () => {
    expect(parseSshTestOutput('git@github.com: Permission denied (publickey).\n')).toEqual({
      ok: false,
      message: 'GitHub 不认这把密钥，请先把公钥添加到 GitHub'
    })
  })

  it('timeout', () => {
    expect(parseSshTestOutput('', true)).toEqual({ ok: false, message: '连接 GitHub 超时，请检查网络' })
  })

  it('other output is summarized without known-hosts noise', () => {
    const r = parseSshTestOutput(
      "Warning: Permanently added 'github.com' (ED25519) to the list of known hosts.\nssh: Could not resolve hostname github.com: nodename nor servname provided, or not known\n"
    )
    expect(r).toEqual({ ok: false, message: 'SSH 连接失败：ssh: Could not resolve hostname github.com: nodename nor servname provided, or not known' })
    expect(parseSshTestOutput('')).toEqual({ ok: false, message: 'SSH 连接失败' })
  })
})
