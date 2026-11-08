// 外观 →「启用自定义字体」（离线）：原来即时渲染的编辑区本身是 <pre class="vditor-reset">，被「代码字体」的规则选中，
// 正文、列表、引用都成了代码字体、代码字号。现在正文、列表、引用、标题用界面字体（和页面正文一样），代码块、行内代码、代码编辑器用代码字体、代码字号；
// 没开时和原来一样
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { defaultAppearance } from '../src/shared/wallpaper'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

const DOC = '# 标题\n\n正文段落，有 `inline` 行内代码。\n\n- 列表项\n\n> 引用\n\n```py\nx = 1\n```\n'
/** 界面字体、代码字体都用这台 Mac 上有的、和默认的不一样的 */
const FONT = { family: 'Georgia', size: 17, codeFamily: 'Courier New', codeSize: 19 }

let root = ''
let launched: LaunchedApp | null = null

async function start(enabled: boolean): Promise<Page> {
  root = makeTempDir('custom-font-')
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 字体\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
  const course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, { 'assignment-01/a.md': DOC, 'assignment-01/main.py': 'x = 1\n' })
  const appearance = defaultAppearance()
  Object.assign(appearance.typography, { enabled, ...FONT })
  mkdirSync(ctx.paths.userData, { recursive: true })
  writeFileSync(join(ctx.paths.userData, 'wallpapers.json'), JSON.stringify({ version: 1, appearance, items: [] }))
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  const page = launched.page
  await page.getByText('assignment-01').first().click()
  await page.getByRole('tree').getByText('a.md', { exact: true }).click()
  await expect(page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()).toContainText('正文段落')
  return page
}

test.afterEach(async () => {
  await launched?.app.close()
  launched = null
  removeDir(root)
})

/** 编辑区里这些元素算出来的字体、字号 */
function fonts(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const ed = Array.from(document.querySelectorAll<HTMLElement>('.vditor-ir .vditor-reset')).find((e) => e.offsetParent)!
    const font = (el: Element | null | undefined): string => {
      if (!el) return 'missing'
      const s = getComputedStyle(el)
      return `${s.fontFamily} ${s.fontSize}`
    }
    return {
      content: font(document.querySelector('[data-glass=content]')),
      p: font(ed.querySelector(':scope > p')),
      li: font(ed.querySelector('li')),
      quote: font(ed.querySelector('blockquote p')),
      h1: font(ed.querySelector('h1'))?.split(' ')[0],
      inline: font(ed.querySelector(':scope > p code')),
      block: font(ed.querySelector('[data-type="code-block"] pre code'))
    }
  })
}

test('开了自定义字体：正文、列表、引用是界面字体，代码块、行内代码、代码编辑器是代码字体', async () => {
  const page = await start(true)
  await expect(page.locator('html')).toHaveAttribute('data-custom-font', 'true')
  const f = await fonts(page)
  const body = `${FONT.family} ${FONT.size}px`
  const code = `"${FONT.codeFamily}" ${FONT.codeSize}px`
  // 页面正文（内容区）就是界面字体
  expect(f.content).toBe(body)
  expect({ p: f.p, li: f.li, quote: f.quote, h1: f.h1 }).toEqual({ p: body, li: body, quote: body, h1: FONT.family })
  expect({ inline: f.inline, block: f.block }).toEqual({ inline: code, block: code })
  // 代码编辑器（CodeMirror）照旧是代码字体
  await page.getByRole('tree').getByText('main.py', { exact: true }).click()
  const cm = page.locator('.cm-content').filter({ visible: true }).first()
  await expect(cm).toContainText('x = 1')
  expect(await cm.evaluate((el) => `${getComputedStyle(el).fontFamily} ${getComputedStyle(el).fontSize}`)).toBe(code)
})

test('没开自定义字体：和原来一样（正文 15px 系统字体，代码 13px 等宽字体）', async () => {
  const page = await start(false)
  await expect(page.locator('html')).toHaveAttribute('data-custom-font', 'false')
  const f = await fonts(page)
  for (const k of ['p', 'li', 'quote'] as const) expect(f[k]).toMatch(/^-apple-system, .* 15px$/)
  for (const k of ['inline', 'block'] as const) expect(f[k]).toMatch(/^"SF Mono", .* 13px$/)
})
