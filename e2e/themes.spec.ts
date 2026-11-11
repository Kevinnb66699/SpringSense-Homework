// 内置主题和主题工坊（#46，离线）：GitHub 接口由本地桩扮演（SPRINGSENSE_GITHUB_API_BASE + SPRINGSENSE_THEMES_REPO，tests/helpers/fakeThemesGithub），按 Token 认人。
// 内置的「Claude 风格」套用 + 撤销 → 主题工坊还没开放（404）→ 开放后没 Token 只读：浏览（预览、作者、介绍、👍、更新时间）、引用网上地址的不能套用、
// 套用先试用（不存）：撤销、保留，把界面弄得点不了的什么都不点 15 秒后自动撤销
// → 连上 Token：点 / 取消 👍、发布自己的 CSS（引用网上地址的发布不了）、更新、删除自己的，别人的没有这两个按钮 → 管理员删别人的 → 减少动态效果时过渡是 0。
// 最后一个用例把 Claude 风格在浅色 / 深色、没有壁纸 / 磨砂 / 液态（自动变色）下各截一张图，查导航栏的字看得清。头像（github.com）一律不让加载
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { parseThemeBlock, themeCssFromBody } from '../src/shared/themes'
import { defaultAppearance, type WallpaperState } from '../src/shared/wallpaper'
import { createFakeThemes } from '../tests/helpers/fakeThemesGithub'
import { testContext } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

const REPO = 'e2e-owner/themes'
const TOKENS: Record<string, string> = { ghp_e2e_student: 'e2e-student', ghp_e2e_alice: 'alice', ghp_e2e_admin: 'e2e-owner' }
const CLAUDE = readFileSync(join(__dirname, '..', 'src', 'renderer', 'src', 'theme', 'builtinThemes', 'claude.css'), 'utf8')
const NIGHT = ':root[data-theme="light"] {\n  --ss-primary: #4a6cf7 !important;\n  --ss-paper: #eef1fb !important;\n}\n'
const MINT = ':root { --ss-primary: #2a9d8f !important; }\n'
const MINE = ':root[data-theme="light"] { --ss-primary: #d6455d !important; --ss-surface: #fff5f6 !important; }\n'
/** 别人发布的、把整个界面弄得点不了的主题（包括「保留」按钮） */
const STUCK = '* { pointer-events: none !important; }\n'

test.describe.configure({ mode: 'serial' })

let fake = createFakeThemes({ repo: REPO, tokens: TOKENS, admins: ['e2e-owner'] })
let server: Server
let base = ''
let root = ''
let userData = ''
let launched: LaunchedApp | null = null
let page: Page
const errors: string[] = []

async function startStub(): Promise<string> {
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      try {
        const r = fake.handle(req.method ?? 'GET', req.url ?? '/', req.headers as Record<string, string | undefined>, raw || null)
        res.writeHead(r.status, r.headers)
        res.end(r.text ?? undefined)
      } catch {
        // 「回复没传回来」：直接断开
        res.destroy()
      }
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

/** 外观：浅色主题（截图、算出来的颜色不跟着系统变）；wallpaper：放一张纯色壁纸、选玻璃材质 */
function writeAppearance(theme: 'light' | 'dark', wallpaper?: { fill: string; material: 'frost' | 'liquid' }): void {
  const a = defaultAppearance()
  a.theme = theme
  const items: WallpaperState['items'] = []
  if (wallpaper) {
    const id = '123e4567-e89b-12d3-a456-426614174000'
    const sourcePath = join(root, 'wall.svg')
    writeFileSync(sourcePath, `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="${wallpaper.fill}"/><path d="M0 500H1600M800 0V1000" stroke="#888" stroke-opacity=".2"/></svg>`)
    a.enabled = true
    a.activeId = id
    a.picture.scrim = 0
    a.playback.transition = 'cut'
    a.glass.global = { ...a.glass.global, material: wallpaper.material }
    items.push({ id, name: 'wall', kind: 'image', entry: 'wall.svg', sourcePath, addedAt: '2026-11-10T00:00:00Z', hidden: false, favorite: false, properties: [], values: {} })
  }
  writeFileSync(join(userData, 'wallpapers.json'), JSON.stringify({ version: 1, appearance: a, items } satisfies WallpaperState))
}

/** 用这个账号（null = 没有 Token）重新启动应用：配置写在 config.json 里（测试里明文保存） */
async function relaunch(login: 'e2e-student' | 'alice' | 'e2e-owner' | null): Promise<void> {
  await launched?.app.close()
  launched = null
  const ctx = testContext(root)
  const token = Object.keys(TOKENS).find((t) => TOKENS[t] === login)
  ctx.config.update((c) => {
    c.github = token ? { tokenEnc: ctx.secrets.encrypt(token), tokenSource: 'manual', login, scopes: ['public_repo'] } : { tokenEnc: null, tokenSource: null, login: null, scopes: [] }
  })
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: base, SPRINGSENSE_THEMES_REPO: REPO } })
  page = launched.page
  page.on('pageerror', (e) => errors.push(e.message))
  // 头像（github.com）不让加载：离线，显示首字母
  await launched.app.context().route(/^https:\/\/(github\.com|avatars\.githubusercontent\.com)\//, (route) => route.abort('internetdisconnected'))
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible()
}

const editor = (): Locator => page.getByRole('textbox', { name: '自定义 CSS' })
const toast = (text: string | RegExp): Locator => page.locator('.ant-message-notice').filter({ hasText: text })
const card = (name: string): Locator => page.getByRole('article', { name: `主题：${name}`, exact: true })
const workshop = (): Locator => page.getByRole('region', { name: '主题工坊' })
const cssVar = (name: string): Promise<string> => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim().toLowerCase(), name)
const stored = (): string => (existsSync(join(userData, 'custom-theme.css')) ? readFileSync(join(userData, 'custom-theme.css'), 'utf8') : '')
/** 写 GitHub 的请求（问自己点没点过 👍 的 GraphQL 是读，不算） */
const writes = (): string[] => fake.gh.calls.filter((c) => c.method !== 'GET' && c.path !== '/graphql').map((c) => `${c.method} ${c.path} ${c.who}`)

async function openTab(name: '自定义 CSS' | '主题工坊'): Promise<void> {
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '外观壁纸', exact: true }).click()
  await page.getByRole('tab', { name, exact: true }).click()
}

/** 编辑器里的字全部换成 text（全选后粘贴，同 custom-css.spec） */
async function typeCss(text: string): Promise<void> {
  await editor().click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.evaluate((t) => {
    const data = new DataTransfer()
    data.setData('text/plain', t)
    document.querySelector('.cm-content')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, text)
}

const editorText = (): Promise<string> =>
  page.evaluate(() => {
    const tile = (document.querySelector('.cm-content') as unknown as { cmTile?: { root?: { view?: { state: { doc: { toString(): string } } } } } }).cmTile
    const view = tile?.root?.view
    if (!view) throw new Error('找不到编辑器')
    return view.state.doc.toString()
  })

/** 等动画放完（截图前；一直转的不等，最多等 2 秒） */
async function settle(): Promise<void> {
  await page.evaluate(() => {
    const once = document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
    return Promise.race([Promise.all(once.map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 2000))])
  })
}
const shot = async (name: string): Promise<void> => {
  await settle()
  await page.screenshot({ path: `test-results/themes-${name}.png` })
}

test.beforeAll(async () => {
  // 同一个 worker 再跑一遍（--repeat-each）时从头开始
  fake = createFakeThemes({ repo: REPO, tokens: TOKENS, admins: ['e2e-owner'] })
  fake.gh.exists = false
  root = mkdtempSync(join(tmpdir(), 'themes-e2e-'))
  userData = join(root, 'userData')
  mkdirSync(userData)
  base = await startStub()
  writeAppearance('light')
  fake.seed('alice', { name: '夜航', description: '蓝色的强调色，\n页面带一点蓝' }, NIGHT, ['bob', 'carol'], '2026-11-09T08:00:00.000Z')
  fake.seed('carol', { name: '坏的', description: '引用了网上的图片' }, 'body { background: url(https://x.example/a.png) }')
  fake.seed('bob', { name: '薄荷', description: '' }, MINT)
  fake.seed('mallory', { name: '点不了', description: '' }, STUCK)
})

test.afterEach(() => {
  expect(errors).toEqual([])
})

test.afterAll(async () => {
  await launched?.app.close()
  server?.close()
  rmSync(root, { recursive: true, force: true })
})

test('内置主题「Claude 风格」：套用后编辑器里是它（开头写着作者）、马上用上、存好，卡片上「使用中」；「撤销」放回原来的', async () => {
  await relaunch(null)
  await openTab('自定义 CSS')
  const claude = card('Claude 风格')
  await expect(page.getByRole('region', { name: '内置主题' })).toBeVisible()
  await expect(claude).toContainText('zMr2010')
  await expect(claude).toContainText('陶土橙')
  await expect(claude.locator('[data-theme-preview]')).toBeVisible()
  expect(await cssVar('--ss-primary')).toBe('#3355c8')
  await shot('01-builtin')

  await claude.getByRole('button', { name: '套用', exact: true }).click()
  const done = toast('已套用「Claude 风格」：换掉了自定义 CSS')
  await expect(done).toBeVisible()
  await expect.poll(() => cssVar('--ss-primary')).toBe('#d97757')
  await expect.poll(() => cssVar('--ss-paper')).toBe('#faf9f5')
  expect(await editorText()).toBe(CLAUDE)
  await expect.poll(stored).toBe(CLAUDE)
  await expect(claude).toContainText('使用中')
  await expect(claude.getByRole('button', { name: '已套用' })).toBeDisabled()
  await shot('02-builtin-applied')
  // 减少动态效果：「使用中」出现、消失的过渡是 0
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(claude.getByText('使用中', { exact: true })).toHaveCSS('transition-duration', '0s, 0s')
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  await done.getByRole('button', { name: '撤销' }).click()
  await expect.poll(() => cssVar('--ss-primary')).toBe('#3355c8')
  expect(await editorText()).toBe('')
  await expect.poll(stored).toBe('')
  await expect(claude.getByRole('button', { name: '套用', exact: true })).toBeEnabled()
  await expect(claude).not.toContainText('使用中')
  // 没打开「主题工坊」之前不读 GitHub
  expect(fake.gh.calls).toEqual([])
})

test('主题工坊还没开放（仓库 404）：说明，开放后「再看看」就有了；没 Token 只读：浏览、套用（先试用：撤销、保留、不管它到时间自动撤销），引用网上地址的不能套用', async () => {
  await openTab('主题工坊')
  await expect(workshop().getByText('主题工坊还没开放')).toBeVisible()
  await expect(workshop().getByText(`GitHub 仓库 ${REPO}`, { exact: false })).toBeVisible()
  await expect(workshop().getByRole('button', { name: '发布我的 CSS' })).toBeDisabled()
  await shot('03-closed')
  fake.gh.exists = true
  await workshop().getByRole('button', { name: '再看看' }).click()

  // 👍 多的在前；预览、作者、介绍、👍、更新时间
  const cards = workshop().getByRole('group', { name: '主题工坊的主题' }).getByRole('article')
  await expect(cards).toHaveCount(4)
  await expect(cards.first()).toHaveAccessibleName('主题：夜航')
  const night = card('夜航')
  await expect(night).toContainText('alice')
  await expect(night).toContainText('蓝色的强调色')
  await expect(night).toContainText('更新于')
  await expect(night.locator('[data-theme-preview]')).toBeVisible()
  // 预览的颜色是主题里写的（浅色）
  expect(await night.locator('[data-theme-preview]').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(238, 241, 251)')
  await expect(card('薄荷')).toContainText('（没有介绍）')
  // 没 Token：说原因，👍 和发布点不了；没读 👍 的明细
  await expect(workshop().getByRole('note').filter({ hasText: '在设置里连接 GitHub Token 后才能发布主题、点 👍（浏览和套用不需要）' })).toBeVisible()
  await expect(workshop().getByRole('button', { name: '发布我的 CSS' })).toBeDisabled()
  await expect(night.getByRole('button', { name: '点 👍（2）' })).toBeDisabled()
  await expect(night.getByRole('button', { name: '更新' })).toHaveCount(0)
  expect(fake.gh.calls.some((c) => c.path.includes('/reactions'))).toBe(false)
  // 引用了网上地址的：标出来（说给看的人听，不教他改图片），套用点不了
  await expect(card('坏的')).toContainText('不能套用：这个主题引用了网上的地址（https://x.example/a.png），可能是在 GitHub 网页上改过')
  await expect(card('坏的')).not.toContainText('data:')
  await expect(card('坏的').getByRole('button', { name: '套用', exact: true })).toBeDisabled()
  await shot('04-browse')

  // 套用：先试用（马上用上、还没存），窗口下面问保不保留；「撤销」放回去
  await night.getByRole('button', { name: '套用', exact: true }).click()
  const trial = page.getByRole('group', { name: '保留这个主题？' })
  await expect(trial).toContainText('已套用「夜航」，保留这个主题吗？')
  await expect(trial).toContainText(/\b1?\d 秒后自动撤销/)
  await expect.poll(() => cssVar('--ss-primary')).toBe('#4a6cf7')
  expect(stored()).toBe('')
  await shot('04b-trial')
  await trial.getByRole('button', { name: '撤销' }).click()
  await expect(trial).toHaveCount(0)
  await expect.poll(() => cssVar('--ss-primary')).toBe('#3355c8')
  expect(stored()).toBe('')
  // 「保留」：存下来
  await night.getByRole('button', { name: '套用', exact: true }).click()
  await trial.getByRole('button', { name: '保留' }).click()
  await expect(toast('已保留「夜航」')).toBeVisible()
  await expect(trial).toHaveCount(0)
  await expect.poll(stored).toBe(NIGHT)

  // 把整个界面弄得点不了的（「保留」也点不了）：什么都不点，15 秒后自动换回原来的（夜航），说一声
  await card('点不了').getByRole('button', { name: '套用', exact: true }).click()
  await expect(trial).toContainText('已套用「点不了」')
  await expect.poll(() => trial.getByRole('button', { name: '保留' }).evaluate((b) => getComputedStyle(b).pointerEvents)).toBe('none')
  expect(stored()).toBe(NIGHT)
  await expect(trial).toHaveCount(0, { timeout: 25_000 })
  await expect(toast('15 秒内没有点「保留」，已撤销「点不了」')).toBeVisible()
  expect(await page.locator('body').evaluate((b) => getComputedStyle(b).pointerEvents)).toBe('auto')
  expect(await cssVar('--ss-primary')).toBe('#4a6cf7')
  expect(stored()).toBe(NIGHT)
  expect(writes()).toEqual([])
})

test('连上 Token：点 / 取消 👍；发布自己的 CSS（引用网上地址的发布不了）、更新、删除自己的；别人的没有更新、删除', async () => {
  await relaunch('e2e-student')
  // 先写好自己的 CSS
  await openTab('自定义 CSS')
  await typeCss('a { background: url(https://x.example/b.png) }')
  await openTab('主题工坊')
  const night = card('夜航')
  await expect(night).toBeVisible()
  await expect(workshop().getByRole('note').filter({ hasText: 'GitHub Token' })).toHaveCount(0)

  // 👍
  await night.getByRole('button', { name: '点 👍（2）' }).click()
  await expect(night.getByRole('button', { name: '取消 👍（3）' })).toHaveAttribute('aria-pressed', 'true')
  expect(fake.gh.issues[0].likes.map((r) => r.login)).toEqual(['bob', 'carol', 'e2e-student'])
  await night.getByRole('button', { name: '取消 👍（3）' }).click()
  await expect(night.getByRole('button', { name: '点 👍（2）' })).toHaveAttribute('aria-pressed', 'false')
  expect(fake.gh.issues[0].likes.map((r) => r.login)).toEqual(['bob', 'carol'])
  // 别人的：没有更新、删除
  await expect(night.getByRole('button', { name: '更新' })).toHaveCount(0)
  await expect(night.getByRole('button', { name: '删除' })).toHaveCount(0)

  // 自定义 CSS 引用了网上的地址：发布弹窗里说明，「发布」点不了，不发请求
  await workshop().getByRole('button', { name: '发布我的 CSS' }).click()
  const dialog = page.getByRole('dialog', { name: '发布到主题工坊' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('主题名称').fill('我的玫瑰')
  await expect(dialog.getByRole('status')).toHaveText(/^自定义 CSS 不能引用网上的地址：https:\/\/x\.example\/b\.png/)
  await expect(dialog.getByRole('button', { name: '发布' })).toBeDisabled()
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toBeHidden()
  expect(writes().filter((w) => w.startsWith('POST /repos/e2e-owner/themes/issues '))).toEqual([])

  // 改好了再发布
  await openTab('自定义 CSS')
  await typeCss(MINE)
  await expect.poll(stored).toBe(MINE)
  await openTab('主题工坊')
  await workshop().getByRole('button', { name: '发布我的 CSS' }).click()
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('主题名称').fill('我的玫瑰')
  await dialog.getByLabel('介绍').fill('粉色的强调色')
  await expect(dialog).toContainText('要发布的 CSS：你现在的自定义 CSS')
  await shot('05-publish')
  await dialog.getByRole('button', { name: '发布' }).click()
  await expect(toast('已把「我的玫瑰」发布到主题工坊')).toBeVisible()
  await expect(dialog).toBeHidden()
  const mine = card('我的玫瑰')
  await expect(mine).toContainText('e2e-student')
  await expect(workshop().getByRole('group', { name: '主题工坊的主题' }).getByRole('article').first()).toHaveAccessibleName('主题：我的玫瑰')
  const sent = fake.gh.issues[4]
  expect(sent).toMatchObject({ title: '我的玫瑰', user: { login: 'e2e-student' } })
  expect(themeCssFromBody(sent.body)).toBe(MINE)
  expect(parseThemeBlock(sent.body)).toMatchObject({ name: '我的玫瑰', description: '粉色的强调色' })
  await expect(mine.getByRole('button', { name: '更新' })).toBeVisible()
  await shot('06-mine')

  // 更新自己的：改名称（「换成我现在的自定义 CSS」默认打开，CSS 一样）；关掉时预览收起、说 CSS 不变，再打开预览回来
  await mine.getByRole('button', { name: '更新' }).click()
  const edit = page.getByRole('dialog', { name: '更新主题' })
  await expect(edit.getByLabel('主题名称')).toHaveValue('我的玫瑰')
  const replace = edit.getByRole('switch', { name: '换成我现在的自定义 CSS' })
  await expect(replace).toBeChecked()
  await expect(edit.locator('[data-theme-preview]')).toBeVisible()
  await replace.click()
  await expect(edit.locator('[data-theme-preview]')).toHaveCount(0)
  await expect(edit).toContainText('CSS 不变（还是这个主题原来的）')
  await replace.click()
  await expect(edit.locator('[data-theme-preview]')).toBeVisible()
  await expect(edit).toContainText('要发布的 CSS：你现在的自定义 CSS')
  await edit.getByLabel('主题名称').fill('我的玫瑰 2')
  await edit.getByRole('button', { name: '保存更新' }).click()
  await expect(toast('已更新，大家下次打开主题工坊时看到的就是新的')).toBeVisible()
  await expect(card('我的玫瑰 2')).toBeVisible()
  expect(fake.gh.issues[4].title).toBe('我的玫瑰 2')
  expect(themeCssFromBody(fake.gh.issues[4].body)).toBe(MINE)

  // 删掉自己的：先确认，卡片收起后没了
  await card('我的玫瑰 2').getByRole('button', { name: '删除' }).click()
  const confirm = page.locator('.ss-confirm')
  await expect(confirm).toContainText('从主题工坊删掉这个主题？')
  await confirm.getByRole('button', { name: '删除' }).click()
  await expect(toast('已从主题工坊删掉')).toBeVisible()
  await expect(card('我的玫瑰 2')).toHaveCount(0)
  expect(fake.gh.issues[4]).toMatchObject({ state: 'closed', state_reason: 'not_planned' })
})

test('管理员：别人的主题也能更新、删除；减少动态效果时卡片、提示、试用的提示条、弹窗里的预览的过渡是 0', async () => {
  await relaunch('e2e-owner')
  await openTab('主题工坊')
  const mint = card('薄荷')
  await expect(mint.getByRole('button', { name: '更新' })).toBeVisible()
  await mint.getByRole('button', { name: '删除' }).click()
  await page.locator('.ss-confirm').getByRole('button', { name: '删除' }).click()
  await expect(card('薄荷')).toHaveCount(0)
  expect(fake.gh.issues[2]).toMatchObject({ state: 'closed' })
  expect(writes().at(-1)).toBe('PATCH /repos/e2e-owner/themes/issues/3 e2e-owner')

  // 减少动态效果：卡片的出现 / 离开、👍 的颜色都是 0
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const wrap = card('夜航').locator('xpath=..')
  await expect(wrap).toHaveCSS('transition-duration', '0s, 0s')
  await expect(wrap).toHaveCSS('animation-name', 'none')
  await expect(card('夜航').getByRole('button', { name: /👍/ })).toHaveCSS('transition-duration', /^0s(, 0s)*$/)
  // 试用的提示条：出现、消失都不动
  await card('夜航').getByRole('button', { name: '套用', exact: true }).click()
  const trial = page.getByRole('group', { name: '保留这个主题？' })
  await expect(trial).toHaveCSS('transition-duration', '0s, 0s')
  await expect(trial).toHaveCSS('animation-name', 'none')
  await trial.getByRole('button', { name: '撤销' }).click()
  await expect(trial).toHaveCount(0)
  // 更新的弹窗里，打开「换成我现在的自定义 CSS」时的预览：展开、收起都不动
  await card('夜航').getByRole('button', { name: '更新' }).click()
  const edit = page.getByRole('dialog', { name: '更新主题' })
  const replace = edit.getByRole('switch', { name: '换成我现在的自定义 CSS' })
  await expect(replace).not.toBeChecked()
  await expect(edit.locator('[data-theme-preview]')).toHaveCount(0)
  await replace.click()
  await expect(edit.locator('[data-theme-preview]').locator('xpath=..')).toHaveCSS('transition-duration', '0s, 0s, 0s, 0s')
  await expect(edit.locator('[data-theme-preview]').locator('xpath=..')).toHaveCSS('animation-name', 'none')
  await replace.click()
  await expect(edit.locator('[data-theme-preview]')).toHaveCount(0)
  await edit.getByRole('button', { name: '取消' }).click()
  await expect(edit).toBeHidden()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(wrap).toHaveCSS('transition-duration', '0.2s, 0.2s')
})

/** 一个元素的字色有多亮（0–1） */
const luma = (selector: string): Promise<number> =>
  page.evaluate((s) => {
    const m = getComputedStyle(document.querySelector(s)!).color.match(/[\d.]+/g)!.map(Number)
    return (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255
  }, selector)
const NAV_LABEL = '[data-glass=rail] button:not([aria-current]) span:last-child'
const HEADER_TITLE = '[data-glass=header] h1'

test('Claude 风格在浅色 / 深色、没有壁纸 / 磨砂 / 液态（自动变色）下：导航栏、顶栏是深炭色，字看得清（截图给人看）', async () => {
  const cases: { name: string; theme: 'light' | 'dark'; wallpaper?: { fill: string; material: 'frost' | 'liquid' }; tone?: string }[] = [
    { name: 'light', theme: 'light' },
    { name: 'dark', theme: 'dark' },
    { name: 'light-frost', theme: 'light', wallpaper: { fill: '#8aa1c8', material: 'frost' } },
    { name: 'light-liquid-darkwall', theme: 'light', wallpaper: { fill: '#0b1020', material: 'liquid' }, tone: 'dark' },
    { name: 'dark-liquid-brightwall', theme: 'dark', wallpaper: { fill: '#f6f3ec', material: 'liquid' }, tone: 'light' },
    { name: 'dark-frost', theme: 'dark', wallpaper: { fill: '#3a4a5c', material: 'frost' } }
  ]
  for (const c of cases) {
    writeAppearance(c.theme, c.wallpaper)
    writeFileSync(join(userData, 'custom-theme.css'), CLAUDE)
    await relaunch(null)
    if (c.wallpaper) await expect(page.locator('html')).toHaveAttribute('data-wallpaper', 'true')
    if (c.tone) await expect.poll(() => page.locator('[data-glass=rail]').getAttribute('data-glass-tone'), { timeout: 15_000 }).toBe(c.tone)
    await openTab('自定义 CSS')
    await expect(card('Claude 风格')).toContainText('使用中')
    expect(await luma(NAV_LABEL), c.name).toBeGreaterThan(0.55)
    expect(await luma(HEADER_TITLE), c.name).toBeGreaterThan(0.8)
    // 导航栏的底色是深的
    const rail = await page.locator('[data-glass=rail]').evaluate((n) => getComputedStyle(n).backgroundColor.match(/[\d.]+/g)!.map(Number))
    expect((0.2126 * rail[0] + 0.7152 * rail[1] + 0.0722 * rail[2]) / 255, c.name).toBeLessThan(0.25)
    await shot(`claude-${c.name}`)
  }
  writeAppearance('light')
  writeFileSync(join(userData, 'custom-theme.css'), '')
})
