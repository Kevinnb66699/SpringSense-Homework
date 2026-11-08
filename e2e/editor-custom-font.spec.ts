// 外观 →「启用自定义字体」（离线）：原来即时渲染的编辑区本身是 <pre class="vditor-reset">，被「代码字体」的规则选中，
// 正文、列表、引用都成了代码字体、代码字号。现在正文、列表、引用、标题用界面字体（和页面正文一样），代码块、行内代码、代码编辑器用代码字体、代码字号；
// 块级公式、HTML 块的预览（也是 <pre>）和正文一样；标题跟着字号变大（不比正文小）、表格跟着变，行高用设置里的。没开时和原来一样（只是 HTML 块的预览不再是等宽字体）
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { defaultAppearance } from '../src/shared/wallpaper'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

const DOC =
  '# 标题\n\n正文段落，有 `inline` 行内代码。\n\n- 列表项\n\n> 引用\n\n```py\nx = 1\n```\n\n### 小节\n\n#### 题目\n\n$$\nx^2\n$$\n\n' +
  '<div align="center">居中的字</div>\n\n| 列 | 值 |\n| - | - |\n| a | 1 |\n'
/** 界面字体、代码字体都用这台 Mac 上有的、和默认的不一样的；代码字号比正文小（块级公式原来跟着代码字号变小） */
const FONT = { family: 'Georgia', size: 17, lineHeight: 2, codeFamily: 'Courier New', codeSize: 11 }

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
    const style = (sel: string, key: 'fontSize' | 'lineHeight'): string => {
      const el = ed.querySelector(sel)
      return el ? getComputedStyle(el)[key] : 'missing'
    }
    return {
      content: font(document.querySelector('[data-glass=content]')),
      p: font(ed.querySelector(':scope > p')),
      li: font(ed.querySelector('li')),
      quote: font(ed.querySelector('blockquote p')),
      h1: font(ed.querySelector('h1'))?.split(' ')[0],
      inline: font(ed.querySelector(':scope > p code')),
      block: font(ed.querySelector('[data-type="code-block"] pre code')),
      math: font(ed.querySelector('[data-type="math-block"] .vditor-ir__preview .language-math')),
      html: font(ed.querySelector('[data-type="html-block"] .vditor-ir__preview')),
      pLine: style(':scope > p', 'lineHeight'),
      h3: style('h3', 'fontSize'),
      h4: style('h4', 'fontSize'),
      table: style('table', 'fontSize'),
      tableLine: style('table', 'lineHeight')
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
  // 块级公式、HTML 块的预览和正文一样（原来是代码字体、代码字号，公式跟着变小）
  expect({ math: f.math, html: f.html }).toEqual({ math: body, html: body })
  // 标题不比正文小，表格跟着正文的字号变，行高是设置里的（17px × 2）
  expect(parseFloat(f.h3)).toBeGreaterThan(FONT.size)
  expect(parseFloat(f.h4)).toBeGreaterThanOrEqual(FONT.size)
  expect({ pLine: f.pLine, table: f.table }).toEqual({ pLine: `${FONT.size * FONT.lineHeight}px`, table: `${FONT.size - 1}px` })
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
  // 块级公式、HTML 块的预览和正文一样（原来是浏览器给 <pre> 的等宽字体）
  for (const k of ['math', 'html'] as const) expect(f[k]).toMatch(/^-apple-system, .* 15px$/)
  expect({ pLine: f.pLine, h3: f.h3, h4: f.h4, table: f.table, tableLine: f.tableLine }).toEqual({ pLine: '26px', h3: '16px', h4: '15px', table: '14px', tableLine: '22px' })
})
