// 同学的提交情况：fork 列表 + 和课程库的比较 → 每个作业文件夹谁有改动；缓存、限流、并发；只读查看同学的文件。
// GitHub 由假的 fetch 扮演，不访问网络。
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Course } from '@shared/types'
import { toClassmateFileUrl } from '@shared/fileUrl'
import {
  CLASSMATES_TTL_MS,
  cancelClassmateFile,
  classmateFolder,
  classmatesOverview,
  foldersTouched,
  prepareClassmateFile,
  rateLimitedUntil,
  readClassmateFile,
  refreshClassmates,
  secondaryLimited,
  serveClassmateFile
} from '../src/main/core/classmates'
import { UserError } from '../src/main/core/errors'
import { makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const TOKEN = 'ghp_classmates_secret'

const COURSE: Course = {
  id: 'me__2026-PHY1',
  name: '物理 I',
  originUrl: 'https://github.com/me/2026-PHY1.git',
  protocol: 'https',
  owner: 'me',
  repo: '2026-PHY1',
  upstreamUrl: 'https://github.com/teacher-org/2026-PHY1.git',
  upstreamSource: 'auto',
  branch: 'main',
  upstreamBranch: 'main',
  localPath: '/nonexistent/me__2026-PHY1',
  addedAt: '2026-09-20T00:00:00.000Z'
}

interface Fork {
  login: string
  repo?: string
  branch?: string
  pushedAt?: string
  /** compare 返回的文件；null = 404 */
  files: { filename: string; previous_filename?: string }[] | null
  /** compare 返回的合并基础（默认 base0） */
  base?: string
}

interface Call {
  method: string
  path: string
  auth: string | undefined
  accept: string | undefined
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

type Files = Map<string, Buffer | string>

const hash = (v: Buffer | string): string => createHash('sha1').update(v).digest('hex')
/** 假的 tree sha：带着文件夹路径（好找回是哪个文件夹），里面的内容不同 sha 就不同 */
const treeSha = (repo: Files, dir: string): string =>
  `tree:${dir}:${hash(
    [...repo]
      .filter(([k]) => k.startsWith(`${dir}/`))
      .map(([k, v]) => `${k}\0${hash(v)}`)
      .join('\n')
  ).slice(0, 12)}`
/** dir（'' = 根目录）下一层的文件和文件夹 */
function children(repo: Files, dir: string): { path: string; dir: boolean; size: number; sha: string }[] {
  const prefix = dir ? `${dir}/` : ''
  const out = new Map<string, { path: string; dir: boolean; size: number; sha: string }>()
  for (const [k, v] of repo) {
    if (!k.startsWith(prefix)) continue
    const rest = k.slice(prefix.length)
    const slash = rest.indexOf('/')
    const path = prefix + (slash < 0 ? rest : rest.slice(0, slash))
    out.set(path, slash < 0 ? { path, dir: false, size: v.length, sha: hash(v) } : { path, dir: true, size: 0, sha: treeSha(repo, path) })
  }
  return [...out.values()]
}

/** 假的 GitHub：课程库 teacher-org/2026-PHY1 的 fork 列表、compare，同学仓库（和课程库，login 为 teacher-org）的 contents / trees */
function fakeGithub() {
  const gh = {
    forks: [] as Fork[],
    /** 同学仓库里的文件：login → 路径 → 内容 */
    files: new Map<string, Files>(),
    /** 让某个请求返回指定响应（按路径前缀匹配）；可以返回一直不结束的 Promise（等 signal 中断） */
    override: null as null | ((path: string, signal?: AbortSignal) => Response | Promise<Response> | null),
    calls: [] as Call[],
    inFlight: 0,
    maxInFlight: 0
  }
  const handle = (path: string, accept: string | undefined, signal?: AbortSignal): Response | Promise<Response> => {
    const o = gh.override?.(path, signal)
    if (o) return o
    const url = new URL(path, 'http://x')
    let m = /^\/repos\/teacher-org\/2026-PHY1\/forks$/.exec(url.pathname)
    if (m) {
      const per = Number(url.searchParams.get('per_page'))
      const page = Number(url.searchParams.get('page'))
      const slice = gh.forks.slice((page - 1) * per, page * per)
      return json(
        200,
        slice.map((f) => ({
          name: f.repo ?? '2026-PHY1',
          owner: { login: f.login },
          default_branch: f.branch ?? 'main',
          pushed_at: f.pushedAt ?? '2026-10-01T00:00:00Z'
        }))
      )
    }
    m = /^\/repos\/teacher-org\/2026-PHY1\/compare\/main\.\.\.([^:]+):([^:]+):(.+)$/.exec(url.pathname)
    if (m) {
      const fork = gh.forks.find((f) => f.login === decodeURIComponent(m![1]))
      if (!fork?.files) return json(404, { message: 'Not Found' })
      return json(200, { ahead_by: fork.files.length, commits: [{}], merge_base_commit: { sha: fork.base ?? 'base0' }, files: fork.files })
    }
    m = /^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/.exec(url.pathname)
    if (m) {
      const repo = gh.files.get(decodeURIComponent(m[1]))
      const p = m[3].split('/').map(decodeURIComponent).join('/')
      if (!repo) return json(404, { message: 'Not Found' })
      const file = repo.get(p)
      if (file !== undefined) {
        if (accept !== 'application/vnd.github.raw+json') return json(415, { message: 'raw only in this fake' })
        return new Response(typeof file === 'string' ? file : new Uint8Array(file), { status: 200 })
      }
      const entries = children(repo, p).map((e) => ({ type: e.dir ? 'dir' : 'file', path: e.path, size: e.size, sha: e.sha }))
      return entries.length ? json(200, entries) : json(404, { message: 'Not Found' })
    }
    // 只给下一层（不支持 recursive）；tree:<路径>:… 是这个文件夹，其它（分支名、commit sha）是根目录
    m = /^\/repos\/([^/]+)\/([^/]+)\/git\/trees\/(.+)$/.exec(url.pathname)
    if (m) {
      const repo = gh.files.get(decodeURIComponent(m[1])) ?? new Map()
      const ref = decodeURIComponent(m[3])
      const dir = ref.startsWith('tree:') ? ref.slice(5, ref.lastIndexOf(':')) : ''
      const tree = children(repo, dir).map((e) => ({ path: e.path.slice(dir ? dir.length + 1 : 0), type: e.dir ? 'tree' : 'blob', sha: e.sha, size: e.dir ? undefined : e.size }))
      return json(200, { tree, truncated: false })
    }
    return json(404, { message: 'Not Found' })
  }
  const fetchFn = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input))
    const headers = init.headers as Record<string, string>
    gh.calls.push({ method: init.method ?? 'GET', path: url.pathname + url.search, auth: headers.Authorization, accept: headers.Accept })
    gh.inFlight++
    gh.maxInFlight = Math.max(gh.maxInFlight, gh.inFlight)
    try {
      await new Promise((r) => setTimeout(r, 2))
      return await handle(url.pathname + url.search, headers.Accept, init.signal ?? undefined)
    } finally {
      gh.inFlight--
    }
  }
  return { gh, fetch: fetchFn as typeof fetch }
}

const forkPaths = (calls: Call[]): string[] => calls.filter((c) => c.path.includes('/forks')).map((c) => c.path)
const comparePaths = (calls: Call[]): string[] => calls.filter((c) => c.path.includes('/compare/')).map((c) => c.path)

/**
 * 一点一点给数据的响应体（模拟很慢的网络）：push 字节数（全是 0）或一段文字。
 * respond(signal) 和真的 fetch 一样，中断后响应体也读不下去了；不传 signal 就是不跟着中断的响应体
 */
function trickle(length: number, status = 200): { respond(signal?: AbortSignal): Response; push(data: number | string): void; end(): void } {
  let ctl!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) })
  return {
    respond: (signal) => {
      signal?.addEventListener('abort', () => ctl.error(signal.reason))
      return new Response(body, { status, headers: length ? { 'content-length': String(length) } : {} })
    },
    push: (data) => ctl.enqueue(typeof data === 'number' ? new Uint8Array(data) : new TextEncoder().encode(data)),
    end: () => ctl.close()
  }
}

/** AbortSignal.timeout 不受 vi.useFakeTimers 控制：换成用（假的）setTimeout 的，固定总时间的超时在测试里也会到点 */
function fakeAbortTimeout(): void {
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    const ac = new AbortController()
    setTimeout(() => ac.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms)
    return ac.signal
  })
}

describe('同学的提交情况', () => {
  let root = ''
  let now = new Date('2026-10-20T10:00:00+08:00')
  afterEach(() => removeDir(root))

  function setup(opts: { token?: string | null; course?: Partial<Course> } = {}): { ctx: TestContext; gh: ReturnType<typeof fakeGithub>['gh'] } {
    root ||= makeTempDir('classmates-')
    const { gh, fetch } = fakeGithub()
    const ctx = testContext(root, { fetch, now: () => now })
    const token = opts.token === undefined ? TOKEN : opts.token
    ctx.config.update((c) => {
      c.courses = [{ ...COURSE, ...opts.course }]
      if (token) c.github = { tokenEnc: ctx.secrets.encrypt(token), tokenSource: 'manual', login: 'me', scopes: ['repo'] }
    })
    return { ctx, gh }
  }

  afterEach(() => {
    root = ''
    now = new Date('2026-10-20T10:00:00+08:00')
  })

  it('改动的文件按顶层文件夹归到作业（区分大小写；根目录的文件不算；改名两边都算）', () => {
    expect(
      foldersTouched([
        { filename: 'assignment-01/answer.md' },
        { filename: 'assignment-01/assets/a.png' },
        { filename: 'Assignment-02/x.md' },
        { filename: 'README.md' },
        { filename: 'project-1/new.md', previous_filename: 'assignment-03/old.md' }
      ])
    ).toEqual(['Assignment-02', 'assignment-01', 'assignment-03', 'project-1'])
  })

  it('限流：剩余次数为 0 时按 reset 时间，Retry-After 优先，其它 403 不算', () => {
    const t = 1_000_000
    expect(rateLimitedUntil(new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '2000' } }), t)).toBe(2_000_000)
    expect(rateLimitedUntil(new Response('', { status: 403, headers: { 'retry-after': '30' } }), t)).toBe(t + 30_000)
    expect(rateLimitedUntil(new Response('', { status: 429 }), t)).toBe(t + 60_000)
    expect(rateLimitedUntil(new Response('', { status: 403 }), t)).toBeNull()
    expect(rateLimitedUntil(new Response('', { status: 404 }), t)).toBeNull()
  })

  it('没有 Token：说明需要 Token，不发任何请求', async () => {
    const { ctx, gh } = setup({ token: null })
    const [v] = classmatesOverview(ctx)
    expect(v.unavailable).toMatch(/需要 GitHub Token/)
    expect(v.needsToken).toBe(true)
    expect(v.total).toBeNull()
    expect((await refreshClassmates(ctx))[0].unavailable).toMatch(/需要 GitHub Token/)
    expect(gh.calls).toEqual([])
  })

  it('Token 读不出来、课程库不在 GitHub 上、没有课程库：都不请求', () => {
    let { ctx, gh } = setup()
    // 有密文但解不开（装了新版本后钥匙串不让读）
    ctx.secrets.decrypt = () => {
      throw new Error('cannot decrypt')
    }
    expect(classmatesOverview(ctx)[0]).toMatchObject({ needsToken: true, unavailable: expect.stringMatching(/读不出来/) })
    expect(gh.calls).toEqual([])
    ;({ ctx, gh } = setup({ course: { upstreamUrl: 'https://gitee.com/teacher-org/2026-PHY1.git' } }))
    expect(classmatesOverview(ctx)[0].unavailable).toMatch(/不在 GitHub 上/)
    ;({ ctx, gh } = setup({ course: { upstreamUrl: 'https://github.school.edu/teacher-org/2026-PHY1.git' } }))
    expect(classmatesOverview(ctx)[0].unavailable).toMatch(/不在 GitHub 上/)
    ;({ ctx, gh } = setup({ course: { upstreamUrl: null } }))
    expect(classmatesOverview(ctx)[0].unavailable).toMatch(/没有关联课程库/)
    expect(gh.calls).toEqual([])
  })

  it('SSH 主机别名的课程库也算 GitHub', async () => {
    const { ctx, gh } = setup({ course: { upstreamUrl: 'git@github-school:teacher-org/2026-PHY1.git' } })
    gh.forks = [{ login: 'alice', files: [{ filename: 'assignment-01/a.md' }] }]
    const [v] = await refreshClassmates(ctx)
    expect(v.unavailable).toBeNull()
    expect(v.submitted).toEqual({ 'assignment-01': ['alice'] })
  })

  const classCourse = (repo: string): Course => ({ ...COURSE, id: `me__${repo}`, repo, originUrl: `https://github.com/me/${repo}.git`, upstreamUrl: `https://github.com/teacher-org/${repo}.git` })
  const fork = (login: string, dirs: string[] | null, failed?: boolean) => ({ login, repo: 'x', branch: 'main', pushedAt: null, dirs, ...(failed ? { failed } : {}) })
  /** 这几门课都查到过结果（磁盘缓存），各自的 fork 列表 */
  function seedClass(ctx: TestContext, courses: [Course, ReturnType<typeof fork>[]][]): void {
    const entry = (c: Course, forks: ReturnType<typeof fork>[]) => ({
      key: [`teacher-org/${c.repo}`.toLowerCase(), 'main', `me/${c.repo}`.toLowerCase(), 'me'].join('|'),
      attemptAt: now.toISOString(),
      checkedAt: now.toISOString(),
      forks,
      error: null
    })
    ctx.config.update((c) => {
      c.courses = courses.map(([course]) => course)
    })
    mkdirSync(ctx.paths.cache, { recursive: true })
    writeFileSync(join(ctx.paths.cache, 'classmates.json'), JSON.stringify({ version: 1, courses: Object.fromEntries(courses.map(([c, forks]) => [c.id, entry(c, forks)])) }))
  }

  it('人数按班级统一：fork 了一半以上课程的账号算班级同学，各门课都是同一个 N；只 fork 了个别课的账号单独列出', () => {
    const { ctx } = setup()
    seedClass(ctx, [
      // ta 只 fork 了物理（比如助教），也交了；c 这次没查到
      [classCourse('2026-PHY1'), [fork('a', ['assignment-01']), fork('b', []), fork('c', null, true), fork('x', ['assignment-01']), fork('ta', ['assignment-01'])]],
      // 用户名不分大小写
      [classCourse('2026-Math1'), [fork('A', []), fork('b', []), fork('c', []), fork('x', [])]],
      // late 只 fork 了 CSF；x 没 fork CSF（但他 fork 了一半以上的课，还是班级同学）
      [classCourse('2026-CSF'), [fork('a', []), fork('b', ['assignment-1']), fork('c', []), fork('late', [])]]
    ])
    const [phy, math, csf] = classmatesOverview(ctx)
    expect([phy.total, math.total, csf.total]).toEqual([4, 4, 4])
    expect(phy).toMatchObject({ submitted: { 'assignment-01': ['a', 'x'] }, outside: { 'assignment-01': ['ta'] }, unchecked: 1, unknown: 0 })
    expect(csf.submitted).toEqual({ 'assignment-1': ['b'] })
    expect(csf.outside).toBeUndefined()
    expect(math.outside).toBeUndefined()
  })

  it('刚发布的课（fork 数不到最多那门课一半）不参与计算，N 照样是班级人数；新课再多，没 fork 它们的班级同学也不会被挤出去', () => {
    const { ctx } = setup()
    const core = Array.from({ length: 10 }, (_, i) => `s${i}`)
    const all = (dirs: (login: string) => string[] = () => []) => core.map((login) => fork(login, dirs(login)))
    seedClass(ctx, [
      [classCourse('2026-PHY1'), all((l) => (l === 's1' ? ['hw1'] : []))],
      [classCourse('2026-Math1'), all()],
      [classCourse('2026-CSF'), all()],
      // 三门新课：只有 s0、s1 和一个别的班的人 fork 了（6 门课里大家只 fork 了 3 门，不到一半以上）
      [classCourse('2026-NEW1'), [fork('s0', []), fork('s1', ['hw1']), fork('other', ['hw1'])]],
      [classCourse('2026-NEW2'), [fork('s0', []), fork('s1', [])]],
      [classCourse('2026-NEW3'), [fork('s0', []), fork('s1', [])]]
    ])
    const [phy, , , new1, new2] = classmatesOverview(ctx)
    expect([phy.total, new1.total, new2.total]).toEqual([10, 10, 10])
    expect(phy.submitted).toEqual({ hw1: ['s1'] })
    expect(new1).toMatchObject({ submitted: { hw1: ['s1'] }, outside: { hw1: ['other'] } })
  })

  it('查到过的课少于 3 门、或者算不出班级：各门课按自己的 fork 算（两门课时不取交集，新课没人 fork 也不会变成 0/0）', () => {
    const { ctx } = setup()
    const math = classCourse('2026-Math1')
    const fresh = classCourse('2026-NEW')
    seedClass(ctx, [
      [math, [fork('a', ['hw1']), fork('b', ['hw1']), fork('c', [])]],
      [fresh, []]
    ])
    const [m, n] = classmatesOverview(ctx)
    expect(m).toMatchObject({ total: 3, submitted: { hw1: ['a', 'b'] } })
    expect(m.outside).toBeUndefined()
    expect(n.total).toBe(0)

    // 3 门课谁都只 fork 了一门：没有班级，同样按各自的 fork 算（重新打开应用，读新的缓存）
    const csf = classCourse('2026-CSF')
    const { ctx: ctx2 } = setup()
    seedClass(ctx2, [
      [math, [fork('a', ['hw1'])]],
      [fresh, [fork('b', [])]],
      [csf, [fork('c', ['hw1'])]]
    ])
    expect(classmatesOverview(ctx2).map((v) => [v.total, v.submitted, v.outside])).toEqual([
      [1, { hw1: ['a'] }, undefined],
      [1, {}, undefined],
      [1, { hw1: ['c'] }, undefined]
    ])

    // 一门老课加两门刚发布的课（几个人先 fork 了）：参与计算的只有一门，按各自的 fork 算，不会变成 x/3
    const { ctx: ctx3 } = setup()
    const many = Array.from({ length: 20 }, (_, i) => fork(`s${i}`, i < 12 ? ['hw1'] : []))
    const early = [fork('s0', []), fork('s1', []), fork('s2', [])]
    seedClass(ctx3, [
      [math, many],
      [fresh, early],
      [csf, early]
    ])
    const [old] = classmatesOverview(ctx3)
    expect(old.total).toBe(20)
    expect(old.submitted.hw1).toHaveLength(12)
    expect(old.outside).toBeUndefined()
  })

  it('不卡住看板：先返回"查询中"，后台查完发 classmates-changed；不含自己的作业库，查不到的单独计数', async () => {
    const { ctx, gh } = setup()
    gh.forks = [
      { login: 'me', files: [{ filename: 'assignment-01/mine.md' }] },
      { login: 'bob', files: [{ filename: 'assignment-02/notes.md' }, { filename: 'README.md' }] },
      { login: 'Alice', repo: 'phy1-renamed', branch: 'master', files: [{ filename: 'assignment-01/answer.md' }, { filename: 'assignment-02/x.md' }] },
      { login: 'carol', files: null },
      { login: 'dave', files: [] }
    ]
    const [first] = classmatesOverview(ctx)
    expect(first).toMatchObject({ unavailable: null, total: null, checking: true })
    await expect.poll(() => ctx.events.filter((e) => e.type === 'classmates-changed').length).toBe(1)
    const [v] = classmatesOverview(ctx)
    expect(v).toMatchObject({ total: 4, unknown: 1, checking: false, error: null, checkedAt: now.toISOString() })
    expect(v.submitted).toEqual({ 'assignment-01': ['Alice'], 'assignment-02': ['Alice', 'bob'] })
    // 全部是只读的 GET，都带着 Token
    expect(gh.calls.every((c) => c.method === 'GET' && c.auth === `Bearer ${TOKEN}`)).toBe(true)
    expect(forkPaths(gh.calls)).toEqual(['/repos/teacher-org/2026-PHY1/forks?per_page=100&page=1'])
    // 自己的作业库不比较；fork 改过名、换过默认分支的按它自己的
    expect(comparePaths(gh.calls).sort()).toEqual([
      '/repos/teacher-org/2026-PHY1/compare/main...Alice:phy1-renamed:master?per_page=1',
      '/repos/teacher-org/2026-PHY1/compare/main...bob:2026-PHY1:main?per_page=1',
      '/repos/teacher-org/2026-PHY1/compare/main...carol:2026-PHY1:main?per_page=1',
      '/repos/teacher-org/2026-PHY1/compare/main...dave:2026-PHY1:main?per_page=1'
    ])
    // 结果里没有 Token
    expect(JSON.stringify(v)).not.toContain(TOKEN)
  })

  it('fork 很多：分页取完，同时最多 4 个请求', async () => {
    const { ctx, gh } = setup()
    gh.forks = Array.from({ length: 130 }, (_, i) => ({ login: `s${String(i).padStart(3, '0')}`, files: i % 2 ? [{ filename: 'assignment-01/a.md' }] : [] }))
    const [v] = await refreshClassmates(ctx)
    expect(v.total).toBe(130)
    expect(v.submitted['assignment-01']).toHaveLength(65)
    expect(forkPaths(gh.calls)).toEqual(['/repos/teacher-org/2026-PHY1/forks?per_page=100&page=1', '/repos/teacher-org/2026-PHY1/forks?per_page=100&page=2'])
    expect(gh.maxInFlight).toBeLessThanOrEqual(4)
    expect(gh.maxInFlight).toBeGreaterThan(1)
  })

  it('缓存：30 分钟内不再请求；过期后重新列 fork，pushed_at 没变的不再比较；结果存在磁盘上，重启后马上能看到', async () => {
    const { ctx, gh } = setup()
    gh.forks = [
      { login: 'alice', pushedAt: '2026-10-01T00:00:00Z', files: [{ filename: 'assignment-01/a.md' }] },
      { login: 'bob', pushedAt: '2026-10-01T00:00:00Z', files: [] }
    ]
    await refreshClassmates(ctx)
    gh.calls.length = 0
    now = new Date(now.getTime() + CLASSMATES_TTL_MS - 1000)
    expect(classmatesOverview(ctx)[0].checking).toBe(false)
    expect(gh.calls).toEqual([])

    // 过期：bob 推送了新的改动
    gh.forks[1] = { login: 'bob', pushedAt: '2026-10-20T01:00:00Z', files: [{ filename: 'assignment-01/b.md' }] }
    now = new Date(now.getTime() + 2000)
    expect(classmatesOverview(ctx)[0].checking).toBe(true)
    await refreshClassmates(ctx, COURSE.id)
    expect(forkPaths(gh.calls)).toHaveLength(1)
    expect(comparePaths(gh.calls)).toEqual(['/repos/teacher-org/2026-PHY1/compare/main...bob:2026-PHY1:main?per_page=1'])
    expect(classmatesOverview(ctx)[0].submitted).toEqual({ 'assignment-01': ['alice', 'bob'] })

    // 重新启动（新的上下文、同一个数据目录）：不用等网络
    gh.calls.length = 0
    const { ctx: again } = setup()
    expect(classmatesOverview(again)[0]).toMatchObject({ total: 2, checking: false, submitted: { 'assignment-01': ['alice', 'bob'] } })
    expect(gh.calls).toEqual([])
  })

  it('缓存文件损坏：当成没查过，重新查', async () => {
    const { ctx, gh } = setup()
    mkdirSync(ctx.paths.cache, { recursive: true })
    const broken = { key: 'teacher-org/2026-phy1|main|me/2026-phy1|me', attemptAt: 'garbage', forks: [{ login: 1 }] }
    writeFileSync(join(ctx.paths.cache, 'classmates.json'), JSON.stringify({ version: 1, courses: { [COURSE.id]: broken } }))
    gh.forks = [{ login: 'alice', files: [] }]
    expect(classmatesOverview(ctx)[0]).toMatchObject({ total: null, checking: true })
    expect((await refreshClassmates(ctx))[0].total).toBe(1)
    writeFileSync(join(ctx.paths.cache, 'classmates.json'), '{not json')
    const { ctx: again } = setup()
    expect(classmatesOverview(again)[0].checking).toBe(true)
  })

  it('手动刷新：不管有没有过期都重新列 fork；之前查不到的再试一次', async () => {
    const { ctx, gh } = setup()
    gh.forks = [{ login: 'carol', files: null }]
    expect((await refreshClassmates(ctx))[0].unknown).toBe(1)
    gh.forks = [{ login: 'carol', files: [{ filename: 'assignment-01/a.md' }] }]
    const [v] = await refreshClassmates(ctx, COURSE.id)
    expect(v).toMatchObject({ unknown: 0, submitted: { 'assignment-01': ['carol'] } })
    expect(comparePaths(gh.calls)).toHaveLength(2)
  })

  it('换了课程库或 GitHub 账号：之前的结果作废', async () => {
    const { ctx, gh } = setup()
    gh.forks = [{ login: 'alice', files: [{ filename: 'assignment-01/a.md' }] }]
    await refreshClassmates(ctx)
    ctx.config.update((c) => {
      c.github.login = 'someone-else'
    })
    gh.calls.length = 0
    expect(classmatesOverview(ctx)[0]).toMatchObject({ total: null, checking: true })
    await refreshClassmates(ctx)
    expect(comparePaths(gh.calls)).toHaveLength(1)
  })

  it('限流：停下不再请求，沿用之前的结果并说明；到时间之前手动刷新也不请求', async () => {
    const { ctx, gh } = setup()
    gh.forks = [
      { login: 'alice', pushedAt: 'a1', files: [{ filename: 'assignment-01/a.md' }] },
      { login: 'bob', pushedAt: 'b1', files: [] },
      { login: 'carol', pushedAt: 'c1', files: [] }
    ]
    await refreshClassmates(ctx)
    const reset = Math.floor(now.getTime() / 1000) + 600
    gh.forks = gh.forks.map((f) => ({ ...f, pushedAt: f.pushedAt + 'x', files: [{ filename: 'assignment-02/new.md' }] }))
    gh.override = (path) =>
      path.includes('/compare/') ? json(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }) : null
    gh.calls.length = 0
    const [v] = await refreshClassmates(ctx)
    // 第一个被限流后不再发新的比较请求（已经在路上的最多 4 个）
    expect(comparePaths(gh.calls).length).toBeLessThanOrEqual(3)
    expect(v.error).toMatch(/请求次数已达上限/)
    expect(v.submitted).toEqual({ 'assignment-01': ['alice'] })
    expect(v.unknown).toBe(0)

    gh.calls.length = 0
    gh.override = null
    expect((await refreshClassmates(ctx))[0].error).toMatch(/请求次数已达上限/)
    expect(classmatesOverview(ctx)[0].checking).toBe(false)
    expect(gh.calls).toEqual([])

    // 过了 reset 时间就能再查
    now = new Date(reset * 1000 + 1000)
    const [after] = await refreshClassmates(ctx)
    expect(after.error).toBeNull()
    expect(after.submitted).toEqual({ 'assignment-02': ['alice', 'bob', 'carol'] })
  })

  it('次级限流（403，没有限流的响应头，只有说明）：也停下，一分钟内不再请求', async () => {
    expect(secondaryLimited(403, '{"message":"You have exceeded a secondary rate limit."}', 1000)).toBe(61_000)
    expect(secondaryLimited(403, '{"message":"Resource not accessible by personal access token"}', 1000)).toBeNull()
    const { ctx, gh } = setup()
    gh.forks = [
      { login: 'alice', files: [{ filename: 'assignment-01/a.md' }] },
      { login: 'bob', files: [] }
    ]
    gh.override = (path) => (path.includes('/compare/') ? json(403, { message: 'You have exceeded a secondary rate limit. Please wait.' }) : null)
    const [v] = await refreshClassmates(ctx)
    expect(v.error).toMatch(/请求次数已达上限/)
    gh.calls.length = 0
    gh.override = null
    await refreshClassmates(ctx)
    expect(gh.calls).toEqual([])
    now = new Date(now.getTime() + 61_000)
    expect((await refreshClassmates(ctx))[0]).toMatchObject({ error: null, submitted: { 'assignment-01': ['alice'] } })
  })

  it('fork 列表 403（不是限流）：说明 Token 没有权限', async () => {
    const { ctx, gh } = setup()
    gh.override = (path) => (path.includes('/forks') ? json(403, { message: 'Resource protected by organization SAML enforcement.' }) : null)
    expect((await refreshClassmates(ctx))[0].error).toMatch(/没有权限查看课程库的 fork 列表/)
  })

  it('fork 列表失败（Token 失效、网络）：说明原因，保留之前的结果', async () => {
    const { ctx, gh } = setup()
    gh.forks = [{ login: 'alice', files: [{ filename: 'assignment-01/a.md' }] }]
    await refreshClassmates(ctx)
    gh.override = (path) => (path.includes('/forks') ? json(401, { message: 'Bad credentials' }) : null)
    const [v] = await refreshClassmates(ctx)
    expect(v.error).toMatch(/Token 无效或已过期/)
    expect(v.total).toBe(1)
    expect(v.submitted).toEqual({ 'assignment-01': ['alice'] })

    const { ctx: fresh, gh: gh2 } = setup()
    gh2.override = () => {
      throw new TypeError('fetch failed')
    }
    removeDir(fresh.paths.cache)
    const [n] = await refreshClassmates(fresh)
    expect(n).toMatchObject({ total: null, error: '无法连接 GitHub，请检查网络后重试' })
    // 2 分钟内不自动重试
    expect(classmatesOverview(fresh)[0].checking).toBe(false)
  })

  it('第一次查询时某位同学连不上：再试一次，还不行只算他这次没查到，其他同学照查', async () => {
    const { ctx, gh } = setup()
    gh.forks = Array.from({ length: 12 }, (_, i) => ({ login: `s${String(i).padStart(2, '0')}`, files: [{ filename: 'assignment-01/a.md' }] }))
    gh.override = (path) => {
      if (path.includes('compare/main...s00:')) throw new TypeError('fetch failed')
      return null
    }
    const [v] = await refreshClassmates(ctx)
    expect(v).toMatchObject({ total: 12, unknown: 0, unchecked: 1 })
    expect(v.submitted['assignment-01']).toHaveLength(11)
    expect(v.error).toBe('1 位同学这次没查成（无法连接 GitHub，请检查网络后重试），过几分钟会自动再查')
    // s00 试了两次，其他人都查了
    expect(comparePaths(gh.calls)).toHaveLength(13)
    expect(comparePaths(gh.calls).filter((p) => p.includes('...s00:'))).toHaveLength(2)

    // 过 2 分钟自动再查：只比较上次没查成的 s00
    gh.override = null
    gh.calls.length = 0
    now = new Date(now.getTime() + 2 * 60_000 + 1000)
    expect(classmatesOverview(ctx)[0].checking).toBe(true)
    await expect.poll(() => classmatesOverview(ctx)[0].checking).toBe(false)
    expect(comparePaths(gh.calls)).toEqual(['/repos/teacher-org/2026-PHY1/compare/main...s00:2026-PHY1:main?per_page=1'])
    expect(classmatesOverview(ctx)[0]).toMatchObject({ unchecked: 0, error: null })
    expect(classmatesOverview(ctx)[0].submitted['assignment-01']).toHaveLength(12)
  })

  it('偶尔一次超时：重试成功就不算失败', async () => {
    const { ctx, gh } = setup()
    gh.forks = [
      { login: 'alice', files: [{ filename: 'assignment-01/a.md' }] },
      { login: 'bob', files: [] }
    ]
    let failed = false
    gh.override = (path) => {
      if (!path.includes('...alice:') || failed) return null
      failed = true
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    }
    const [v] = await refreshClassmates(ctx)
    expect(v).toMatchObject({ total: 2, unknown: 0, unchecked: 0, error: null, submitted: { 'assignment-01': ['alice'] } })
  })

  /** 课程库在合并基础 base1 上的文件，和一位把 .venv 也提交了的同学（compare 只给前 300 个文件，全是 .venv 里的） */
  function cappedFork(gh: ReturnType<typeof fakeGithub>['gh']): void {
    gh.forks = [{ login: 'james', base: 'base1', files: Array.from({ length: 300 }, (_, i) => ({ filename: `assignment-03/.venv/lib/f${i}.py` })) }]
    gh.files.set(
      'teacher-org',
      new Map([
        ['README.md', '# 课程'],
        ['assignment-01/README.md', '# 作业 1'],
        ['assignment-01/assets/q.png', 'q'],
        ['assignment-02/README.md', '# 作业 2'],
        ['assignment-03/README.md', '# 作业 3'],
        ['assignment-05/README.md', '# 作业 5']
      ])
    )
    gh.files.set(
      'james',
      new Map([
        // 根目录的文件不属于任何作业
        ['README.md', '# 我的课程'],
        ['assignment-01/README.md', '# 作业 1'],
        ['assignment-01/answer.md', '# 我的答案'],
        ['assignment-01/assets/q.png', 'q'],
        ['assignment-01/assets/fig.png', 'fig'],
        ['assignment-02/README.md', '# 作业 2'],
        ['assignment-03/README.md', '# 作业 3'],
        ['assignment-03/.venv/lib/f0.py', 'x'],
        ['assignment-04/new.md', '# 新的'],
        ['assignment-05/README.md', '# 作业 5（改过）']
      ])
    )
  }
  const treeCalls = (calls: Call[]): string[] => calls.filter((c) => c.path.includes('/git/trees/')).map((c) => c.path)

  it('compare 只给前 300 个文件：比较顶层文件夹的 tree sha 和合并基础，后面的作业也算他提交了', async () => {
    const { ctx, gh } = setup()
    cappedFork(gh)
    const [v] = await refreshClassmates(ctx)
    // 只看 compare 的话只有 assignment-03
    expect(v.submitted).toEqual({ 'assignment-01': ['james'], 'assignment-03': ['james'], 'assignment-04': ['james'], 'assignment-05': ['james'] })
    expect(treeCalls(gh.calls)).toEqual(['/repos/james/2026-PHY1/git/trees/main', '/repos/teacher-org/2026-PHY1/git/trees/base1'])
    // 记下来了：重启后 pushed_at 没变就不再请求
    const saved = JSON.parse(readFileSync(join(ctx.paths.cache, 'classmates.json'), 'utf8')) as { courses: Record<string, { forks: unknown[] }> }
    expect(saved.courses[COURSE.id].forks[0]).toMatchObject({ login: 'james', capped: true, base: 'base1' })
    const { ctx: again, gh: gh2 } = setup()
    cappedFork(gh2)
    expect((await refreshClassmates(again))[0].submitted['assignment-04']).toEqual(['james'])
    expect(comparePaths(gh2.calls)).toEqual([])
  })

  it('旧版本查的结果（没记 compare 有没有被截断）：重新比较一次，之后 pushed_at 没变就沿用', async () => {
    const { ctx, gh } = setup()
    cappedFork(gh)
    mkdirSync(ctx.paths.cache, { recursive: true })
    const old = { login: 'james', repo: '2026-PHY1', branch: 'main', pushedAt: '2026-10-01T00:00:00Z', dirs: ['assignment-03'] }
    const entry = { key: 'teacher-org/2026-phy1|main|me/2026-phy1|me', attemptAt: now.toISOString(), checkedAt: now.toISOString(), forks: [old], error: null }
    writeFileSync(join(ctx.paths.cache, 'classmates.json'), JSON.stringify({ version: 1, courses: { [COURSE.id]: entry } }))
    expect(classmatesOverview(ctx)[0].submitted).toEqual({ 'assignment-03': ['james'] })
    expect((await refreshClassmates(ctx))[0].submitted).toMatchObject({ 'assignment-01': ['james'], 'assignment-04': ['james'] })
    expect(comparePaths(gh.calls)).toHaveLength(1)
    await refreshClassmates(ctx)
    expect(comparePaths(gh.calls)).toHaveLength(1)
  })

  it('第一次查询就被限流：没来得及查的同学算「还没查到」，不算没有权限', async () => {
    const { ctx, gh } = setup()
    gh.forks = Array.from({ length: 12 }, (_, i) => ({ login: `s${String(i).padStart(2, '0')}`, files: [{ filename: 'assignment-01/a.md' }] }))
    const reset = String(Math.floor(now.getTime() / 1000) + 600)
    gh.override = (path) =>
      path.includes('...s00:') ? json(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset }) : null
    const [v] = await refreshClassmates(ctx)
    expect(v.error).toMatch(/请求次数已达上限.*部分同学的情况可能不是最新的/)
    expect(v.unknown).toBe(0)
    expect(v.unchecked).toBeGreaterThanOrEqual(8)
    expect(v.unchecked + (v.submitted['assignment-01']?.length ?? 0)).toBe(12)
    // 限流的那个不重试，之后的不再请求（已经在路上的最多 3 个）
    expect(comparePaths(gh.calls).length).toBeLessThanOrEqual(4)
  })

  it('连着几位同学都连不上（网络断了）：停下，不再一个一个重试', async () => {
    const { ctx, gh } = setup()
    gh.forks = Array.from({ length: 12 }, (_, i) => ({ login: `s${String(i).padStart(2, '0')}`, files: [] }))
    gh.override = (path) => {
      if (path.includes('/compare/')) throw new TypeError('fetch failed')
      return null
    }
    const [v] = await refreshClassmates(ctx)
    expect(v).toMatchObject({ total: 12, unknown: 0, unchecked: 12, error: '无法连接 GitHub，请检查网络后重试，部分同学的情况可能不是最新的' })
    expect(comparePaths(gh.calls).length).toBeLessThan(12)
  })

  it('GitHub 出错（5xx）：重试一次，还不行算这次没查到；404 是没有权限或空仓库，不重试', async () => {
    const { ctx, gh } = setup()
    gh.forks = [
      { login: 'alice', files: [{ filename: 'assignment-01/a.md' }] },
      { login: 'bob', files: [] },
      { login: 'carol', files: null }
    ]
    gh.override = (path) => (path.includes('...bob:') ? json(502, { message: 'Server Error' }) : null)
    const [v] = await refreshClassmates(ctx)
    expect(v).toMatchObject({ total: 3, unknown: 1, unchecked: 1, submitted: { 'assignment-01': ['alice'] } })
    expect(v.error).toMatch(/1 位同学这次没查成（GitHub 暂时出错（返回 502））/)
    expect(comparePaths(gh.calls).filter((p) => p.includes('...bob:'))).toHaveLength(2)
    expect(comparePaths(gh.calls).filter((p) => p.includes('...carol:'))).toHaveLength(1)
  })

  it('有几位同学的比较超时：看板上的说明不点名其中某一位', async () => {
    const { ctx, gh } = setup()
    gh.forks = [
      { login: 'alice', files: [{ filename: 'assignment-01/a.md' }] },
      { login: 'bob', files: [] },
      { login: 'carol', files: [] }
    ]
    const hang = (signal?: AbortSignal): Promise<Response> =>
      new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError'))))
    gh.override = (path, signal) => (/\.\.\.(bob|carol):/.test(path) ? hang(signal) : null)
    vi.useFakeTimers()
    try {
      const checked = refreshClassmates(ctx)
      // 每位重试一次：两个 30 秒
      await vi.advanceTimersByTimeAsync(61_000)
      const [v] = await checked
      expect(v).toMatchObject({ total: 3, unchecked: 2, submitted: { 'assignment-01': ['alice'] } })
      expect(v.error).toBe('2 位同学这次没查成（从 GitHub 读取同学的改动超时（30 秒没有回应）），过几分钟会自动再查')
    } finally {
      vi.useRealTimers()
    }
  })

  it('fork 列表下载得慢（超过以前的 15 秒）但一直有数据：照样查完', async () => {
    const { ctx, gh } = setup()
    gh.forks = [{ login: 'alice', files: [{ filename: 'assignment-01/a.md' }] }]
    const page = JSON.stringify([{ name: '2026-PHY1', owner: { login: 'alice' }, default_branch: 'main', pushed_at: '2026-10-01T00:00:00Z' }])
    const slow = trickle(0)
    gh.override = (path, signal) => (path.includes('/forks') ? slow.respond(signal) : null)
    vi.useFakeTimers()
    // 以前的固定总时间（AbortSignal.timeout）在假的时间里也会到点
    fakeAbortTimeout()
    try {
      const checked = refreshClassmates(ctx)
      // 40 秒，每 10 秒来一点
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(10_000)
        slow.push(page.slice((i * page.length) / 4, ((i + 1) * page.length) / 4))
      }
      slow.end()
      await vi.advanceTimersByTimeAsync(100)
      const [v] = await checked
      expect(v).toMatchObject({ total: 1, error: null, submitted: { 'assignment-01': ['alice'] } })
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('Token 失效：说明原因并给「去设置」；没换 Token 不马上重试，换了马上重新查', async () => {
    const { ctx, gh } = setup()
    gh.forks = [{ login: 'alice', files: [{ filename: 'assignment-01/a.md' }] }]
    gh.override = (path) => (path.includes('/forks') ? json(401, { message: 'Bad credentials' }) : null)
    const [v] = await refreshClassmates(ctx)
    expect(v).toMatchObject({ total: null, checking: false, unavailable: null, needsToken: true, error: 'GitHub Token 无效或已过期，请在设置中重新设置' })
    gh.calls.length = 0
    expect(classmatesOverview(ctx)[0].checking).toBe(false)
    expect(gh.calls).toEqual([])

    // 同一个账号重新设置了 Token
    gh.override = null
    ctx.config.update((c) => {
      c.github.tokenEnc = ctx.secrets.encrypt('ghp_new_token')
    })
    expect(classmatesOverview(ctx)[0].checking).toBe(true)
    await expect.poll(() => classmatesOverview(ctx)[0].checking).toBe(false)
    expect(gh.calls[0].auth).toBe('Bearer ghp_new_token')
    const after = classmatesOverview(ctx)[0]
    expect(after).toMatchObject({ total: 1, error: null, submitted: { 'assignment-01': ['alice'] } })
    expect(after.needsToken).toBeUndefined()
  })

  describe('只读查看同学的文件', () => {
    async function withAlice() {
      const s = setup()
      s.gh.forks = [
        {
          login: 'alice',
          files: [
            { filename: 'assignment-01/answer.md' },
            { filename: 'assignment-01/assets/fig.png' },
            { filename: 'assignment-02/other.md' },
            { filename: 'README.md' }
          ]
        }
      ]
      s.gh.files.set(
        'alice',
        new Map<string, Buffer | string>([
          ['assignment-01/answer.md', '# 我的答案\n\n![图](assets/fig.png)\n'],
          ['assignment-01/A0_task.md', '# 老师给的题目\n'],
          ['assignment-01/README.md', '# 作业 1\n'],
          ['assignment-01/assets/fig.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1, 2])],
          ['assignment-01/assets/sub/deep.txt', 'deep'],
          ['assignment-01/page.html', '<script>alert(1)</script>'],
          ['assignment-02/other.md', 'x']
        ])
      )
      await refreshClassmates(s.ctx)
      s.gh.calls.length = 0
      return s
    }

    it('列出作业文件夹下的所有文件（含子文件夹），只读；他改过的标出来排在前面，老师原有的文件在后面', async () => {
      const { ctx, gh } = await withAlice()
      const folder = await classmateFolder(ctx, COURSE.id, 'Alice', 'assignment-01')
      expect(folder).toMatchObject({ login: 'alice', repo: 'alice/2026-PHY1', branch: 'main', exists: true, truncated: false })
      expect(folder.webUrl).toBe('https://github.com/alice/2026-PHY1/tree/main/assignment-01')
      expect(folder.files.map((f) => [f.path, f.changed])).toEqual([
        ['assignment-01/answer.md', true],
        ['assignment-01/assets/fig.png', true],
        ['assignment-01/A0_task.md', false],
        ['assignment-01/assets/sub/deep.txt', false],
        ['assignment-01/page.html', false],
        ['assignment-01/README.md', false]
      ])
      expect(gh.calls.every((c) => c.method === 'GET')).toBe(true)
      // 子文件夹一层一层取（不用 recursive）
      expect(gh.calls.map((c) => decodeURIComponent(c.path).replace(/:\w+$/, '')).sort()).toEqual([
        '/repos/alice/2026-PHY1/contents/assignment-01?ref=main',
        '/repos/alice/2026-PHY1/git/trees/tree:assignment-01/assets',
        '/repos/alice/2026-PHY1/git/trees/tree:assignment-01/assets/sub',
        '/repos/teacher-org/2026-PHY1/compare/main...alice:2026-PHY1:main?per_page=1'
      ])
      expect((await classmateFolder(ctx, COURSE.id, 'alice', 'assignment-09')).exists).toBe(false)
    })

    it('查不到他改了哪些文件（比较失败）：文件照样列出来，只是不标', async () => {
      const { ctx, gh } = await withAlice()
      gh.override = (path) => (path.includes('/compare/') ? json(404, { message: 'Not Found' }) : null)
      const folder = await classmateFolder(ctx, COURSE.id, 'alice', 'assignment-01')
      expect(folder.files).toHaveLength(6)
      expect(folder.files.every((f) => !f.changed)).toBe(true)
      expect(folder.files[0].path).toBe('assignment-01/A0_task.md')
    })

    it('看同学的文件时被限流：记下来（存到磁盘），到时间之前不再请求', async () => {
      const { ctx, gh } = await withAlice()
      const reset = Math.floor(now.getTime() / 1000) + 600
      const limit = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }
      gh.override = (path) => (path.startsWith('/repos/alice/') ? json(403, { message: 'API rate limit exceeded' }, limit) : null)
      await expect(classmateFolder(ctx, COURSE.id, 'alice', 'assignment-01')).rejects.toThrow(/请求次数已达上限/)
      gh.override = null
      gh.calls.length = 0
      await expect(classmateFolder(ctx, COURSE.id, 'alice', 'assignment-01')).rejects.toThrow(/请求次数已达上限/)
      await expect(readClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/answer.md')).rejects.toThrow(/请求次数已达上限/)
      expect((await serveClassmateFile(ctx, toClassmateFileUrl(COURSE.id, 'alice', 'assignment-01/assets/fig.png'))).status).toBe(429)
      expect(gh.calls).toEqual([])
      // 重启应用后也记得
      const { ctx: again, gh: gh2 } = setup()
      expect((await refreshClassmates(again))[0].error).toMatch(/请求次数已达上限/)
      expect(gh2.calls).toEqual([])
      // 到时间就能看了
      now = new Date(reset * 1000 + 1000)
      expect((await classmateFolder(ctx, COURSE.id, 'alice', 'assignment-01')).files.length).toBeGreaterThan(0)
    })

    it('图片被限流：返回 429，之后的请求先不发', async () => {
      const { ctx, gh } = await withAlice()
      gh.override = (path) => (path.includes('fig.png') ? json(429, { message: 'Too many requests' }, { 'retry-after': '60' }) : null)
      const url = toClassmateFileUrl(COURSE.id, 'alice', 'assignment-01/assets/fig.png')
      expect((await serveClassmateFile(ctx, url)).status).toBe(429)
      gh.calls.length = 0
      await expect(readClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/answer.md')).rejects.toThrow(/请求次数已达上限/)
      expect(gh.calls).toEqual([])
    })

    it('后台正在比较很多同学时，打开同学的文件不用排在它们后面', async () => {
      const { ctx, gh } = await withAlice()
      gh.forks = [
        { login: 'alice', pushedAt: 'new', files: [{ filename: 'assignment-01/answer.md' }] },
        ...Array.from({ length: 40 }, (_, i) => ({ login: `s${i}`, files: [] }))
      ]
      const checking = refreshClassmates(ctx)
      while (!comparePaths(gh.calls).length) await new Promise((r) => setImmediate(r))
      const folder = await classmateFolder(ctx, COURSE.id, 'alice', 'assignment-01')
      expect(folder.files.length).toBeGreaterThan(0)
      const at = gh.calls.findIndex((c) => c.path.startsWith('/repos/alice/2026-PHY1/contents/assignment-01?'))
      // 只等已经在路上的几个（最多 4 个），不等排队的几十个
      expect(comparePaths(gh.calls.slice(0, at)).length).toBeLessThanOrEqual(8)
      await checking
      // 40 位同学 + alice（后台）+ 打开 alice 的文件夹时现查的一次
      expect(comparePaths(gh.calls)).toHaveLength(42)
    })

    it('只能看 fork 列表里的同学，路径要合法', async () => {
      const { ctx, gh } = await withAlice()
      await expect(classmateFolder(ctx, COURSE.id, 'mallory', 'assignment-01')).rejects.toThrow(/找不到这位同学的作业库/)
      await expect(classmateFolder(ctx, COURSE.id, 'alice', '../x')).rejects.toBeInstanceOf(UserError)
      await expect(classmateFolder(ctx, COURSE.id, 'alice', 'a/b')).rejects.toThrow(/非法路径/)
      await expect(readClassmateFile(ctx, COURSE.id, 'alice', '/etc/passwd')).rejects.toThrow(/非法路径/)
      expect(gh.calls).toEqual([])
    })

    it('读文本文件（原始内容）；二进制只给大小', async () => {
      const { ctx, gh } = await withAlice()
      expect(await readClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/answer.md')).toEqual({ kind: 'text', content: '# 我的答案\n\n![图](assets/fig.png)\n' })
      expect(gh.calls[0]).toMatchObject({ path: '/repos/alice/2026-PHY1/contents/assignment-01/answer.md?ref=main', accept: 'application/vnd.github.raw+json' })
      expect(await readClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/assets/fig.png')).toEqual({ kind: 'binary', size: 8 })
      await expect(readClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/gone.md')).rejects.toThrow(/找不到/)
    })

    it('hwfile://classmate/ 只提供图片和 PDF，内容由主进程读取，短时间内重复请求用缓存', async () => {
      const { ctx, gh } = await withAlice()
      const png = await serveClassmateFile(ctx, toClassmateFileUrl(COURSE.id, 'alice', 'assignment-01/assets/fig.png'))
      expect(png.status).toBe(200)
      expect(png.headers.get('content-type')).toBe('image/png')
      expect(Buffer.from(await png.arrayBuffer())).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1, 2]))
      expect((await serveClassmateFile(ctx, toClassmateFileUrl(COURSE.id, 'alice', 'assignment-01/assets/fig.png'))).status).toBe(200)
      expect(gh.calls).toHaveLength(1)
      expect(gh.calls[0].auth).toBe(`Bearer ${TOKEN}`)

      // 网页之类的不提供；不在 fork 列表里的人、越界路径、不存在的文件
      expect((await serveClassmateFile(ctx, toClassmateFileUrl(COURSE.id, 'alice', 'assignment-01/page.html'))).status).toBe(415)
      expect((await serveClassmateFile(ctx, toClassmateFileUrl(COURSE.id, 'mallory', 'assignment-01/a.png'))).status).toBe(404)
      expect((await serveClassmateFile(ctx, 'hwfile://classmate/me__2026-PHY1/alice/../../etc/x.png')).status).toBe(404)
      expect((await serveClassmateFile(ctx, toClassmateFileUrl(COURSE.id, 'alice', 'assignment-01/missing.png'))).status).toBe(404)
      expect((await serveClassmateFile(ctx, 'hwfile://classmate/')).status).toBe(400)
      expect(gh.calls).toHaveLength(2)
    })

    it('compare 被截断的同学：看文件夹时不再 compare，按 blob sha 和课程库在合并基础上的同一个文件夹比较', async () => {
      const { ctx, gh } = setup()
      cappedFork(gh)
      await refreshClassmates(ctx)
      gh.calls.length = 0
      const folder = await classmateFolder(ctx, COURSE.id, 'james', 'assignment-01')
      expect(folder.files.map((f) => [f.path, f.changed])).toEqual([
        ['assignment-01/answer.md', true],
        ['assignment-01/assets/fig.png', true],
        ['assignment-01/assets/q.png', false],
        ['assignment-01/README.md', false]
      ])
      expect(comparePaths(gh.calls)).toEqual([])
      expect(gh.calls.some((c) => c.path === '/repos/teacher-org/2026-PHY1/contents/assignment-01?ref=base1')).toBe(true)
      // 课程库里没有的文件夹：都是他新加的
      const added = await classmateFolder(ctx, COURSE.id, 'james', 'assignment-04')
      expect(added.files.map((f) => [f.path, f.changed])).toEqual([['assignment-04/new.md', true]])
    })

    it('作业文件夹里提交了 .venv、node_modules、__pycache__：不进去（任何一层），说明略过了哪些；他自己的文件照样列出来', async () => {
      const { ctx, gh } = setup()
      gh.forks = [{ login: 'james', files: [{ filename: 'assignment-03/陈禹行作业/3.mems陀螺仪.md' }, { filename: 'assignment-03/assets/fig.png' }] }]
      gh.files.set(
        'james',
        new Map<string, string>([
          ...Array.from({ length: 600 }, (_, i): [string, string] => [`assignment-03/assets/.venv/lib/site/m${i}.py`, 'x']),
          ['assignment-03/陈禹行作业/3.mems陀螺仪.md', '# 陀螺仪'],
          ['assignment-03/陈禹行作业/.venv/bin/python', 'bin'],
          ['assignment-03/陈禹行作业/__pycache__/a.cpython-311.pyc', 'pyc'],
          ['assignment-03/.DS_Store', 'ds'],
          ['assignment-03/assets/fig.png', 'png'],
          ['assignment-03/assets/.DS_Store', 'ds'],
          ['assignment-03/node_modules/x/index.js', 'js']
        ])
      )
      await refreshClassmates(ctx)
      gh.calls.length = 0
      const folder = await classmateFolder(ctx, COURSE.id, 'james', 'assignment-03')
      // 按 zh-CN 排序：中文名在前
      expect(folder.files.map((f) => [f.path, f.changed])).toEqual([
        ['assignment-03/陈禹行作业/3.mems陀螺仪.md', true],
        ['assignment-03/assets/fig.png', true]
      ])
      expect(folder.skipped).toEqual(['assignment-03/陈禹行作业/__pycache__', 'assignment-03/陈禹行作业/.venv', 'assignment-03/assets/.venv', 'assignment-03/node_modules'])
      expect(folder.truncated).toBe(false)
      expect(gh.calls.filter((c) => /\.venv|node_modules|__pycache__/.test(decodeURIComponent(c.path)))).toEqual([])
    })

    it('子文件夹太多：最多请求 40 次 trees 接口，说明只列出了一部分', async () => {
      const { ctx, gh } = setup()
      gh.forks = [{ login: 'james', files: [] }]
      gh.files.set('james', new Map(Array.from({ length: 50 }, (_, i): [string, string] => [`assignment-01/q${String(i).padStart(2, '0')}/a/b.md`, `# ${i}`])))
      await refreshClassmates(ctx)
      gh.calls.length = 0
      const folder = await classmateFolder(ctx, COURSE.id, 'james', 'assignment-01')
      expect(treeCalls(gh.calls)).toHaveLength(40)
      expect(folder.truncated).toBe(true)
      expect(folder.files).toEqual([])
      expect(folder.skipped).toBeUndefined()
    })

    it('下载很慢但一直有数据：不中断（超过以前的 2 分钟也照样下载完）；30 秒没有新数据才算失败，说明下载了多少', async () => {
      const { ctx, gh } = await withAlice()
      const slow = trickle(12 * 256 * 1024)
      const stuck = trickle(1024 * 1024)
      gh.override = (path, signal) => (path.includes('photo.jpg') ? slow.respond(signal) : path.includes('stuck.png') ? stuck.respond(signal) : null)
      vi.useFakeTimers()
      // 以前的固定总时间（AbortSignal.timeout，2 分钟）在这里也会到点：回到那样就通不过
      fakeAbortTimeout()
      try {
        const served = serveClassmateFile(ctx, toClassmateFileUrl(COURSE.id, 'alice', 'assignment-01/photo.jpg'))
        // 4 分钟，每 20 秒来一点
        for (let i = 0; i < 12; i++) {
          await vi.advanceTimersByTimeAsync(20_000)
          slow.push(256 * 1024)
        }
        slow.end()
        const res = await served
        expect(res.status).toBe(200)
        expect((await res.arrayBuffer()).byteLength).toBe(12 * 256 * 1024)

        const prepared = prepareClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/stuck.png').then(
          () => 'ok',
          (err: Error) => err
        )
        await vi.advanceTimersByTimeAsync(10)
        stuck.push(100 * 1024)
        await vi.advanceTimersByTimeAsync(29_000)
        let settled = false
        void prepared.then(() => (settled = true))
        await vi.advanceTimersByTimeAsync(0)
        expect(settled).toBe(false)
        await vi.advanceTimersByTimeAsync(2_000)
        const err = await prepared
        expect(err).toBeInstanceOf(UserError)
        expect((err as Error).message).toBe('从 GitHub 下载「stuck.png」太慢，没下载完（已下载 100 KB / 1.0 MB），可以重试或在 GitHub 上查看')
      } finally {
        vi.useRealTimers()
        vi.restoreAllMocks()
      }
    })

    it('好几个图片 / PDF 在慢慢下载：最多同时下载 2 个，打开文本文件、列文件夹不用等它们', async () => {
      const { ctx, gh } = await withAlice()
      const big = Array.from({ length: 4 }, () => trickle(10))
      gh.override = (path, signal) => {
        const m = /\/big(\d)\.png/.exec(path)
        return m ? big[Number(m[1])].respond(signal) : null
      }
      const prepared = big.map((_, i) => prepareClassmateFile(ctx, COURSE.id, 'alice', `assignment-01/big${i}.png`))
      await new Promise((r) => setTimeout(r, 20))
      expect(gh.calls.filter((c) => c.path.includes('/big'))).toHaveLength(2)
      expect(await readClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/answer.md')).toMatchObject({ kind: 'text' })
      expect((await classmateFolder(ctx, COURSE.id, 'alice', 'assignment-01')).files.length).toBeGreaterThan(0)
      for (const b of big) {
        b.push(10)
        b.end()
      }
      expect(await Promise.all(prepared)).toEqual(big.map(() => ({ size: 10 })))
      expect(gh.calls.filter((c) => c.path.includes('/big'))).toHaveLength(4)
    })

    /** 结果或说明（被中断的是「已取消」） */
    const outcome = <T>(p: Promise<T>): Promise<T | string> => p.catch((err: Error) => err.message)
    const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 20))

    it('换了文件、关了弹窗：没人等的图片 / PDF 不再下载（排着队的不发请求），正在看的不用一直排在它们后面', async () => {
      const { ctx, gh } = await withAlice()
      const big = Array.from({ length: 3 }, () => trickle(10 * 1024 * 1024))
      const aborted: number[] = []
      gh.override = (path, signal) => {
        const m = /\/big(\d)\.pdf/.exec(path)
        if (!m) return null
        signal?.addEventListener('abort', () => aborted.push(Number(m[1])))
        return big[Number(m[1])].respond(signal)
      }
      const prepare = (name: string) => outcome(prepareClassmateFile(ctx, COURSE.id, 'alice', `assignment-01/${name}`))
      const [a, b, c] = ['big0.pdf', 'big1.pdf', 'big2.pdf'].map(prepare)
      await tick()
      expect(gh.calls.filter((x) => x.path.includes('/big'))).toHaveLength(2)
      big[0].push(1024)
      big[1].push(1024)
      // 还在排队的不要了：马上结束，之后也不请求
      cancelClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/big2.pdf')
      expect(await c).toBe('已取消')
      // 现在看的这张小图排在两个大文件后面
      const fig = prepareClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/assets/fig.png')
      await tick()
      expect(gh.calls.some((x) => x.path.includes('fig.png'))).toBe(false)
      // 前两个也没人看了：中断下载，空出名额
      cancelClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/big0.pdf')
      cancelClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/big1.pdf')
      expect(await fig).toEqual({ size: 8 })
      expect([await a, await b]).toEqual(['已取消', '已取消'])
      expect(aborted.sort()).toEqual([0, 1])
      expect(gh.calls.filter((x) => x.path.includes('/big2'))).toEqual([])
      // 已经有结果的、没在等的、非法路径：放手也没事
      cancelClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/assets/fig.png')
      cancelClassmateFile(ctx, COURSE.id, 'alice', '../x.png')
      // 再打开就重新下载
      big[0] = trickle(0)
      const again = prepare('big0.pdf')
      await tick()
      expect(gh.calls.filter((x) => x.path.includes('/big0'))).toHaveLength(2)
      cancelClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/big0.pdf')
      expect(await again).toBe('已取消')
    })

    it('页面上还在显示同一个图片（hwfile 也在等这个下载）：界面不等 prepare 了，照样下载完', async () => {
      const { ctx, gh } = await withAlice()
      const slow = trickle(4)
      gh.override = (path, signal) => (path.includes('photo.png') ? slow.respond(signal) : null)
      const prepared = outcome(prepareClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/photo.png'))
      const served = serveClassmateFile(ctx, toClassmateFileUrl(COURSE.id, 'alice', 'assignment-01/photo.png'))
      await tick()
      cancelClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/photo.png')
      await tick()
      slow.push(4)
      slow.end()
      const res = await served
      expect(res.status).toBe(200)
      expect((await res.arrayBuffer()).byteLength).toBe(4)
      expect(await prepared).toEqual({ size: 4 })
      expect(gh.calls.filter((x) => x.path.includes('photo.png'))).toHaveLength(1)
    })

    it('好几个大的文本文件在慢慢读：另外排队（最多 2 个），不占列文件夹的名额；同一个文件同时只读一次，换了文件就不再读', async () => {
      const { ctx, gh } = await withAlice()
      const data = Array.from({ length: 5 }, () => trickle(4 * 1024 * 1024))
      gh.override = (path, signal) => {
        const m = /\/data(\d)\.csv/.exec(path)
        return m ? data[Number(m[1])].respond(signal) : null
      }
      const read = (i: number) => outcome(readClassmateFile(ctx, COURSE.id, 'alice', `assignment-01/data${i}.csv`))
      const calls = (i: number): Call[] => gh.calls.filter((c) => c.path.includes(`/data${i}.csv`))
      const reads = [0, 1, 2, 3, 4].map(read)
      // A → B → A：还在读的 A 不再读第二次
      const again = read(0)
      await tick()
      expect(gh.calls.filter((c) => c.path.includes('/data'))).toHaveLength(2)
      // 同学的文件列表照样马上列出来（以前 4 个文本文件就把所有名额占满了）
      const listed = await Promise.race([
        classmateFolder(ctx, COURSE.id, 'alice', 'assignment-01').then((f) => f.files.length),
        new Promise((r) => setTimeout(() => r('还在等'), 1000))
      ])
      expect(listed).toBeGreaterThan(0)
      // 都不看了：在读的中断，排着队的拿掉，空出的名额给后面的
      for (const i of [0, 1, 2]) cancelClassmateFile(ctx, COURSE.id, 'alice', `assignment-01/data${i}.csv`)
      expect([await reads[0], await again, await reads[1], await reads[2]]).toEqual(['已取消', '已取消', '已取消', '已取消'])
      await tick()
      for (const i of [3, 4]) {
        data[i].push(`a,b\n${i}\n`)
        data[i].end()
      }
      expect(await reads[3]).toEqual({ kind: 'text', content: 'a,b\n3\n' })
      expect(await reads[4]).toEqual({ kind: 'text', content: 'a,b\n4\n' })
      expect([calls(0).length, calls(1).length, calls(2).length]).toEqual([1, 1, 0])
    })

    it('出错的响应（如 403）说明读到一半卡住：也是 30 秒没有新数据就算失败，不会一直等下去', async () => {
      const { ctx, gh } = await withAlice()
      const stuck = trickle(0, 403)
      // 不跟着 signal 中断的响应体
      gh.override = (path) => (path.includes('/git/trees/') ? stuck.respond() : null)
      vi.useFakeTimers()
      try {
        let got: Error | null | undefined
        void classmateFolder(ctx, COURSE.id, 'alice', 'assignment-01').then(
          () => (got = null),
          (err: Error) => (got = err)
        )
        await vi.advanceTimersByTimeAsync(31_000)
        expect(got?.message).toBe('从 GitHub 下载同学的文件列表太慢，没下载完（已下载 0 KB），可以重试')
      } finally {
        vi.useRealTimers()
      }
    })

    it('等不到 GitHub 回应：30 秒后说明超时（不是"连不上"），列文件夹、读文本也一样', async () => {
      const { ctx, gh } = await withAlice()
      const hang = (signal?: AbortSignal): Promise<Response> =>
        new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError'))))
      gh.override = (path, signal) => (path.includes('slow') ? hang(signal) : null)
      vi.useFakeTimers()
      try {
        const pdf = serveClassmateFile(ctx, toClassmateFileUrl(COURSE.id, 'alice', 'assignment-01/slow.pdf'))
        const md = readClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/slow.md').then(
          () => null,
          (err: Error) => err
        )
        const list = classmateFolder(ctx, COURSE.id, 'alice', 'slow-dir').then(
          () => null,
          (err: Error) => err
        )
        await vi.advanceTimersByTimeAsync(30_100)
        const res = await pdf
        expect(res.status).toBe(502)
        expect(await res.text()).toBe('从 GitHub 读取「slow.pdf」超时（30 秒没有回应），可以重试或在 GitHub 上查看')
        expect((await md)?.message).toBe('从 GitHub 读取「slow.md」超时（30 秒没有回应），可以重试或在 GitHub 上查看')
        // 列不出文件夹时界面上没有 GitHub 的链接
        expect((await list)?.message).toBe('从 GitHub 读取同学的文件列表超时（30 秒没有回应），可以重试')
      } finally {
        vi.useRealTimers()
      }
    })

    it('同一个文件同时请求几次（预览前的 prepare、Markdown 里的同一张图）只下载一次', async () => {
      const { ctx, gh } = await withAlice()
      const url = toClassmateFileUrl(COURSE.id, 'alice', 'assignment-01/assets/fig.png')
      const [a, b, c] = await Promise.all([
        prepareClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/assets/fig.png'),
        serveClassmateFile(ctx, url),
        serveClassmateFile(ctx, url)
      ])
      expect(a).toEqual({ size: 8 })
      expect([b.status, c.status]).toEqual([200, 200])
      expect(gh.calls).toHaveLength(1)
    })

    it('prepare：读不到时给出中文说明（找不到、太大、被限流、不是图片 / PDF）', async () => {
      const { ctx, gh } = await withAlice()
      await expect(prepareClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/missing.png')).rejects.toThrow('读取同学的文件：找不到，可能同学刚刚改动过，刷新后再试')
      await expect(prepareClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/page.html')).rejects.toThrow('这种文件不能在应用里预览')
      gh.override = (path) => (path.includes('big.pdf') ? new Response('x', { status: 200, headers: { 'content-length': String(26 * 1024 * 1024) } }) : null)
      await expect(prepareClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/big.pdf')).rejects.toThrow('「big.pdf」文件太大（超过 25 MB），不在应用里预览')
      gh.override = (path) => (path.includes('fig.png') ? json(429, { message: 'Too many requests' }, { 'retry-after': '60' }) : null)
      await expect(prepareClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/assets/fig.png')).rejects.toThrow(/请求次数已达上限/)
    })

    it('太大的预览不下载完', async () => {
      const { ctx, gh } = await withAlice()
      gh.override = (path) => (path.includes('big.pdf') ? new Response('x', { status: 200, headers: { 'content-length': String(26 * 1024 * 1024) } }) : null)
      expect((await serveClassmateFile(ctx, toClassmateFileUrl(COURSE.id, 'alice', 'assignment-01/big.pdf'))).status).toBe(413)
      gh.override = (path) => (path.includes('big.md') ? new Response('x', { status: 200, headers: { 'content-length': String(6 * 1024 * 1024) } }) : null)
      expect(await readClassmateFile(ctx, COURSE.id, 'alice', 'assignment-01/big.md')).toEqual({ kind: 'binary', size: 6 * 1024 * 1024 })
    })
  })
})
