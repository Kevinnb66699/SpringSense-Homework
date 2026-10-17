import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGithubApi } from '../src/main/api/github'
import { createSettingsApi } from '../src/main/api/settings'
import { getDeepseekKey, getGithubToken } from '../src/main/core/context'
import { explainGitError, GitError, UserError } from '../src/main/core/errors'
import { detectSystemGit, findExecutable } from '../src/main/core/settings'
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

describe('github token', () => {
  const USER = { login: 'octo', id: 42, name: null, email: null }

  it('setToken trims, verifies, stores encrypted and fills an empty identity', async () => {
    const ff = userFetch(USER)
    const ctx = testContext(root, { fetch: ff.fetch })
    ctx.config.update((c) => {
      c.identity = { name: null, email: null }
    })
    const view = await createGithubApi(ctx).setToken('  ghp_good \n')
    expect(ff.auth).toEqual(['Bearer ghp_good'])
    expect(view.github).toEqual({ hasToken: true, login: 'octo', scopes: ['repo', 'read:org'], tokenSource: 'manual' })
    expect(view.identity).toEqual({ name: 'octo', email: '42+octo@users.noreply.github.com' })
    expect(getGithubToken(ctx)).toBe('ghp_good')
    expect(readFileSync(join(root, 'userData', 'config.json'), 'utf8')).not.toContain('ghp_good')
  })

  it('setToken keeps an existing identity and uses profile name/email when present', async () => {
    const ctx = testContext(root, { fetch: userFetch({ login: 'octo', id: 42, name: 'Octo Cat', email: 'octo@example.com' }).fetch })
    const before = ctx.config.get().identity
    const view = await createGithubApi(ctx).setToken('ghp_good')
    expect(view.identity).toEqual(before)

    ctx.config.update((c) => {
      c.identity = { name: null, email: null }
    })
    expect((await createGithubApi(ctx).setToken('ghp_good')).identity).toEqual({ name: 'Octo Cat', email: 'octo@example.com' })
  })

  it('invalid token is rejected and nothing is saved', async () => {
    const ctx = testContext(root, { fetch: userFetch(USER).fetch })
    await expect(createGithubApi(ctx).setToken('ghp_bad')).rejects.toThrow('Token 无效或已过期')
    await expect(createGithubApi(ctx).setToken('   ')).rejects.toBeInstanceOf(UserError)
    expect(ctx.config.get().github.tokenEnc).toBeNull()
  })

  it('clearToken removes token and account info', async () => {
    const ctx = testContext(root, { fetch: userFetch(USER).fetch })
    await createGithubApi(ctx).setToken('ghp_good')
    const view = await createGithubApi(ctx).clearToken()
    expect(view.github).toEqual({ hasToken: false, login: null, scopes: [], tokenSource: null })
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
    expect(view.ssh).toEqual({ mode: 'default', keyPath: null, publicKey: null })
    expect(view.deepseek).toEqual({ hasKey: false, model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com' })
    expect(view.reposRoot).toBe(join(root, 'userData', 'repos'))
  })

  it('setIdentity validates and saves', async () => {
    const api = createSettingsApi(testContext(root))
    await expect(api.setIdentity({ name: 'A', email: 'not-an-email' })).rejects.toThrow('邮箱格式不正确')
    await expect(api.setIdentity({ name: '  ', email: 'a@b.co' })).rejects.toBeInstanceOf(UserError)
    expect((await api.setIdentity({ name: ' 张三 ', email: ' zs@example.com ' })).identity).toEqual({ name: '张三', email: 'zs@example.com' })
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

describe('explainGitError', () => {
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
