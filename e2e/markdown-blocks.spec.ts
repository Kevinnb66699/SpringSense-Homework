// 保存时只重写改了的块（离线，markdownBlocks.ts）：打开有 YAML 头、硬换行、表格、指向中文文件名的链接、嵌套列表和列表里的代码、任务列表、公式、引用的文件，
// 在一段里打字再保存，文件里只有这一段变了，别的块一个字节都不变（以前整个文件按 Lute 的格式重排）；改表格的一格只有这张表重新对齐；
// 在任务项里打字、打勾只有这一行变了；打了字又删掉，保存的和原来一模一样
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const TABLE = '| 题号 | 答案 | 分数 |\n|---|---|---|\n| 1 | $x^2$ | 5 |\n| 2 | [链式法则](链式法则.md) | 10 |'
const DOC = `---
title: 作业 3
---

# 第三次作业

说明段落，第一行
第二行（两个空格的硬换行）\\
第三行（反斜杠）

${TABLE}

参考：[链式法则](链式法则.md)、[导数](../笔记/导数.md)

- 第一层
    - 第二层（四个空格缩进）

        \`\`\`python
        print("列表里的代码")
        \`\`\`
- 第一层的第二项

任务：

- [ ] 没做完的任务
- [x] 做完的任务

$$E = mc^2$$

> 引用
> 第二行

最后一段。
`
const FILES = ['last.md', 'middle.md', 'table.md', 'undo.md', 'task.md']

const root = makeTempDir('markdown-blocks-')
let launched: LaunchedApp
let page: Page
let course: Course

const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')

/** 在文件树里打开 assignment-01/name，等编辑器渲染好 */
async function open(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toBeVisible()
}

/** 光标放到 scope 里文字 text 的后面 */
async function caretAfter(scope: Locator, text: string): Promise<void> {
  await scope.evaluate((el, t) => {
    ;(el.closest('.vditor-reset') as HTMLElement).focus()
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent?.indexOf(t) ?? -1
      if (i < 0) continue
      const range = document.createRange()
      range.setStart(n, i + t.length)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
      return
    }
    throw new Error(`找不到 ${t}`)
  }, text)
}

/** ⌘S 保存，等文件内容变成 expected（或满足 check） */
async function saved(name: string, expected: string | ((text: string) => boolean)): Promise<void> {
  await page.keyboard.press('Meta+S')
  if (typeof expected === 'string') await expect.poll(() => file(name)).toBe(expected)
  else await expect.poll(() => expected(file(name))).toBe(true)
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 只改改了的地方\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
  course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, Object.fromEntries(FILES.map((name) => [`assignment-01/${name}`, DOC])))
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.getByText('assignment-01').first().click()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('在最后一段打字：只有这一段变了，表格、链接、列表、任务、公式、硬换行都照原文', async () => {
  await open('last.md')
  await caretAfter(editor().locator('p').filter({ hasText: '最后一段' }), '最后一段')
  await page.keyboard.type('改')
  await saved('last.md', DOC.replace('最后一段。', '最后一段改。'))
})

test('在中间的段落打字', async () => {
  await open('middle.md')
  await caretAfter(editor().locator('p').filter({ hasText: '任务：' }), '任务')
  await page.keyboard.type('一')
  await saved('middle.md', DOC.replace('任务：', '任务一：'))
})

test('改表格的一格：只有这张表重新对齐，别处不变', async () => {
  await open('table.md')
  await caretAfter(editor().locator('td').filter({ hasText: /^5$/ }), '5')
  await page.keyboard.type('0')
  const [before, after] = DOC.split(TABLE)
  await saved('table.md', (text) => text.startsWith(before) && text.endsWith(after) && text !== DOC && /\| 1 +\| \$x\^2\$ +\| 50 +\|/.test(text))
  // 表格里的中文链接按 Lute 的写；表格外面那个照原文
  expect(file('table.md')).toContain('参考：[链式法则](链式法则.md)')
})

test('在任务项里打字、打勾：只有这一行变了（勾选框后面一个空格，[x] 还是小写的），别的块照原文', async () => {
  await open('task.md')
  const item = editor().locator('li').filter({ hasText: '没做完的任务' })
  await caretAfter(item, '没做完的任务')
  await page.keyboard.type('改')
  await saved('task.md', DOC.replace('没做完的任务', '没做完的任务改'))
  await item.locator(':scope > input[type="checkbox"]').click()
  await saved('task.md', DOC.replace('- [ ] 没做完的任务', '- [x] 没做完的任务改'))
})

test('打了字又删掉：保存的和原来一模一样', async () => {
  await open('undo.md')
  await caretAfter(editor().locator('p').filter({ hasText: '最后一段' }), '最后一段')
  await page.keyboard.type('改')
  await saved('undo.md', DOC.replace('最后一段。', '最后一段改。'))
  await page.keyboard.press('Backspace')
  await saved('undo.md', DOC)
})
