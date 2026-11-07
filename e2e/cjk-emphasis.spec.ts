// 中文标点旁边的加粗、斜体、删除线（离线，#35）：
// 文件里的 `这是**「重点」**内容`、`**重点：**说明` 等在 README 预览和编辑器里都显示成加粗等（打过补丁的 Lute），改了别的段落保存时这几段一个字节都不变；
// ⌘B、「加粗」选中「重点」、重点： 写成 GitHub 上也能显示的 `这是「**重点**」内容`、`**重点**：说明`，⌘I、⌘D 一样；本来就能显示的不动；
// 旁边紧挨着别的加粗等的标记、选区两头带了空白也写成能显示的；
// 只选中了标点不加、给提示、文件不变；打 `**重点：**说明` 加粗不会变回星号。每一项都看保存后的文件
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const CASES = '这是**「重点」**内容\n\n**重点：**说明\n\n这是**（注）**\n\n*斜体，*后文\n\n~~删除。~~后文\n\nEnglish **"quoted"**text\n'
const FILES = {
  'cases.md': `${CASES}\n最后一段\n`,
  'quote.md': '这是「重点」内容\n',
  'colon.md': '重点：说明\n\n重点：说明\n',
  'italic.md': '斜体，后文\n\n删除。后文\n',
  'kept.md': '前文重点。\n\nNote: text\n',
  'near.md': '**粗**「重点」\n\n~~删~~「重点」\n\n这是「重点」 内容\n',
  'punct.md': '用✓表示\n',
  'typed.md': '前文\n'
}

const root = makeTempDir('cjk-emphasis-')
let launched: LaunchedApp
let page: Page
let course: Course

const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')
const boldButton = (): Locator => page.getByRole('toolbar', { name: '格式' }).filter({ visible: true }).getByRole('button', { name: '加粗' })

/** 在文件树里打开 assignment-01/name，等编辑器渲染好 */
async function open(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toBeVisible()
}

/** 选中 scope 里第 nth 个（从 0 开始）含 text 的文本节点里的 text；collapse：光标放在它后面 */
async function select(scope: Locator, text: string, nth = 0, collapse = false): Promise<void> {
  await scope.evaluate(
    (el, [t, k, c]) => {
      ;(el.closest('.vditor-reset') as HTMLElement).focus()
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let seen = 0
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent?.indexOf(t as string) ?? -1
        if (i < 0 || seen++ < (k as number)) continue
        const range = document.createRange()
        range.setStart(n, c ? i + (t as string).length : i)
        range.setEnd(n, i + (t as string).length)
        getSelection()?.removeAllRanges()
        getSelection()?.addRange(range)
        return
      }
      throw new Error(`找不到 ${t}`)
    },
    [text, nth, collapse] as const
  )
}

/** ⌘S 保存，等文件内容变成 expected */
async function saved(name: string, expected: string): Promise<void> {
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file(name)).toBe(expected)
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': `# 标点\n\n截止时间：2099 年 1 月 1 日 21:00\n\n${CASES}` })
  course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, Object.fromEntries(Object.entries(FILES).map(([name, text]) => [`assignment-01/${name}`, text])))
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.getByText('assignment-01').first().click()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('README 预览：中文标点旁边的显示成加粗、斜体、删除线，英文的照 CommonMark 还是星号；用的是打过补丁的 Lute', async () => {
  const readme = page.locator('.vditor-reset').filter({ visible: true }).first()
  await expect(readme.locator('strong')).toHaveText(['「重点」', '重点：', '（注）'])
  await expect(readme.locator('em')).toHaveText(['斜体，'])
  await expect(readme.locator('del')).toHaveText(['删除。'])
  await expect(readme.locator('p').filter({ hasText: 'English' })).toHaveText('English **"quoted"**text')
  // 只加载了一份 Lute：public/lute/ 里打过补丁的
  expect(await page.evaluate(() => Array.from(document.querySelectorAll('script[src*="lute"]'), (s) => [s.id, s.getAttribute('src')]))).toEqual([
    ['vditorLuteScript', './lute/lute.min.js']
  ])
})

test('编辑器里也显示成加粗等；改了别的段落保存，这几段一个字节都不变', async () => {
  await open('cases.md')
  await expect(editor().locator('[data-type="strong"] > strong')).toHaveText(['「重点」', '重点：', '（注）'])
  await expect(editor().locator('[data-type="em"] > em')).toHaveText(['斜体，'])
  await expect(editor().locator('[data-type="s"] > s')).toHaveText(['删除。'])
  await expect(editor().locator('p').filter({ hasText: 'English' }).locator('strong')).toHaveCount(0)
  await select(editor().locator('p').filter({ hasText: '最后一段' }), '最后一段', 0, true)
  await page.keyboard.type('改')
  await saved('cases.md', `${CASES}\n最后一段改\n`)
})

test('选中「重点」按 ⌘B、选中 重点： 按 ⌘B 或点「加粗」：标点留在 ** 外面（GitHub 上也是加粗）', async () => {
  await open('quote.md')
  await select(editor(), '「重点」')
  await page.keyboard.press('Meta+B')
  await expect(editor().locator('[data-type="strong"] > strong')).toHaveText('重点')
  await saved('quote.md', '这是「**重点**」内容\n')

  await open('colon.md')
  await select(editor(), '重点：', 0)
  await page.keyboard.press('Meta+B')
  await expect(editor().locator('[data-type="strong"] > strong')).toHaveText(['重点'])
  await select(editor(), '重点：', 0)
  await boldButton().click()
  await expect(editor().locator('[data-type="strong"] > strong')).toHaveText(['重点', '重点'])
  await saved('colon.md', '**重点**：说明\n\n**重点**：说明\n')
})

test('⌘I、⌘D 也一样；本来就能显示的（后面是行尾、英文冒号后面是空格）不动', async () => {
  await open('italic.md')
  await select(editor(), '斜体，')
  await page.keyboard.press('Meta+I')
  await expect(editor().locator('[data-type="em"] > em')).toHaveText('斜体')
  await select(editor(), '删除。')
  await page.keyboard.press('Meta+D')
  await expect(editor().locator('[data-type="s"] > s')).toHaveText('删除')
  await saved('italic.md', '*斜体*，后文\n\n~~删除~~。后文\n')

  await open('kept.md')
  await select(editor(), '重点。')
  await page.keyboard.press('Meta+B')
  await select(editor(), 'Note:')
  await boldButton().click()
  await expect(editor().locator('[data-type="strong"] > strong')).toHaveText(['重点。', 'Note:'])
  await saved('kept.md', '前文**重点。**\n\n**Note:** text\n')
})

test('旁边紧挨着加粗、删除线的标记，选区后面带了空格：⌘B 也是标点留在 ** 外面、** 加在空格里面', async () => {
  await open('near.md')
  const strong = (): Locator => editor().locator('[data-type="strong"] > strong')
  await select(editor(), '「重点」')
  await page.keyboard.press('Meta+B')
  await expect(strong()).toHaveText(['粗', '重点'])
  await select(editor(), '「重点」')
  await page.keyboard.press('Meta+B')
  await expect(strong()).toHaveText(['粗', '重点', '重点'])
  await select(editor(), '「重点」 ')
  await page.keyboard.press('Meta+B')
  await expect(strong()).toHaveText(['粗', '重点', '重点', '重点'])
  await saved('near.md', '**粗**「**重点**」\n\n~~删~~「**重点**」\n\n这是「**重点**」 内容\n')
})

test('只选中了标点：⌘B、「加粗」都不加，给提示，文件不变', async () => {
  await open('punct.md')
  const tip = page.locator('.vditor-tip').filter({ visible: true })
  await select(editor(), '✓')
  await page.keyboard.press('Meta+B')
  await expect(tip).toContainText('只选中了标点')
  await expect(tip).toHaveCount(0, { timeout: 6000 })
  await select(editor(), '✓')
  await boldButton().click()
  await expect(tip).toContainText('只选中了标点')
  await expect(editor().locator('[data-type="strong"]')).toHaveCount(0)
  await expect(editor().locator('p')).toHaveText('用✓表示')
  // 没有改动：标签上没有「未保存」，保存后文件还是原样
  await expect(page.getByRole('img', { name: '未保存' })).toHaveCount(0)
  await page.keyboard.press('Meta+S')
  await page.waitForTimeout(500)
  expect(file('punct.md')).toBe(FILES['punct.md'])
})

test('打 **重点：**说明：接着打字时加粗不会变回星号', async () => {
  await open('typed.md')
  await select(editor(), '前文', 0, true)
  await page.keyboard.type('**重点：**')
  await expect(editor().locator('[data-type="strong"] > strong')).toHaveText('重点：')
  await page.keyboard.type('说明')
  await expect(editor().locator('[data-type="strong"] > strong')).toHaveText('重点：')
  await expect(editor().locator('p')).toHaveText(/^前文\*\*重点：\*\*说明$/)
  await saved('typed.md', '前文**重点：**说明\n')
})
