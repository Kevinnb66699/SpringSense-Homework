import { afterEach, describe, expect, it } from 'vitest'
import { UserError } from '../src/main/core/errors'
import { getAuthenticatedUser, getRepo, uploadSshKey } from '../src/main/core/githubApi'
import { makeTempDir, removeDir, testContext } from './helpers/fixtures'

interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
  hasSignal: boolean
}

/** 假 fetch：记录请求，按 handler 返回响应 */
function fakeFetch(handler: (url: string, method: string) => Response | Promise<Response>): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = []
  const fn = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = String(input)
    const method = init.method ?? 'GET'
    calls.push({
      url,
      method,
      headers: { ...(init.headers as Record<string, string>) },
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      hasSignal: init.signal instanceof AbortSignal
    })
    return handler(url, method)
  }
  return { fetch: fn as typeof fetch, calls }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

const USER = { login: 'octo', id: 42, name: 'Octo Cat', email: null }

describe('githubApi', () => {
  let root = ''
  afterEach(() => removeDir(root))

  function setup(handler: (url: string, method: string) => Response | Promise<Response>, savedToken: string | null = null) {
    root = makeTempDir('gh-api-')
    const ff = fakeFetch(handler)
    const ctx = testContext(root, { fetch: ff.fetch })
    if (savedToken) {
      ctx.config.update((c) => {
        c.github.tokenEnc = ctx.secrets.encrypt(savedToken)
      })
    }
    return { ctx, calls: ff.calls }
  }

  it('getAuthenticatedUser sends the documented headers and parses scopes', async () => {
    const { ctx, calls } = setup(() => json(200, USER, { 'x-oauth-scopes': 'repo, read:org,  admin:public_key' }))
    const user = await getAuthenticatedUser(ctx, 'ghp_abc')
    expect(user).toEqual({ login: 'octo', id: 42, name: 'Octo Cat', email: null, scopes: ['repo', 'read:org', 'admin:public_key'] })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.github.com/user')
    expect(calls[0].method).toBe('GET')
    expect(calls[0].headers).toMatchObject({
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'SpringSense-Homework',
      Authorization: 'Bearer ghp_abc'
    })
    expect(calls[0].hasSignal).toBe(true)
  })

  it('fine-grained tokens have no scopes header', async () => {
    const { ctx } = setup(() => json(200, USER))
    expect((await getAuthenticatedUser(ctx, 'github_pat_x')).scopes).toEqual([])
  })

  it('401 means an invalid token', async () => {
    const { ctx } = setup(() => json(401, { message: 'Bad credentials' }))
    const err = await getAuthenticatedUser(ctx, 'bad').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(UserError)
    expect((err as UserError).message).toBe('Token 无效或已过期')
  })

  it('other HTTP failures and network errors become UserError', async () => {
    const { ctx } = setup(() => json(500, { message: 'boom' }))
    await expect(getAuthenticatedUser(ctx, 't')).rejects.toThrow('GitHub 请求失败（500）')

    const offline = testContext(root, {
      fetch: (async () => {
        throw new TypeError('fetch failed')
      }) as typeof fetch
    })
    const err = await getAuthenticatedUser(offline, 't').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(UserError)
    expect((err as UserError).message).toContain('无法连接 GitHub')
    expect((err as UserError).detail).toBe('fetch failed')
  })

  it('rate limit is explained', async () => {
    const { ctx } = setup(() => json(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' }))
    await expect(getRepo(ctx, 'a', 'b')).rejects.toThrow('请求次数已达上限')
  })

  it('getRepo uses the saved token and maps fork parent', async () => {
    const { ctx, calls } = setup(
      () =>
        json(200, {
          name: '2026-PHY1',
          owner: { login: 'Kevinnb66699' },
          private: true,
          fork: true,
          default_branch: 'main',
          parent: { name: '2026-PHY1', owner: { login: 'SpringSense-Innovation-Institute' }, default_branch: 'master' }
        }),
      'ghp_saved'
    )
    const repo = await getRepo(ctx, 'Kevinnb66699', '2026-PHY1')
    expect(repo).toEqual({
      owner: 'Kevinnb66699',
      repo: '2026-PHY1',
      private: true,
      fork: true,
      defaultBranch: 'main',
      parent: { owner: 'SpringSense-Innovation-Institute', repo: '2026-PHY1', defaultBranch: 'master' }
    })
    expect(calls[0].url).toBe('https://api.github.com/repos/Kevinnb66699/2026-PHY1')
    expect(calls[0].headers.Authorization).toBe('Bearer ghp_saved')
  })

  it('githubApiBase：所有请求都发到指定地址（E2E 离线用的本地桩），去掉结尾的 /', async () => {
    root = makeTempDir()
    const { fetch, calls } = fakeFetch(() => json(200, { ...USER, name: 'r', owner: { login: 'o' }, private: false, fork: false, default_branch: 'main' }))
    const ctx = testContext(root, { fetch, githubApiBase: 'http://127.0.0.1:4010/' })
    expect((await getRepo(ctx, 'o', 'r'))?.fork).toBe(false)
    expect((await getAuthenticatedUser(ctx, 'ghp_x')).login).toBe('octo')
    expect(calls.map((c) => c.url)).toEqual(['http://127.0.0.1:4010/repos/o/r', 'http://127.0.0.1:4010/user'])
  })

  it('getRepo works without a token and returns null on 404', async () => {
    const { ctx, calls } = setup((url) =>
      url.endsWith('/missing')
        ? json(404, { message: 'Not Found' })
        : json(200, { name: 'r', owner: { login: 'o' }, private: false, fork: false, default_branch: 'main' })
    )
    expect((await getRepo(ctx, 'o', 'r'))?.parent).toBeNull()
    expect(calls[0].headers.Authorization).toBeUndefined()
    expect(await getRepo(ctx, 'o', 'missing')).toBeNull()
  })

  describe('uploadSshKey', () => {
    const KEY = 'ssh-ed25519 AAAAC3Nza test@host'

    it('201 → ok, posts title and key', async () => {
      const { ctx, calls } = setup(() => json(201, { id: 1 }), 'ghp_saved')
      const r = await uploadSshKey(ctx, 'SpringSense Homework (mac)', KEY)
      expect(r.ok).toBe(true)
      expect(calls[0]).toMatchObject({ url: 'https://api.github.com/user/keys', method: 'POST', body: { title: 'SpringSense Homework (mac)', key: KEY } })
      expect(calls[0].headers['Content-Type']).toBe('application/json')
    })

    it('422 already in use → ok', async () => {
      const { ctx } = setup(
        () => json(422, { message: 'Validation Failed', errors: [{ resource: 'PublicKey', field: 'key', message: 'key is already in use' }] }),
        'ghp_saved'
      )
      expect(await uploadSshKey(ctx, 't', KEY)).toEqual({ ok: true, message: '这把公钥已经添加到 GitHub 了' })
    })

    it.each([403, 404])('%i → missing admin:public_key hint', async (status) => {
      const { ctx } = setup(() => json(status, { message: 'Not Found' }), 'ghp_saved')
      const r = await uploadSshKey(ctx, 't', KEY)
      expect(r.ok).toBe(false)
      expect(r.message).toContain('admin:public_key')
      expect(r.settingsUrl).toBe('https://github.com/settings/ssh/new')
    })

    it('other 422 → not ok with manual hint', async () => {
      const { ctx } = setup(() => json(422, { message: 'Validation Failed', errors: [{ message: 'key is invalid' }] }), 'ghp_saved')
      const r = await uploadSshKey(ctx, 't', KEY)
      expect(r.ok).toBe(false)
      expect(r.settingsUrl).toBe('https://github.com/settings/ssh/new')
    })

    it('no token → manual hint without any request', async () => {
      const { ctx, calls } = setup(() => json(201, {}))
      const r = await uploadSshKey(ctx, 't', KEY)
      expect(r.ok).toBe(false)
      expect(r.settingsUrl).toBe('https://github.com/settings/ssh/new')
      expect(calls).toHaveLength(0)
      expect(r.message).toContain('还没有设置 GitHub Token')
    })

    it('a saved token that cannot be read → says to re-import it, without any request', async () => {
      const { ctx, calls } = setup(() => json(201, {}), 'ghp_saved')
      ctx.secrets.decrypt = () => {
        throw new Error('keychain denied')
      }
      const r = await uploadSshKey(ctx, 't', KEY)
      expect(r).toMatchObject({ ok: false, settingsUrl: 'https://github.com/settings/ssh/new' })
      expect(r.message).toContain('读不出来')
      expect(calls).toHaveLength(0)
    })
  })
})
