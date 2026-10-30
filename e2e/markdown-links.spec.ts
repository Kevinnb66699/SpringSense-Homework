// Markdown 里的链接（离线，#26）：作业说明（只读预览）里点一下就打开——同文件夹的文件在工作区里打开、文件夹在文件树里展开、
// 网页和邮件交给系统（主进程里换掉 shell.openExternal 记下地址）、#标题 滚过去、打不开的给提示、作业文件夹外的文件夹给提示；链接上显示它指向哪里。
// 编辑器里点一下只是把光标放进链接，⌘ + 点击才打开（引用式链接也是）；按着 ⌘ 时链接显示成可以点的样子。窗口本身从不跳转
import { expect, test, type Locator, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const FILLER = Array.from({ length: 60 }, (_, i) => `填充段落 ${i + 1}，让作业说明长到需要滚动。`).join('\n\n')
const README = [
  '# 链接',
  '',
  '截止时间：2099 年 1 月 1 日 21:00',
  '',
  // PHY1 assignment-06 的写法
  '- [20261029_测试1.md](20261029_测试1.md)',
  '- [外链](http://example.com/a)',
  '- [邮件](mailto:t@example.com)',
  '- [跳到第二节](#第二节)',
  '- [坏链接](javascript:alert(1))',
  '- [越界](../../x.md)',
  '- [资料文件夹](data/)',
  '- [公用资料](../shared/)',
  '',
  FILLER,
  '',
  '## 第二节',
  '',
  '到这里了',
  '',
  // 标题后面也够长，标题才滚得到顶上
  FILLER,
  ''
].join('\n')

const root = makeTempDir('markdown-links-')
let launched: LaunchedApp
let page: Page
let startUrl: string

const readme = (): Locator => page.locator('.vditor-reset').filter({ visible: true }).first()
const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const opened = (): Promise<string[]> => launched.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)
const tab = (name: string): Locator => page.getByRole('tab', { name, exact: true })

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, {
    'assignment-01/README.md': README,
    'assignment-01/20261029_测试1.md': '# 测试1\n\n这是测试1的内容\n',
    'assignment-01/data/x.csv': 'a,b\n1,2\n',
    'shared/info.md': '# 公用\n'
  })
  const course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, {
    'assignment-01/answer.md': '看 [笔记](notes.md) 和 [网站](https://example.com/b)\n\n还有 [引用][r] 的\n\n[r]: ref.md\n',
    'assignment-01/notes.md': '# 笔记\n',
    'assignment-01/ref.md': '# 引用\n'
  })
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  // 不真的打开浏览器：记下要打开的地址
  await launched.app.evaluate(({ shell }) => {
    const list: string[] = []
    ;(globalThis as unknown as { __opened: string[] }).__opened = list
    shell.openExternal = async (url: string) => {
      list.push(url)
    }
  })
  await page.getByText('assignment-01').first().click()
  await expect(readme().getByText('到这里了')).toBeAttached()
  startUrl = page.url()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('作业说明：链接上显示它指向哪里', async () => {
  await expect(readme().getByRole('link', { name: '20261029_测试1.md' })).toHaveAttribute('title', 'assignment-01/20261029_测试1.md')
  await expect(readme().getByRole('link', { name: '外链' })).toHaveAttribute('title', 'http://example.com/a')
  await expect(readme().getByRole('link', { name: '跳到第二节' })).toHaveAttribute('title', '#第二节')
  await expect(readme().getByRole('link', { name: '公用资料' })).toHaveAttribute('title', 'shared/')
})

test('作业说明：#标题 滚到这个标题', async () => {
  const heading = readme().getByRole('heading', { name: '第二节' })
  await readme().getByRole('link', { name: '跳到第二节' }).click()
  // 标题到了滚动区域的顶上
  const offset = (): Promise<number | null> =>
    heading.evaluate((h) => {
      let p = h.parentElement
      while (p && !(getComputedStyle(p).overflowY === 'auto' && p.scrollHeight > p.clientHeight)) p = p.parentElement
      return p && p.scrollTop > 0 ? Math.round(h.getBoundingClientRect().top - p.getBoundingClientRect().top) : null
    })
  await expect.poll(offset).toBeGreaterThanOrEqual(0)
  expect(await offset()).toBeLessThan(40)
  await readme().getByRole('link', { name: '外链' }).scrollIntoViewIfNeeded()
})

test('作业说明：网页和邮件交给系统打开', async () => {
  await readme().getByRole('link', { name: '外链' }).click()
  await readme().getByRole('link', { name: '邮件' }).click()
  await expect.poll(opened).toEqual(['http://example.com/a', 'mailto:t@example.com'])
})

test('作业说明：打不开的链接给提示', async () => {
  await readme().getByRole('link', { name: '坏链接' }).click()
  await expect(page.getByText('这个链接不能在应用里打开').first()).toBeVisible()
  await readme().getByRole('link', { name: '越界' }).click()
  await expect(page.getByText('这个链接不能在应用里打开')).toHaveCount(2)
  expect(await opened()).toEqual(['http://example.com/a', 'mailto:t@example.com'])
})

test('作业说明：作业文件夹外的文件夹给提示，不打开标签', async () => {
  await readme().getByRole('link', { name: '公用资料' }).click()
  await expect(page.getByText('这个文件夹不在当前作业里')).toBeVisible()
  await expect(tab('shared')).toHaveCount(0)
})

test('作业说明：文件夹在文件树里展开，同文件夹的文件在工作区里打开', async () => {
  const tree = page.getByRole('tree')
  await expect(tree.getByText('x.csv', { exact: true })).toHaveCount(0)
  await readme().getByRole('link', { name: '资料文件夹' }).click()
  await expect(tree.getByText('x.csv', { exact: true })).toBeVisible()

  await readme().getByRole('link', { name: '20261029_测试1.md' }).click()
  await expect(tab('20261029_测试1.md')).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toContainText('这是测试1的内容')
  expect(page.url()).toBe(startUrl)
})

test('编辑器：点一下只是把光标放进链接，⌘ + 点击才打开', async () => {
  await page.getByRole('tree').getByText('answer.md', { exact: true }).click()
  await expect(tab('answer.md')).toHaveAttribute('aria-selected', 'true')
  const node = editor().locator('[data-type="a"]').filter({ hasText: '笔记' })
  const notes = node.locator('.vditor-ir__link')

  // 按着 ⌘ 时链接是手形光标、有下划线
  const cursor = (): Promise<string> => node.evaluate((el) => getComputedStyle(el).cursor)
  const underline = (): Promise<string> => notes.evaluate((el) => getComputedStyle(el).textDecorationLine)
  await expect(notes).toBeVisible()
  expect(await underline()).toBe('none')
  await page.keyboard.down('Meta')
  await expect.poll(cursor).toBe('pointer')
  expect(await underline()).toBe('underline')
  await page.keyboard.up('Meta')
  await expect.poll(cursor).not.toBe('pointer')
  expect(await underline()).toBe('none')

  await notes.click()
  await expect(node).toHaveClass(/vditor-ir__node--expand/)
  await page.waitForTimeout(500)
  await expect(tab('notes.md')).toHaveCount(0)
  expect(await opened()).toHaveLength(2)

  await notes.click({ modifiers: ['Meta'] })
  await expect(tab('notes.md')).toHaveAttribute('aria-selected', 'true')

  await tab('answer.md').click()
  await editor().locator('.vditor-ir__link', { hasText: '网站' }).click({ modifiers: ['Meta'] })
  await expect.poll(opened).toEqual(['http://example.com/a', 'mailto:t@example.com', 'https://example.com/b'])
  expect(page.url()).toBe(startUrl)
})

test('编辑器：引用式链接 [文字][标签] 也是 ⌘ + 点击打开', async () => {
  await page.getByRole('tree').getByText('answer.md', { exact: true }).click()
  await expect(tab('answer.md')).toHaveAttribute('aria-selected', 'true')
  await editor().locator('[data-type="link-ref"]').filter({ hasText: '引用' }).click({ modifiers: ['Meta'] })
  await expect(tab('ref.md')).toHaveAttribute('aria-selected', 'true')
  expect(page.url()).toBe(startUrl)
})
