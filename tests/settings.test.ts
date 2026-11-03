import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGithubApi } from '../src/main/api/github'
import { createSettingsApi } from '../src/main/api/settings'
import { getDeepseekKey, getGithubToken } from '../src/main/core/context'
import { explainGitError, GitError, UserError } from '../src/main/core/errors'
import { detectSystemGit, findExecutable, settingsView, systemGitHasConfig } from '../src/main/core/settings'
import { makeTempDir, removeDir, testContext } from './helpers/fixtures'

const posixOnly = process.platform !== 'win32'

function userFetch(user: Record<string, unknown>, scopes = 'repo, read:org'): { fetch: typeof fetch; auth: string[] } {
  const auth: string[] = []
  const fn = async (_input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const token = (init.headers as Record<string, string>).Authorization
    auth.push(token)
    if (token !== 'Bearer ghp_good' && token !== 'Bearer gho_from_gh') return new Response('{"message":"Bad credentials"}', { status: 401 })
    return new Response(JSON.stringify(user), { status: 200, headers: { 'x-oauth-scopes': scopes } })
  }
  return { fetch: fn as typeof fetch, auth }
}

function writeScript(dir: string, name: string, body: string): void {
  mkdirSync(dir, { recursive: true })
  const p = join(dir, name)
  writeFileSync(p, `#!/bin/sh\n${body}\n`)
  chmodSync(p, 0o755)
}

let root = ''
const originalPath = process.env.PATH

beforeEach(() => {
  root = makeTempDir('settings-')
})
afterEach(() => {
  process.env.PATH = originalPath
  removeDir(root)
})

/** 临时把 git 全局配置换成 content（不读开发者电脑上的 ~/.gitconfig） */
async function withGitConfig<T>(content: string, fn: () => Promise<T>): Promise<T> {
  const file = join(root, `gitconfig-${Math.random().toString(36).slice(2)}`)
  writeFileSync(file, content)
  const prev = process.env.GIT_CONFIG_GLOBAL
  process.env.GIT_CONFIG_GLOBAL = file
  try {
    return await fn()
  } finally {
    if (prev === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = prev
  }
}

describe('github token', () => {
  const USER = { login: 'octo', id: 42, name: null, email: null }

  it('setToken trims, verifies, stores encrypted and fills an empty identity', async () => {
    const ff = userFetch(USER)
    const ctx = testContext(root, { fetch: ff.fetch })
    ctx.config.update((c) => {
      c.identity = { name: null, email: null }
    })
    const view = await withGitConfig('', () => createGithubApi(ctx).setToken('  ghp_good \n'))
    expect(ff.auth).toEqual(['Bearer ghp_good'])
    expect(view.github).toEqual({ hasToken: true, tokenUnreadable: false, login: 'octo', scopes: ['repo', 'read:org'], tokenSource: 'manual' })
    expect(view.identity).toEqual({ name: 'octo', email: '42+octo@users.noreply.github.com', source: 'app' })
    expect(getGithubToken(ctx)).toBe('ghp_good')
    expect(readFileSync(join(root, 'userData', 'config.json'), 'utf8')).not.toContain('ghp_good')
  })

  it('setToken keeps an existing identity and uses profile name/email when present', async () => {
    const ctx = testContext(root, { fetch: userFetch({ login: 'octo', id: 42, name: 'Octo Cat', email: 'octo@example.com' }).fetch })
    const before = ctx.config.get().identity
    const view = await createGithubApi(ctx).setToken('ghp_good')
    expect(view.identity).toEqual({ ...before, source: 'app' })

    ctx.config.update((c) => {
      c.identity = { name: null, email: null }
    })
    expect((await withGitConfig('', () => createGithubApi(ctx).setToken('ghp_good'))).identity).toEqual({
      name: 'Octo Cat',
      email: 'octo@example.com',
      source: 'app'
    })
  })

  it('setToken keeps using the computer git identity when there is one', async () => {
    const ctx = testContext(root, { fetch: userFetch(USER).fetch })
    ctx.config.update((c) => {
      c.identity = { name: null, email: null }
    })
    const view = await withGitConfig('[user]\n\tname = 张三\n\temail = zs@example.com\n', () => createGithubApi(ctx).setToken('ghp_good'))
    expect(view.identity).toEqual({ name: '张三', email: 'zs@example.com', source: 'git' })
    expect(ctx.config.get().identity).toEqual({ name: null, email: null })
  })

  it('invalid token is rejected and nothing is saved', async () => {
    const ctx = testContext(root, { fetch: userFetch(USER).fetch })
    await expect(createGithubApi(ctx).setToken('ghp_bad')).rejects.toThrow('Token 无效或已过期')
    await expect(createGithubApi(ctx).setToken('   ')).rejects.toBeInstanceOf(UserError)
    expect(ctx.config.get().github.tokenEnc).toBeNull()
  })

  it('a saved token that can no longer be decrypted is reported, and saving it again fixes that', async () => {
    const ctx = testContext(root, { fetch: userFetch(USER).fetch })
    await withGitConfig('', () => createGithubApi(ctx).setToken('ghp_good'))
    // 装了新版本后钥匙串不让读：旧的密文解不开
    const old = ctx.config.get().github.tokenEnc
    const decrypt = ctx.secrets.decrypt
    ctx.secrets.decrypt = (s) => {
      if (s === old) throw new Error('keychain denied')
      return decrypt(s)
    }
    expect((await settingsView(ctx)).github).toMatchObject({ hasToken: false, tokenUnreadable: true, login: 'octo' })
    expect(getGithubToken(ctx)).toBeNull()
    // 重新导入（这次由新版本加密，读得出来）
    const view = await withGitConfig('', () => createGithubApi(ctx).setToken('gho_from_gh'))
    expect(view.github).toMatchObject({ hasToken: true, tokenUnreadable: false })
  })

  it('clearToken removes token and account info', async () => {
    const ctx = testContext(root, { fetch: userFetch(USER).fetch })
    await createGithubApi(ctx).setToken('ghp_good')
    const view = await createGithubApi(ctx).clearToken()
    expect(view.github).toEqual({ hasToken: false, tokenUnreadable: false, login: null, scopes: [], tokenSource: null })
    expect(getGithubToken(ctx)).toBeNull()
  })

  it.runIf(posixOnly)('importFromGh reads `gh auth token`', async () => {
    const bin = join(root, 'bin')
    writeScript(bin, 'gh', '[ "$1 $2 $3 $4" = "auth token --hostname github.com" ] && echo gho_from_gh && exit 0\nexit 2')
    process.env.PATH = `${bin}${delimiter}${originalPath}`
    const ctx = testContext(root, { fetch: userFetch(USER).fetch })
    const view = await createGithubApi(ctx).importFromGh()
    expect(view.github.tokenSource).toBe('gh')
    expect(getGithubToken(ctx)).toBe('gho_from_gh')
  })

  it.runIf(posixOnly)('importFromGh fails clearly when gh is not logged in', async () => {
    const bin = join(root, 'bin')
    writeScript(bin, 'gh', 'echo "no oauth token found for github.com" >&2\nexit 1')
    process.env.PATH = `${bin}${delimiter}${originalPath}`
    const ctx = testContext(root, { fetch: userFetch(USER).fetch })
    const err = await createGithubApi(ctx)
      .importFromGh()
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(UserError)
    expect((err as UserError).message).toBe('没有找到已登录的 GitHub CLI（gh）')
    expect((err as UserError).detail).toContain('no oauth token')
  })
})

describe('settings api', () => {
  it('get returns a full view', async () => {
    const ctx = testContext(root)
    const view = await createSettingsApi(ctx).get()
    expect(view.git.source).toBe('bundled')
    expect(view.git.bundledVersion).toMatch(/^\d+\.\d+/)
    expect(view.ssh).toEqual({ mode: 'default', keyPath: null, publicKey: null, verifiedLogin: null })
    expect(view.deepseek).toMatchObject({ hasKey: false, model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', providerId: 'official' })
    expect(view.reposRoot).toBe(join(root, 'userData', 'repos'))
  })

  it('setIdentity validates and saves', async () => {
    const api = createSettingsApi(testContext(root))
    await expect(api.setIdentity({ name: 'A', email: 'not-an-email' })).rejects.toThrow('邮箱格式不正确')
    await expect(api.setIdentity({ name: '  ', email: 'a@b.co' })).rejects.toBeInstanceOf(UserError)
    expect((await api.setIdentity({ name: ' 张三 ', email: ' zs@example.com ' })).identity).toEqual({ name: '张三', email: 'zs@example.com', source: 'app' })
  })

  it('setDeepseek: string saves encrypted, undefined/empty keeps, null clears', async () => {
    const ctx = testContext(root)
    const api = createSettingsApi(ctx)
    let view = await api.setDeepseek({ apiKey: ' sk-123 ' })
    expect(view.deepseek.hasKey).toBe(true)
    expect(getDeepseekKey(ctx)).toBe('sk-123')
    expect(readFileSync(join(root, 'userData', 'config.json'), 'utf8')).not.toContain('sk-123')
    expect(ctx.events).toContainEqual({ type: 'assignments-changed' })

    view = await api.setDeepseek({ model: ' deepseek-reasoner ' })
    expect(view.deepseek).toMatchObject({ hasKey: true, model: 'deepseek-reasoner' })
    view = await api.setDeepseek({ apiKey: '' })
    expect(view.deepseek.hasKey).toBe(true)
    await expect(api.setDeepseek({ model: ' ' })).rejects.toThrow('模型名称不能为空')

    const emitted = ctx.events.length
    view = await api.setDeepseek({ apiKey: null })
    expect(view.deepseek.hasKey).toBe(false)
    expect(ctx.config.get().deepseek.apiKeyEnc).toBeNull()
    expect(ctx.events.slice(emitted)).toEqual([{ type: 'assignments-changed' }])
  })

  it('setGitSource switches between bundled and detected system git', async () => {
    const ctx = testContext(root)
    const api = createSettingsApi(ctx)
    const sys = await detectSystemGit(true)
    if (sys.path) {
      const view = await api.setGitSource('system')
      expect(view.git).toMatchObject({ source: 'system', systemPath: sys.path, systemVersion: sys.version })
      expect(ctx.config.get().git).toEqual({ source: 'system', systemPath: sys.path })
      expect(await ctx.git.version()).toBe(sys.version)
    } else {
      await expect(api.setGitSource('system')).rejects.toThrow('没有检测到系统 git，请先安装')
    }
    expect((await api.setGitSource('bundled')).git.source).toBe('bundled')
  })
})

describe('commit identity', () => {
  it('falls back to the computer git config when not set in the app', async () => {
    const ctx = testContext(root)
    ctx.config.update((c) => {
      c.identity = { name: null, email: null }
    })
    await withGitConfig('[user]\n\tname = 张三\n\temail = zs@example.com\n', async () => {
      expect((await settingsView(ctx)).identity).toEqual({ name: '张三', email: 'zs@example.com', source: 'git' })
    })
    // include 的文件里设置的身份 git 提交时也会用
    writeFileSync(join(root, 'included'), '[user]\n\tname = 王五\n\temail = ww@example.com\n')
    await withGitConfig(`[include]\n\tpath = ${join(root, 'included')}\n`, async () => {
      expect((await settingsView(ctx)).identity).toEqual({ name: '王五', email: 'ww@example.com', source: 'git' })
    })
    await withGitConfig('', async () => {
      expect((await settingsView(ctx)).identity).toEqual({ name: null, email: null, source: null })
      await createSettingsApi(ctx).setIdentity({ name: '李四', email: 'ls@example.com' })
      expect((await settingsView(ctx)).identity).toEqual({ name: '李四', email: 'ls@example.com', source: 'app' })
    })
  })
})

describe.runIf(posixOnly)('findExecutable', () => {
  it('searches PATH and ignores non-executable files', async () => {
    const bin = join(root, 'bin')
    writeScript(bin, 'my-tool', 'exit 0')
    writeFileSync(join(bin, 'not-exec'), 'x')
    process.env.PATH = `${bin}${delimiter}${originalPath}`
    expect(await findExecutable('my-tool')).toBe(join(bin, 'my-tool'))
    expect(await findExecutable('not-exec')).toBeNull()
    expect(await findExecutable('surely-not-a-real-command-xyz')).toBeNull()
  })

  it.runIf(process.platform === 'darwin')('falls back to well-known dirs when PATH is minimal', async () => {
    process.env.PATH = join(root, 'empty')
    expect(await findExecutable('ssh-keygen')).toBe('/usr/bin/ssh-keygen')
  })
})

describe.runIf(posixOnly)('systemGitHasConfig', () => {
  it('问的是电脑上装的 git（它的系统配置内置的 git 读不到）：设过为 true，没设过、没装 git 为 false', async () => {
    const bin = join(root, 'bin')
    // 假的「电脑上的 git」：它的配置里设了 pull.rebase
    writeScript(bin, 'git', 'case "$*" in "--version") echo "git version 2.99.0" ;; "config --get pull.rebase") echo true ;; *) exit 1 ;; esac')
    process.env.PATH = `${bin}${delimiter}${originalPath}`
    try {
      expect((await detectSystemGit(true)).path).toBe(join(bin, 'git'))
      expect(await systemGitHasConfig(root, 'pull.rebase')).toBe(true)
      expect(await systemGitHasConfig(root, 'pull.ff')).toBe(false)
      process.env.PATH = join(root, 'empty')
      if (!(await detectSystemGit(true)).path) expect(await systemGitHasConfig(root, 'pull.rebase')).toBe(false)
    } finally {
      process.env.PATH = originalPath
      await detectSystemGit(true)
    }
  })
})

describe('explainGitError', () => {
  it('SSH connection failures get a readable message instead of the last line of git output', () => {
    const out = 'Connection closed by 140.82.112.4 port 22\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.'
    expect(explainGitError(out)).toMatch(/^SSH 连接 GitHub 时连接被中断了/)
    expect(explainGitError('ERROR: Repository not found.\nfatal: Could not read from remote repository.')).toBe('仓库不存在，或当前账号没有访问权限')
    // 密钥属于别的账号：说清楚是谁，而不是让人重试
    expect(explainGitError('ERROR: Permission to me/repo.git denied to old-account.\nfatal: Could not read from remote repository.')).toContain('「old-account」')
    expect(explainGitError('ERROR: Permission to me/repo.git denied to deploy key\nfatal: Could not read from remote repository.')).toContain('「deploy key」')
  })

  it.each([
    ['remote: Repository not found.\nfatal: repository \'https://github.com/a/b.git/\' not found', '仓库不存在'],
    ["fatal: 'upstream' does not appear to be a git repository", '仓库不存在'],
    ["remote: Permission to a/b.git denied to x.\nfatal: unable to access 'https://github.com/a/b.git/': The requested URL returned error: 403", '没有权限'],
    ["fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com", '网络连接失败'],
    ['*** Please tell me who you are.', '提交身份'],
    ['git@github.com: Permission denied (publickey).', 'SSH 认证失败'],
    ['error: RPC failed; curl 28 Operation too slow. Less than 1000 bytes/sec transferred the last 60 seconds\nfatal: early EOF', '网络超时'],
    ['ssh: connect to host github.com port 22: Operation timed out\nfatal: Could not read from remote repository.', '网络超时'],
    ['Timeout, server github.com not responding.\nfatal: the remote end hung up unexpectedly', '网络超时'],
    ['fatal: timed out after 900s, killed by SpringSense Homework', '网络超时']
  ])('%s', (output, expected) => {
    expect(explainGitError(output)).toContain(expected)
  })

  it('does not treat unrelated "not found" output as a missing repository', () => {
    expect(explainGitError("error: pathspec 'x' did not match any file(s) known to git\nfatal: path not found")).toBeNull()
  })
})

describe('GitError.detail', () => {
  it('--progress 用回车刷新的进度只留最后一次（和终端里看到的一样），\\r\\n 换行也照常', () => {
    const output =
      'Counting objects:  50% (1/2)\rCounting objects: 100% (2/2)\rCounting objects: 100% (2/2), done.\n' +
      'remote: E2E hook: push declined        \r\n' +
      ' ! [remote rejected] HEAD -> main (pre-receive hook declined)\n'
    const err = new GitError(['push', 'origin', 'HEAD:refs/heads/main'], 1, output)
    expect(err.detail).toBe(
      '$ git push origin HEAD:refs/heads/main\n' +
        'Counting objects: 100% (2/2), done.\n' +
        'remote: E2E hook: push declined        \n' +
        ' ! [remote rejected] HEAD -> main (pre-receive hook declined)'
    )
    // 原始输出不变（用来判断错误类型）
    expect(err.output).toBe(output)
  })
})
