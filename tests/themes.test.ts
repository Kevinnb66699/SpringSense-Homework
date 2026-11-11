// 主题工坊（#46）和内置主题：正文的读写和严格校验（隐藏块、CSS 代码块、字节数）、60 KB 上限、发布和套用时的「不能引用网上的地址」、
// 👍（reactions）的解析、预览颜色（只认颜色的写法）；读写 GitHub（假的接口）：ETag、还没开放、没 Token 只读、自己点过的 👍、点 / 取消、
// 写后读跟不上时的本地叠加、发布（没收到回复时不发第二次）、发布的人 / 管理员更新和删除、别人不能改。内置的 Claude 风格本身也查一遍
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { customCssBytes } from '@shared/customCss'
import {
  canEditTheme,
  GITHUB_BODY_MAX,
  issueLikes,
  myLikeId,
  normalizeThemeCss,
  parseThemeBlock,
  reactionId,
  readThemeFields,
  safeColor,
  THEME_CSS_MAX_BYTES,
  THEME_DESC_MAX,
  THEME_NAME_MAX,
  THEMES_REPO,
  themeBodyError,
  themeCssError,
  themeCssFromBody,
  themeFieldsError,
  themeFromIssue,
  themeIssueBody,
  themePreview,
  themeRemoteError,
  themeWriteHint,
  viewerLikes,
  type ThemeBlock
} from '@shared/themes'
import { closeTheme, editTheme, likeTheme, listThemes, publishTheme, themeCss, themesRepo } from '../src/main/core/themes'
import { createFakeThemes } from './helpers/fakeThemesGithub'
import { makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const CSS = ':root[data-theme="light"] {\n  --ss-primary: #d6455d !important;\n  --ss-paper: #fbf7ef !important;\n}\n'
const block = (css: string, patch: Partial<ThemeBlock> = {}): ThemeBlock => ({ name: '玫瑰', description: '粉色的强调色', updatedAt: '2026-11-10T08:00:00.000Z', bytes: customCssBytes(css), ...patch })
const issue = (body: string, patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  number: 7,
  state: 'open',
  user: { login: 'alice' },
  created_at: '2026-11-10T08:00:00Z',
  body,
  reactions: { '+1': 3, total_count: 4 },
  ...patch
})
const CLAUDE = readFileSync(join(__dirname, '..', 'src', 'renderer', 'src', 'theme', 'builtinThemes', 'claude.css'), 'utf8')

describe('正文：读写和严格校验', () => {
  it('正文 = 介绍 + CSS（各在代码块里）+ 隐藏块，读回来一样；标题就是名称', () => {
    const body = themeIssueBody(block(CSS), CSS)
    expect(body).toMatch(/^```text\n粉色的强调色\n```\n/)
    expect(body).toContain('```css\n' + CSS + '\n```')
    expect(parseThemeBlock(body)).toEqual(block(CSS))
    expect(themeCssFromBody(body)).toBe(CSS)
    const got = themeFromIssue(issue(body), THEMES_REPO)!
    expect(got.css).toBe(CSS)
    expect(got.item).toMatchObject({ number: 7, name: '玫瑰', author: 'alice', likes: 3, liked: false, cssError: null, url: `https://github.com/${THEMES_REPO}/issues/7` })
    // 没有介绍
    expect(themeIssueBody(block(CSS, { description: '' }), CSS)).toMatch(/^（没有介绍）\n/)
  })

  it('名称、介绍、CSS 里有「-->」、反引号、@、HTML、```css：不会提前结束注释、不会跑出代码块，读回来原样', () => {
    const css = '/* ```` 四个反引号 ``` */\na::after { content: "-->"; }\n```css\nb { color: red }\n```\n'
    const b = block(css, { name: 'a --> b <!-- c', description: '@someone <script>x</script>\n```css\nnot { this: one }\n```' })
    const body = themeIssueBody(b, css)
    expect(parseThemeBlock(body)).toEqual(b)
    expect(themeCssFromBody(body)).toBe(css)
    // 隐藏块里没有原样的 < > &；代码块的围栏比里面最长的反引号还长
    expect(body.split('\n').at(-1)!.slice(4, -4)).not.toMatch(/[<>&]/)
    expect(body).toContain('`````css\n/* ````')
    expect(body).toContain('````text\n@someone')
    expect(themeFromIssue(issue(body), THEMES_REPO)?.css).toBe(css)
  })

  it('在 GitHub 网页上改过：换行变成 \\r\\n 照样读；CSS 改了（字节数对不上）、隐藏块坏了整条不要', () => {
    const body = themeIssueBody(block(CSS), CSS)
    expect(themeFromIssue(issue(body.replace(/\n/g, '\r\n')), THEMES_REPO)?.css).toBe(CSS)
    expect(themeFromIssue(issue(body.replace('#d6455d', '#d6455d00')), THEMES_REPO)).toBeNull()
    expect(themeFromIssue(issue(body.replace('springsense-theme v1', 'springsense-theme v2')), THEMES_REPO)).toBeNull()
    expect(themeFromIssue(issue(body.replace(/```css[\s\S]*?\n```\n/, '')), THEMES_REPO)).toBeNull()
    // PR、关掉的、用户名不对、编号不对、时间不对
    expect(themeFromIssue(issue(body, { pull_request: {} }), THEMES_REPO)).toBeNull()
    expect(themeFromIssue(issue(body, { state: 'closed' }), THEMES_REPO)).toBeNull()
    expect(themeFromIssue(issue(body, { user: { login: '<img>' } }), THEMES_REPO)).toBeNull()
    expect(themeFromIssue(issue(body, { number: 0 }), THEMES_REPO)).toBeNull()
    expect(themeFromIssue(issue(body, { created_at: 'yesterday' }), THEMES_REPO)).toBeNull()
    expect(themeFromIssue(issue('随便问个问题'), THEMES_REPO)).toBeNull()
    expect(themeFromIssue(null, THEMES_REPO)).toBeNull()
    // 有几个隐藏块时用最后一个
    const twice = `${themeIssueBody(block(CSS, { name: '旧的' }), CSS)}\n${themeIssueBody(block(CSS), CSS)}`
    expect(parseThemeBlock(twice)?.name).toBe('玫瑰')
  })

  it('隐藏块严格校验：名称、介绍、时间、字节数', () => {
    const raw = (patch: Record<string, unknown>): string => `<!-- springsense-theme v1 ${JSON.stringify({ ...block(CSS), ...patch })} -->`
    expect(parseThemeBlock(raw({}))).toEqual(block(CSS))
    for (const bad of [
      { name: '' },
      { name: 'x'.repeat(THEME_NAME_MAX + 1) },
      { name: '两行\n名称' },
      { name: 3 },
      { description: 'x'.repeat(THEME_DESC_MAX + 1) },
      { description: 'a\u0007b' },
      { updatedAt: 'yesterday' },
      { bytes: 0 },
      { bytes: THEME_CSS_MAX_BYTES + 1 },
      { bytes: 1.5 }
    ])
      expect(parseThemeBlock(raw(bad)), JSON.stringify(bad)).toBeNull()
    expect(parseThemeBlock(raw({ name: 'x'.repeat(THEME_NAME_MAX) }))).not.toBeNull()
    expect(parseThemeBlock('<!-- springsense-theme v1 {nope} -->')).toBeNull()
    expect(parseThemeBlock(`<!-- springsense-theme v1 {"x":"${'a'.repeat(5000)}"} -->`)).toBeNull()
    // 不认识的字段不带着走
    expect(parseThemeBlock(raw({ evil: '<b>' }))).toEqual(block(CSS))
  })

  it('名称、介绍：去掉两头空白，名称 1–40 个字不能换行，介绍最多 200 个字（换行统一成 \\n）', () => {
    expect(readThemeFields({ name: ' 玫瑰 ', description: 'a\r\nb ' })).toEqual({ name: '玫瑰', description: 'a\nb' })
    expect(readThemeFields({ name: '玫'.repeat(THEME_NAME_MAX), description: '介'.repeat(THEME_DESC_MAX) })).not.toBeNull()
    for (const bad of [{ name: '', description: '' }, { name: '  ', description: '' }, { name: 'a\nb', description: '' }, { name: 'a', description: 'x'.repeat(201) }, { name: 'a' }, null])
      expect(readThemeFields(bad), JSON.stringify(bad)).toBeNull()
    expect(themeFieldsError({ name: '', description: '' })).toBe('主题名称不能空')
    expect(themeFieldsError({ name: 'x'.repeat(41), description: '' })).toMatch(/最多 40 个字/)
    expect(themeFieldsError({ name: 'ok', description: 'x'.repeat(201) })).toMatch(/最多 200 个字/)
    expect(themeFieldsError({ name: 'ok', description: '' })).toBeNull()
  })
})

describe('CSS：60 KB 上限、不能引用网上的地址', () => {
  it('最多 60 KB（按 UTF-8 的字节数，中文 3 个字节）；空的、有 \\0 的不行', () => {
    expect(themeCssError('a'.repeat(THEME_CSS_MAX_BYTES))).toBeNull()
    expect(themeCssError('a'.repeat(THEME_CSS_MAX_BYTES + 1))).toMatch(/^主题的 CSS 最多 60 KB，现在 60\.1 KB/)
    expect(themeCssError('/*' + '主'.repeat(20481) + '*/')).toMatch(/最多 60 KB/)
    expect(themeCssError('')).toMatch(/还没有 CSS/)
    expect(themeCssError('  \n')).toMatch(/还没有 CSS/)
    expect(themeCssError('a\0b')).toMatch(/不是文本/)
    expect(themeCssError(3)).toMatch(/只能是文字/)
    expect(normalizeThemeCss('a\r\nb\rc')).toBe('a\nb\nc')
  })

  it('和自定义 CSS 同一套检查：url()、转义写的、// 开头的、字符串里的网址都不行；data: 和相对地址可以', () => {
    for (const bad of ['a { background: url(https://x.example/a.png) }', 'a { background: \\75rl(\\68ttps://x.example) }', 'a { background: url(//x.example/a) }', ':root { --u: "https://x.example" }'])
      expect(themeCssError(bad), bad).toMatch(/^自定义 CSS 不能引用网上的地址：/)
    expect(themeCssError('a { background: url(data:image/png;base64,AAAA) }')).toBeNull()
    expect(themeCssError('a { background: url(img/a.png) }')).toBeNull()
  })

  it('正文太长（反引号太多，围栏比 GitHub 的上限还长）：发布前就报错', () => {
    const css = `/* ${'`'.repeat(THEME_CSS_MAX_BYTES - 10)} */`
    expect(themeCssError(css)).toBeNull()
    expect(themeBodyError(themeIssueBody(block(css), css))).toMatch(/最多 65536 个字/)
    expect(themeBodyError(themeIssueBody(block(CSS), CSS))).toBeNull()
    expect(GITHUB_BODY_MAX).toBe(65536)
  })
})

describe('👍 和预览颜色', () => {
  it('issue 上的 👍 个数、一页 reactions 里自己点的那个', () => {
    expect(issueLikes({ reactions: { '+1': 5 } })).toBe(5)
    expect(issueLikes({ reactions: { '+1': -1 } })).toBe(0)
    expect(issueLikes({ reactions: { '+1': '5' } })).toBe(0)
    expect(issueLikes({})).toBe(0)
    const page = [
      { id: 1, user: { login: 'bob' }, content: '+1' },
      { id: 2, user: { login: 'Alice' }, content: 'heart' },
      { id: 3, user: { login: 'Alice' }, content: '+1' },
      { id: 'x', user: { login: 'alice' }, content: '+1' }
    ]
    expect(myLikeId(page, 'alice')).toBe(3)
    expect(myLikeId(page, 'carol')).toBeNull()
    expect(myLikeId({}, 'alice')).toBeNull()
    // GraphQL 问的一批（别名 t<编号>）：点过、没点过；不在的（null）、格式不对的不算（按之前知道的）
    const graphql = {
      data: {
        repository: {
          t1: { reactionGroups: [{ content: 'HEART', viewerHasReacted: true }, { content: 'THUMBS_UP', viewerHasReacted: true }] },
          t2: { reactionGroups: [{ content: 'THUMBS_UP', viewerHasReacted: false }] },
          t3: { reactionGroups: [] },
          t4: null,
          t5: { reactionGroups: 'x' },
          t6: { reactionGroups: [{ content: 'THUMBS_UP', viewerHasReacted: 'true' }] }
        }
      },
      errors: [{ type: 'NOT_FOUND', path: ['repository', 't4'] }]
    }
    expect([...viewerLikes(graphql, [1, 2, 3, 4, 5, 6, 7])]).toEqual([
      [1, true],
      [2, false],
      [3, false],
      [6, false]
    ])
    expect(viewerLikes({ data: { repository: null } }, [1]).size).toBe(0)
    expect(viewerLikes(null, [1]).size).toBe(0)
    expect(reactionId({ id: 9, content: '+1' })).toBe(9)
    expect(reactionId({ id: 9, content: '-1' })).toBeNull()
    expect(reactionId({ id: -1, content: '+1' })).toBeNull()
  })

  it('预览：页面上的从 :root / [data-theme] 里取（写明深浅的优先），var() 换掉，导航栏从写着 rail 的选择器里取；不是颜色的不要', () => {
    const p = themePreview(CLAUDE)
    expect(p.light).toEqual({ paper: '#faf9f5', surface: '#fffefb', primary: '#d97757', text: '#141413', rail: 'rgb(38 38 36 / .94)' })
    // 深色时内容区不改：只有导航栏
    expect(p.dark).toEqual({ paper: null, surface: null, primary: null, text: null, rail: 'rgb(38 38 36 / .94)' })
    const q = themePreview(
      ':root { --a: #111; --ss-text: var(--a); --ss-surface: var(--missing, #222); }\n[data-theme=dark] { --ss-paper: #000 }\n:root[data-theme="light"] { --ss-paper: #fff !important }\n' +
        '/* :root { --ss-primary: #f00 } */ :root { --ss-primary: url(https://x.example/a.png); --ss-rail: expression(alert(1)) }\n@media (min-width: 1px) { :root { --ss-surface: hsl(0 0% 50%) } }'
    )
    expect(q.light).toEqual({ paper: '#fff', surface: 'hsl(0 0% 50%)', primary: null, text: '#111', rail: null })
    expect(q.dark.paper).toBe('#000')
    for (const ok of ['#abc', 'rgb(1 2 3 / .5)', 'oklch(70% 0.1 30)', 'color(display-p3 1 0 0)', 'tomato']) expect(safeColor(ok), ok).toBe(true)
    for (const bad of ['url(x)', 'var(--x)', 'rgb(1, url(x))', 'inherit', 'transparent', 'red; background: url(x)', '#12', null]) expect(safeColor(bad), String(bad)).toBe(false)
  })

  it('内置的 Claude 风格：能套用（不引用网上的地址、不超过 60 KB），开头写着作者 zMr2010 和 issue #46', () => {
    expect(themeCssError(CLAUDE)).toBeNull()
    expect(CLAUDE).toMatch(/^\/\*[\s\S]*zMr2010[\s\S]*issues\/46[\s\S]*?\*\//)
    expect(CLAUDE).not.toMatch(/@import|@font-face|url\(/i)
  })

  it('谁能发布、点 👍，谁能更新、删除', () => {
    expect(themeWriteHint({ hasToken: false, tokenUnreadable: false, scopes: [] })).toMatch(/连接 GitHub Token 后才能发布主题/)
    expect(themeWriteHint({ hasToken: false, tokenUnreadable: true, scopes: [] })).toMatch(/读不出来/)
    expect(themeWriteHint({ hasToken: true, tokenUnreadable: false, scopes: ['read:user'] })).toMatch(/public_repo/)
    expect(themeWriteHint({ hasToken: true, tokenUnreadable: false, scopes: ['repo'] })).toBeNull()
    expect(themeWriteHint({ hasToken: true, tokenUnreadable: false, scopes: [] })).toBeNull()
    expect(canEditTheme({ login: 'Alice', admin: false }, 'alice')).toBe(true)
    expect(canEditTheme({ login: 'bob', admin: false }, 'alice')).toBe(false)
    expect(canEditTheme({ login: 'bob', admin: true }, 'alice')).toBe(true)
    expect(canEditTheme({ login: null, admin: true }, 'alice')).toBe(false)
  })
})

// ---------------- 读写 GitHub（假的接口） ----------------

describe('主题工坊：读写 GitHub', () => {
  let root = ''
  afterEach(() => {
    vi.restoreAllMocks()
    removeDir(root)
  })

  function setup(login: string | null, opts: { scopes?: string[] } = {}): { ctx: TestContext; fake: ReturnType<typeof createFakeThemes> } {
    root = makeTempDir('themes-')
    const fake = createFakeThemes({ repo: THEMES_REPO, tokens: { 'tok-alice': 'alice', 'tok-bob': 'bob', 'tok-admin': 'Kevinnb66699' }, admins: ['Kevinnb66699'] })
    const ctx = testContext(root, { fetch: fake.fetch, githubApiBase: 'https://api.test' })
    switchUser(ctx, login, opts.scopes)
    return { ctx, fake }
  }
  function switchUser(ctx: TestContext, login: string | null, scopes = ['public_repo']): void {
    const token = login === 'Kevinnb66699' ? 'tok-admin' : login ? `tok-${login}` : null
    ctx.config.update((c) => {
      c.github = { tokenEnc: token ? ctx.secrets.encrypt(token) : null, tokenSource: token ? 'manual' : null, login, scopes: token ? scopes : [] }
    })
  }
  const later = (ms: number): void => {
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + ms)
  }

  it('仓库是默认的那个；SPRINGSENSE_THEMES_REPO 能换（不合法的不认）', () => {
    expect(themesRepo({})).toBe(THEMES_REPO)
    expect(themesRepo({ SPRINGSENSE_THEMES_REPO: 'Kevinnb66699/homework-app-test' })).toBe('Kevinnb66699/homework-app-test')
    expect(themesRepo({ SPRINGSENSE_THEMES_REPO: '../../x' })).toBe(THEMES_REPO)
  })

  it('没有 Token 也能看、拿 CSS：仓库不存在 = 还没开放；👍 多的在前；带 ETag 再读，5 分钟内不再问；连不上、次数用完了用之前读到的', async () => {
    const { ctx, fake } = setup(null)
    fake.gh.exists = false
    expect((await listThemes(ctx)).state).toBe('closed')
    fake.gh.exists = true
    fake.seed('alice', { name: '玫瑰', description: '' }, CSS, ['bob'])
    fake.seed('bob', { name: '夜航', description: '深色' }, ':root { --ss-primary: #4a6cf7 !important; }', ['alice', 'carol'])
    fake.seed('carol', { name: '新的', description: '' }, ':root { --ss-primary: #2a9d8f !important; }')
    // 格式不对的 issue 不显示
    fake.gh.issues.push({ ...fake.gh.issues[0], number: 4, body: '随便问个问题', likes: [] })
    const list = await listThemes(ctx, { force: true })
    expect(list.state).toBe('ok')
    expect(list.items.map((i) => [i.name, i.likes, i.liked])).toEqual([
      ['夜航', 2, false],
      ['玫瑰', 1, false],
      ['新的', 0, false]
    ])
    expect(list.viewer).toEqual({ login: null, canWrite: false, writeHint: expect.stringMatching(/连接 GitHub Token/), admin: false })
    // 没 Token 时不读 👍（看不出自己点没点，也点不了）
    expect(fake.gh.calls.some((c) => c.path.includes('/reactions'))).toBe(false)
    expect(fake.gh.calls.every((c) => c.who === null)).toBe(true)
    expect(await themeCss(ctx, 1)).toBe(CSS)
    // 5 分钟内不再问；force 时带 If-None-Match，没变回 304
    const before = fake.gh.calls.length
    await listThemes(ctx)
    expect(fake.gh.calls.length).toBe(before)
    later(4 * 60_000)
    await listThemes(ctx)
    expect(fake.gh.calls.length).toBe(before)
    later(5 * 60_000 + 1)
    await listThemes(ctx)
    expect(fake.gh.calls.at(-1)).toMatchObject({ status: 304 })
    expect(fake.gh.calls.at(-1)!.ifNoneMatch).toBeTruthy()
    fake.gh.offline = true
    const stale = await listThemes(ctx, { force: true })
    expect(stale.items).toHaveLength(3)
    expect(stale.stale).toBe('无法连接 GitHub，请检查网络后重试')
    fake.gh.offline = false
    fake.gh.rateLimited = true
    expect((await listThemes(ctx, { force: true })).stale).toMatch(/^GitHub 接口的请求次数用完了，约 \d\d:\d\d 恢复（没连接 GitHub Token 时每小时只有 60 次/)
    // 写不了：说原因，不发请求
    fake.gh.rateLimited = false
    const n = fake.gh.calls.length
    await expect(publishTheme(ctx, { name: '我的', description: '', css: CSS })).rejects.toThrow(/连接 GitHub Token 后才能发布主题/)
    await expect(likeTheme(ctx, 1, true)).rejects.toThrow(/连接 GitHub Token/)
    expect(fake.gh.calls.slice(n).filter((c) => c.method !== 'GET')).toEqual([])
  })

  it('有 Token：有 👍 的主题一次 GraphQL 问自己点没点过（列表不再每个主题读一次 reactions），点 / 取消，读接口跟不上时一分钟内用本地的', async () => {
    const { ctx, fake } = setup('alice')
    fake.seed('bob', { name: '夜航', description: '' }, CSS, ['alice', 'carol'])
    fake.seed('bob', { name: '晨光', description: '' }, CSS)
    let list = await listThemes(ctx)
    expect(list.items.map((i) => [i.name, i.likes, i.liked])).toEqual([
      ['夜航', 2, true],
      ['晨光', 0, false]
    ])
    // 只问了有 👍 的那一个，一次 GraphQL；读列表时不读 reactions
    const graphql = fake.gh.calls.filter((c) => c.path === '/graphql')
    expect(graphql).toHaveLength(1)
    expect(graphql[0]).toMatchObject({ method: 'POST', who: 'alice', body: { variables: { owner: 'Kevinnb66699', name: 'SpringSense-Homework-Themes' } } })
    const query = (graphql[0].body as { query: string }).query
    expect(query).toContain('t1: issue(number: 1) { reactionGroups { content viewerHasReacted } }')
    expect(query).not.toContain('number: 2)')
    expect(fake.gh.calls.some((c) => c.path.includes('/reactions'))).toBe(false)
    expect(list.viewer).toMatchObject({ login: 'alice', canWrite: true, admin: false })
    // 点 👍：读接口跟不上（还是点之前的）
    fake.freeze()
    expect(await likeTheme(ctx, 2, true)).toMatchObject({ number: 2, likes: 1, liked: true })
    expect(fake.gh.issues[1].likes.map((r) => r.login)).toEqual(['alice'])
    list = await listThemes(ctx, { force: true })
    expect(list.items.find((i) => i.number === 2)).toMatchObject({ likes: 1, liked: true })
    // 刚点的马上取消：读到的 👍 里还没有它，用点的时候 GitHub 回的 id
    expect(await likeTheme(ctx, 2, false)).toMatchObject({ likes: 0, liked: false })
    expect(fake.gh.issues[1].likes).toEqual([])
    expect(fake.gh.calls.at(-1)).toMatchObject({ method: 'DELETE', status: 204 })
    // 取消列表里读到点过的（GraphQL 不给 reaction 的 id）：先在它的 👍 里找自己点的那个（+1 编码好），再删
    expect(await likeTheme(ctx, 1, false)).toMatchObject({ likes: 1, liked: false })
    expect(fake.gh.calls.filter((c) => c.path.includes('/reactions') && c.method === 'GET').map((c) => c.path)).toEqual([`/repos/${THEMES_REPO}/issues/1/reactions?content=%2B1&per_page=100&page=1`])
    expect(fake.gh.issues[0].likes.map((r) => r.login)).toEqual(['carol'])
    fake.unfreeze()
    later(61_000)
    list = await listThemes(ctx, { force: true })
    expect(list.items.map((i) => [i.number, i.likes, i.liked])).toEqual([
      [1, 1, false],
      [2, 0, false]
    ])
    // 之前就点过（这边没读到）：GitHub 回 200，个数不多加
    fake.gh.issues[1].likes.push({ id: 1, login: 'alice' })
    expect(await likeTheme(ctx, 2, true)).toMatchObject({ likes: 0, liked: true })
    expect(fake.gh.issues[1].likes).toHaveLength(1)
  })

  it('有 👍 的主题很多：GraphQL 每批 100 个，几批一起发（列表只多等一次往返）；一批出错只是那几个看不出点没点过', async () => {
    const { ctx, fake } = setup('alice')
    for (let i = 0; i < 150; i++) fake.seed('bob', { name: `主题 ${i + 1}`, description: '' }, CSS, i % 2 ? ['alice'] : ['carol'])
    const list = await listThemes(ctx)
    expect(list.items).toHaveLength(150)
    expect(list.items.filter((i) => i.liked).map((i) => i.number).sort((a, b) => a - b)).toEqual(Array.from({ length: 75 }, (_, i) => (i + 1) * 2))
    const graphql = fake.gh.calls.filter((c) => c.path === '/graphql')
    expect(graphql.map((c) => ((c.body as { query: string }).query.match(/: issue\(/g) ?? []).length)).toEqual([100, 50])
    expect(fake.gh.calls.some((c) => c.path.includes('/reactions'))).toBe(false)
    // GraphQL 出错（次数用完了）：列表照样有，点过的还按之前知道的
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    fake.gh.calls.length = 0
    ctx.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
      String(input).endsWith('/graphql') ? new Response('{"message":"API rate limit exceeded"}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }) : fake.fetch(input, init)) as typeof fetch
    const again = await listThemes(ctx, { force: true })
    expect(again.items.filter((i) => i.liked)).toHaveLength(75)
    expect(errors).toHaveBeenCalledWith('[themes] 读 👍 失败:', expect.anything())
  })

  it('列表读到一半（等着问 👍 的时候）正好更新完、删完：读完的列表不拿开始读时的样子盖掉（套用拿到的是新的 CSS，删掉的不回来）', async () => {
    const { ctx, fake } = setup('alice')
    const css2 = ':root { --ss-primary: #2a9d8f !important; }\n'
    fake.seed('alice', { name: '玫瑰', description: '' }, CSS, ['bob'])
    fake.seed('alice', { name: '夜航', description: '' }, CSS, ['bob'])
    await listThemes(ctx)
    // 下一次问 👍 卡住，等放行
    let reached: () => void = () => {}
    const atGraphql = new Promise<void>((r) => (reached = r))
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    ctx.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/graphql')) {
        reached()
        await gate
      }
      return fake.fetch(input, init)
    }) as typeof fetch
    const reading = listThemes(ctx, { force: true })
    await atGraphql
    await editTheme(ctx, 1, { name: '玫瑰 2', description: '新的', css: css2 })
    await closeTheme(ctx, 2)
    release()
    expect((await reading).items.map((i) => [i.number, i.name])).toEqual([[1, '玫瑰 2']])
    expect(await themeCss(ctx, 1)).toBe(css2)
    await expect(themeCss(ctx, 2)).rejects.toThrow(/已经不在了/)
    // 30 秒内再打开（不重新读）：还是新的
    expect((await listThemes(ctx)).items.map((i) => [i.name, i.description])).toEqual([['玫瑰 2', '新的']])
  })

  it('刚发布的读接口还读不到（404）：马上更新、删除照样能成（用发布时 GitHub 回的那份），不说「已经不在了」；一分钟后还读不到才算不在了', async () => {
    const { ctx, fake } = setup('alice')
    await listThemes(ctx)
    fake.freeze()
    const item = await publishTheme(ctx, { name: '玫瑰', description: '', css: CSS })
    const edited = await editTheme(ctx, item.number, { name: '玫瑰（改）', description: '改了个错字' })
    expect(edited).toMatchObject({ number: item.number, name: '玫瑰（改）', author: 'alice' })
    expect(fake.gh.issues[0]).toMatchObject({ title: '玫瑰（改）' })
    expect(fake.gh.calls.filter((c) => c.path === `/repos/${THEMES_REPO}/issues/${item.number}` && c.method === 'GET').map((c) => c.status)).toEqual([404])
    await closeTheme(ctx, item.number)
    expect(fake.gh.issues[0]).toMatchObject({ state: 'closed' })
    // 别人的、或者发布了一分钟还读不到：那就是不在了
    const other = await publishTheme(ctx, { name: '夜航', description: '', css: CSS })
    later(61_000)
    await expect(editTheme(ctx, other.number, { name: '夜航 2', description: '' })).rejects.toThrow(/已经不在了/)
    expect(fake.gh.issues[1].title).toBe('夜航')
  })

  it('发布：正文按格式写好（标题 = 名称），列表跟不上时放在最前面；网上的地址、太大的不发；没收到回复时再发布先找上次的', async () => {
    const { ctx, fake } = setup('alice')
    fake.seed('bob', { name: '夜航', description: '' }, CSS, ['carol'])
    await listThemes(ctx)
    fake.freeze()
    const item = await publishTheme(ctx, { name: ' 玫瑰 ', description: '粉色\r\n的', css: CSS.replace(/\n/g, '\r\n') })
    expect(item).toMatchObject({ number: 2, name: '玫瑰', description: '粉色\n的', author: 'alice', likes: 0, bytes: customCssBytes(CSS) })
    const sent = fake.gh.issues[1]
    expect(sent.title).toBe('玫瑰')
    expect(themeCssFromBody(sent.body)).toBe(CSS)
    expect(parseThemeBlock(sent.body)).toMatchObject({ name: '玫瑰', description: '粉色\n的' })
    let list = await listThemes(ctx, { force: true })
    expect(list.items.map((i) => i.name)).toEqual(['玫瑰', '夜航'])
    expect(await themeCss(ctx, 2)).toBe(CSS)
    fake.unfreeze()
    // 网上的地址、太大的、名称不对的：报错，不发请求
    const n = fake.gh.calls.length
    await expect(publishTheme(ctx, { name: 'x', description: '', css: 'a { background: url(https://x.example/a.png) }' })).rejects.toThrow(/不能引用网上的地址/)
    await expect(publishTheme(ctx, { name: 'x', description: '', css: 'a'.repeat(THEME_CSS_MAX_BYTES + 1) })).rejects.toThrow(/最多 60 KB/)
    await expect(publishTheme(ctx, { name: '', description: '', css: CSS })).rejects.toThrow(/名称必填/)
    await expect(publishTheme(ctx, { name: 'x', description: '', css: '' })).rejects.toThrow(/还没有 CSS/)
    expect(fake.gh.calls.length).toBe(n)
    // 发出去了、回复没收到：再点「发布」先在列表里找到上次那条，不发第二条
    fake.gh.lostReply = true
    await expect(publishTheme(ctx, { name: '超时的', description: '', css: CSS })).rejects.toThrow('无法连接 GitHub')
    expect(fake.gh.issues).toHaveLength(3)
    expect((await publishTheme(ctx, { name: '超时的', description: '', css: CSS })).number).toBe(3)
    expect(fake.gh.issues).toHaveLength(3)
    // 没有 public_repo 权限的 classic Token：先说原因
    switchUser(ctx, 'alice', ['read:user'])
    await expect(publishTheme(ctx, { name: 'y', description: '', css: CSS })).rejects.toThrow(/没有 public_repo 权限/)
  })

  it('套用（拿 CSS）时再查一遍：在 GitHub 网页上改成引用网上地址的，列表里标出来，拿不到', async () => {
    const { ctx, fake } = setup(null)
    const bad = 'a { background: url(https://x.example/a.png) }'
    fake.seed('mallory', { name: '坏的', description: '' }, bad)
    const list = await listThemes(ctx)
    // 说给看的人听（不是作者，改不了它）：不教他换成 data: 地址
    expect(list.items[0].cssError).toBe('这个主题引用了网上的地址（https://x.example/a.png），可能是在 GitHub 网页上改过')
    expect(themeRemoteError(bad)).toBe(list.items[0].cssError)
    expect(themeRemoteError(CSS)).toBeNull()
    expect(themeRemoteError(`a { background: url(https://x.example/${'a'.repeat(80)}) }`)).toMatch(/^这个主题引用了网上的地址（https:\/\/x\.example\/a+…）/)
    await expect(themeCss(ctx, 1)).rejects.toThrow('这个主题引用了网上的地址（https://x.example/a.png），可能是在 GitHub 网页上改过')
    await expect(themeCss(ctx, 99)).rejects.toThrow(/已经不在了/)
  })

  it('更新、删除：发布的人能（CSS 不传就不变）、管理员能、别人不能；删掉的从列表里拿掉', async () => {
    const { ctx, fake } = setup('alice')
    const css2 = ':root { --ss-primary: #2a9d8f !important; }\n'
    fake.seed('alice', { name: '玫瑰', description: '旧的介绍' }, CSS, ['bob'])
    fake.seed('bob', { name: '夜航', description: '' }, CSS)
    await listThemes(ctx)
    // 名称、介绍；CSS 不变
    fake.freeze()
    const edited = await editTheme(ctx, 1, { name: '玫瑰 2', description: '新的介绍' })
    expect(edited).toMatchObject({ name: '玫瑰 2', description: '新的介绍', likes: 1 })
    expect(themeCssFromBody(fake.gh.issues[0].body)).toBe(CSS)
    expect(fake.gh.issues[0].title).toBe('玫瑰 2')
    // 读接口跟不上：用刚写的
    expect((await listThemes(ctx, { force: true })).items.find((i) => i.number === 1)?.name).toBe('玫瑰 2')
    fake.unfreeze()
    // 换 CSS
    await editTheme(ctx, 1, { name: '玫瑰 2', description: '新的介绍', css: css2 })
    expect(themeCssFromBody(fake.gh.issues[0].body)).toBe(css2)
    expect(await themeCss(ctx, 1)).toBe(css2)
    await expect(editTheme(ctx, 1, { name: '玫瑰 2', description: '新的介绍' })).rejects.toThrow('没有改动')
    await expect(editTheme(ctx, 1, { name: '玫瑰 3', description: '', css: 'a { b: url(//x.example) }' })).rejects.toThrow(/网上的地址/)
    // 别人的：不能改、不能删（不发写请求）
    const n = fake.gh.calls.length
    await expect(editTheme(ctx, 2, { name: '改别人的', description: '' })).rejects.toThrow('只有发布这个主题的人和主题工坊的管理员能改它')
    await expect(closeTheme(ctx, 2)).rejects.toThrow('只有发布这个主题的人和主题工坊的管理员能改它')
    expect(fake.gh.calls.slice(n).filter((c) => c.method !== 'GET')).toEqual([])
    // 自己的：删掉（GitHub 上关掉）
    await closeTheme(ctx, 1)
    expect(fake.gh.issues[0]).toMatchObject({ state: 'closed', state_reason: 'not_planned' })
    expect((await listThemes(ctx)).items.map((i) => i.number)).toEqual([2])
    // 管理员：能改、能删别人的
    switchUser(ctx, 'Kevinnb66699')
    const admin = await listThemes(ctx, { force: true })
    expect(admin.viewer).toMatchObject({ login: 'Kevinnb66699', admin: true })
    await editTheme(ctx, 2, { name: '夜航（管理员改的）', description: '' })
    expect(fake.gh.issues[1].title).toBe('夜航（管理员改的）')
    await closeTheme(ctx, 2)
    expect(fake.gh.issues[1].state).toBe('closed')
    expect((await listThemes(ctx, { force: true })).items).toEqual([])
    await expect(themeCss(ctx, 2)).rejects.toThrow(/已经不在了/)
  })

  it('Token 失效了：读的时候 401 不带 Token 再读一次，之后说要重新设置', async () => {
    const { ctx, fake } = setup('alice')
    fake.seed('bob', { name: '夜航', description: '' }, CSS)
    ctx.config.update((c) => {
      c.github.tokenEnc = ctx.secrets.encrypt('tok-expired')
    })
    const list = await listThemes(ctx)
    expect(list.items).toHaveLength(1)
    expect(list.viewer).toEqual({ login: null, canWrite: false, writeHint: 'GitHub Token 无效或已过期，请在设置中重新设置', admin: false })
  })
})
