// 主题工坊（#46）对真实 GitHub 的冒烟测试（默认跳过）：只写私有测试仓库 Kevinnb66699/homework-app-test（当作主题工坊），
// 发布 → 列表里有、CSS 原样读回来 → 点 👍 → 取消 → 更新（换 CSS）→ 删除；建的 issue 最后一定关掉。
// 运行：E2E_GITHUB=1 DEEPSEEK_API_KEY=placeholder npx vitest run tests/live/themes.live.test.ts（需要已登录 gh CLI，Token 要有 repo 权限）
import { execFileSync } from 'node:child_process'
import { afterAll, describe, expect, it } from 'vitest'
import { getAuthenticatedUser } from '../../src/main/core/githubApi'
import { closeTheme, editTheme, likeTheme, listThemes, publishTheme, themeCss } from '../../src/main/core/themes'
import { themeFromIssue } from '../../src/shared/themes'
import { makeTempDir, removeDir, testContext } from '../helpers/fixtures'

const TEST_REPO = 'Kevinnb66699/homework-app-test'
const enabled = process.env.E2E_GITHUB === '1'

describe.skipIf(!enabled)('主题工坊：真实 GitHub（测试仓库）', () => {
  const root = makeTempDir('themes-live-')
  const saved = process.env.SPRINGSENSE_THEMES_REPO
  let created: number | null = null
  const ctx = testContext(root, { githubApiBase: 'https://api.github.com' })
  const token = enabled ? execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim() : ''
  /** 直接从 GitHub 读这个 issue 里的 CSS（不经过应用的缓存和本地叠加） */
  const onGithub = async (n: number): Promise<string | undefined> => {
    const res = await ctx.fetch(`https://api.github.com/repos/${TEST_REPO}/issues/${n}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'SpringSense-Homework' }
    })
    return themeFromIssue(await res.json(), TEST_REPO)?.css
  }

  afterAll(async () => {
    try {
      if (created) await closeTheme(ctx, created).catch(() => {})
    } finally {
      if (saved === undefined) delete process.env.SPRINGSENSE_THEMES_REPO
      else process.env.SPRINGSENSE_THEMES_REPO = saved
      removeDir(root)
    }
  })

  it('发布 → 列表里有（CSS 原样）→ 👍 → 取消 → 更新 → 删除', async () => {
    process.env.SPRINGSENSE_THEMES_REPO = TEST_REPO
    const user = await getAuthenticatedUser(ctx, token)
    ctx.config.update((c) => {
      c.github = { tokenEnc: ctx.secrets.encrypt(token), tokenSource: 'gh', login: user.login, scopes: user.scopes }
    })
    const run = Date.now().toString(36)
    // 反引号、中文注释、「-->」：正文的代码块、隐藏块都要原样读回来
    const css = `/* E2E 主题工坊 ${run}：\`\`\` 反引号 --> */\n:root[data-theme="light"] {\n  --ss-primary: #d6455d !important;\n}\n`
    const item = await publishTheme(ctx, { name: `E2E 主题 ${run}`, description: '冒烟测试，马上删掉\n第二行', css })
    created = item.number
    expect(item).toMatchObject({ author: user.login, name: `E2E 主题 ${run}`, likes: 0 })
    const list = await listThemes(ctx, { force: true })
    expect(list.items.some((i) => i.number === item.number)).toBe(true)
    expect(await themeCss(ctx, item.number)).toBe(css)
    expect(await onGithub(item.number)).toBe(css)
    expect((await likeTheme(ctx, item.number, true)).liked).toBe(true)
    expect((await likeTheme(ctx, item.number, false)).liked).toBe(false)
    const css2 = css.replace('#d6455d', '#2a9d8f')
    const edited = await editTheme(ctx, item.number, { name: `E2E 主题 ${run}（改）`, description: '冒烟测试', css: css2 })
    expect(edited.name).toBe(`E2E 主题 ${run}（改）`)
    expect(await themeCss(ctx, item.number)).toBe(css2)
    expect(await onGithub(item.number)).toBe(css2)
    await closeTheme(ctx, item.number)
    created = null
  })
})
