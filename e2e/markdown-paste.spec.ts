// 粘贴进即时渲染的编辑器（离线，markdownPaste.ts）：从 Google 文档、飞书复制的 HTML 加粗、斜体写在样式里，外面还包着一层不加粗的 <b>，
// 原来整段变成加粗、斜体没了、结尾的 ** 单独一段（显示成星号）；拖进来的也一样（Vditor 当粘贴处理）；回车后在空的一段里粘贴好几段，原来前面多一个空行。
// 每种都看存下来的文件（逐字节）。剪贴板用合成的粘贴、拖放事件（DataTransfer），不碰系统剪贴板
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

/** Google 文档复制出来的样子（每个 span 都带一长串样式，这里留下会影响结果的几项） */
const GS = 'font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;'
const gspan = (text: string, weight = 400, italic = false): string => `<span style="${GS}font-weight:${weight};font-style:${italic ? 'italic' : 'normal'};">${text}</span>`
const GOOGLE_DOCS =
  '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-5c3f8a1e-7fff-4b2d-9e61-0a1b2c3d4e5f">' +
  `<h2 dir="ltr" style="line-height:1.38;margin-top:18pt;margin-bottom:6pt;"><span style="font-size:16pt;font-family:Arial,sans-serif;color:#000000;font-weight:400;font-style:normal;">Lab report</span></h2>` +
  `<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;">${gspan('Goal:', 700)}${gspan(' measure ')}${gspan('g', 400, true)}${gspan(' in the lab.')}</p>` +
  '<br>' +
  `<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;">${gspan('Second ')}${gspan('bold', 700)}${gspan('both', 700, true)}${gspan(' and ')}${gspan('struck', 400).replace('text-decoration:none', 'text-decoration:line-through')}.</p>` +
  '<ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">' +
  `<li dir="ltr" style="list-style-type:disc;${GS}font-weight:400;font-style:normal;" aria-level="1"><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation">${gspan('first item')}</p></li>` +
  `<li dir="ltr" style="list-style-type:disc;${GS}font-weight:400;font-style:normal;" aria-level="1"><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation">${gspan('second', 700)}${gspan(' item')}</p></li>` +
  '</ul></b><br class="Apple-interchange-newline">'

/** 飞书文档复制出来的样子：每一段是 <div class="ace-line">，加粗有 <strong> 也有写在样式里的，最后带一个放数据的空 span */
const FEISHU =
  '<meta charset="utf-8"><div data-page-id="doxcnXyZ" data-lark-html-role="root" data-docx-has-block-data="false">' +
  '<h2 class="heading-2 ace-line old-record-id-A1">实验报告</h2>' +
  '<div class="ace-line ace-line old-record-id-B2">这是<strong>重点：</strong>说明，<span style="font-weight: bold;">加粗的字</span>和<span style="font-style: italic;">斜体</span>，还有<span style="text-decoration: line-through;">删掉的</span>。</div>' +
  '<ul class="list-bullet1"><li class="ace-line ace-line old-record-id-C3" data-list="bullet"><div>第一项</div></li>' +
  '<li class="ace-line ace-line old-record-id-D4" data-list="bullet"><div><strong>第二项</strong>说明，<em>「引号」</em>里</div></li></ul>' +
  '<ol class="list-number1"><li class="ace-line ace-line old-record-id-E5" data-list="number"><div>步骤一</div></li></ol>' +
  '</div><span data-lark-record-data="{&quot;rootId&quot;:&quot;doxcnXyZ&quot;}" data-lark-record-format="docx/record" class="lark-record-clipboard"></span>'

interface Case {
  /** 剪贴板里的内容 */
  data: Record<string, string>
  /** 粘贴前在 start 后面回车（在空的一段里粘贴）；false：光标在 start 后面直接粘贴 */
  enter?: boolean
  /** 拖进来（drop 事件）而不是粘贴 */
  drop?: boolean
  /** 存下来的文件 */
  saved: string
}

const CASES: Record<string, Case> = {
  'Google 文档：标题、样式里的加粗 / 斜体 / 删除线、列表，外面那层 <b> 不算加粗': {
    data: { 'text/html': GOOGLE_DOCS, 'text/plain': 'Lab report\nGoal: measure g in the lab.\n\nSecond boldboth and struck.\nfirst item\nsecond item' },
    saved: 'start\n\n## Lab report\n\n**Goal:** measure *g* in the lab.\n\nSecond **bold*both*** and ~~struck~~.\n\n* first item\n* **second** item\n'
  },
  'Google 文档：一段里的几种样式（探测时的原样）': {
    data: {
      'text/html':
        '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:700;">Bold via style</span><span style="font-weight:400;"> normal </span><span style="font-style:italic;font-weight:400;">ital</span></p></b>',
      'text/plain': 'Bold via style normal ital'
    },
    saved: 'start\n\n**Bold via style** normal *ital*\n'
  },
  '飞书：标题、段落、列表；中文标点挪到 ** 外面（GitHub 上也是加粗）': {
    data: { 'text/html': FEISHU, 'text/plain': '实验报告\n这是重点：说明，加粗的字和斜体，还有删掉的。\n第一项\n第二项说明，「引号」里\n步骤一' },
    saved: 'start\n\n## 实验报告\n\n这是**重点**：说明，**加粗的字**和*斜体*，还有~~删掉的~~。\n\n* 第一项\n* **第二项**说明，「*引号*」里\n\n1. 步骤一\n'
  },
  '网页：标题、加粗、链接、列表，前面不多空行': {
    data: {
      'text/html':
        "<meta charset='utf-8'><h2 style=\"color:#333\">Intro</h2><p>Hello <b>bold</b>, <i>it</i> and <a href=\"https://example.com/page\">a link</a>.</p><ul><li>one</li><li>two <code>x</code></li></ul><ol><li>first</li></ol>",
      'text/plain': 'Intro\nHello bold, it and a link.\none\ntwo x\nfirst'
    },
    saved: 'start\n\n## Intro\n\nHello **bold**, *it* and [a link](https://example.com/page).\n\n* one\n* two `x`\n\n1. first\n'
  },
  '网页上的中文：<strong>重点：</strong>说明 存成 **重点**：说明': {
    data: {
      'text/html': '<p>这是<strong>重点：</strong>说明，见<a href="https://zh.wikipedia.org/wiki/%E5%87%BD%E6%95%B0">函数</a>。</p><p>第二段</p>',
      'text/plain': '这是重点：说明，见函数。\n第二段'
    },
    saved: 'start\n\n这是**重点**：说明，见[函数](https://zh.wikipedia.org/wiki/%E5%87%BD%E6%95%B0)。\n\n第二段\n'
  },
  '纯文字的 Markdown：前面不多空行': {
    data: { 'text/plain': '# Title\n\n- a\n- b\n\n**bold** and `code`\n' },
    saved: 'start\n\n# Title\n\n- a\n- b\n\n**bold** and `code`\n'
  },
  '光标在一段末尾（没回车）粘贴几段：插在这一段后面': {
    enter: false,
    data: { 'text/html': '<h2>Intro</h2><p>Hello</p>', 'text/plain': 'Intro\nHello' },
    saved: 'start\n\n## Intro\n\nHello\n'
  },
  '空的一段里粘贴一段字：照原来放在这一段里': {
    data: { 'text/html': '<p>pic <b>bold</b></p>', 'text/plain': 'pic bold' },
    saved: 'start\n\npic **bold**\n'
  },
  '从 Google 文档拖进来：和粘贴一样': {
    enter: false,
    drop: true,
    data: { 'text/html': GOOGLE_DOCS, 'text/plain': 'Lab report\nGoal: measure g in the lab.\n\nSecond boldboth and struck.\nfirst item\nsecond item' },
    saved: 'start\n\n## Lab report\n\n**Goal:** measure *g* in the lab.\n\nSecond **bold*both*** and ~~struck~~.\n\n* first item\n* **second** item\n'
  }
}

const root = makeTempDir('markdown-paste-')
let launched: LaunchedApp
let page: Page
let course: Course
const names = Object.keys(CASES).map((_, i) => `paste-${i + 1}.md`)

const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 粘贴\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
  course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, Object.fromEntries([...names, 'undo.md', 'enter.md', 'nothing.md'].map((n) => [`assignment-01/${n}`, 'start\n'])))
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.getByText('assignment-01').first().click()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

/** 在光标处粘贴 data（和 ⌘V 一样发给光标所在的元素）；drop：拖进来（拖放事件） */
async function paste(data: Record<string, string>, opts: { drop?: boolean } = {}): Promise<void> {
  await editor().evaluate(
    (el, [d, o]) => {
      const dt = new DataTransfer()
      for (const [type, value] of Object.entries(d)) dt.setData(type, value)
      const node = getSelection()?.anchorNode
      const target = (node instanceof Element ? node : node?.parentElement) ?? el
      const init = { bubbles: true, cancelable: true }
      target.dispatchEvent(o.drop ? new DragEvent('drop', { ...init, dataTransfer: dt }) : new ClipboardEvent('paste', { ...init, clipboardData: dt }))
    },
    [data, opts] as const
  )
}

/** 打开 name，光标放到 start 后面 */
async function openAtStart(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toContainText('start')
  await editor().evaluate((el) => {
    ;(el as HTMLElement).focus()
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent?.indexOf('start') ?? -1
      if (i < 0) continue
      const range = document.createRange()
      range.setStart(n, i + 5)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
      return
    }
  })
}

Object.entries(CASES).forEach(([title, c], i) => {
  test(title, async () => {
    const name = names[i]
    await openAtStart(name)
    if (c.enter !== false) await page.keyboard.press('Enter')
    await paste(c.data, { drop: c.drop })
    // 编辑区里没有落单的 **（原来结尾的 ** 单独一段）
    await expect(editor().locator(':scope > p').filter({ hasText: /^\*\*$/ })).toHaveCount(0)
    await page.keyboard.press('Meta+S')
    await expect.poll(() => file(name)).toBe(c.saved)
  })
})

test('空的一段里粘贴了什么也没插进去，马上回车：和没粘贴时一样新起一行（原来 2 秒内回车新起的一段被当成粘贴进来的，空行被去掉，回车像没按）', async () => {
  // 对照：不粘贴，回车两次再打字
  await openAtStart('enter.md')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('x')
  await expect(editor().locator(':scope > p').last()).toHaveText('x')
  const lines = await editor().locator(':scope > p').count()
  // Word、Pages 复制的带图片的内容（剪贴板里还有 RTF）：Vditor 读图片时出错（没设 base64ToLink），什么也没插进去
  await openAtStart('nothing.md')
  await page.keyboard.press('Enter')
  await paste({ 'text/html': '<p>pic <img src="data:image/png;base64,iVBORw0KGgo="></p>', 'text/plain': 'pic', 'text/rtf': '{\\rtf1 pic}' })
  await page.keyboard.press('Enter')
  await page.keyboard.type('x')
  await expect(editor().locator(':scope > p').last()).toHaveText('x')
  await expect(editor().locator(':scope > p')).toHaveCount(lines)
})

test('粘贴之后 ⌘Z：回到粘贴之前', async () => {
  await page.getByRole('tree').getByText('undo.md', { exact: true }).click()
  await expect(page.getByRole('tab', { name: 'undo.md', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toContainText('start')
  await editor().locator('p').filter({ hasText: 'start' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1000)
  await paste({ 'text/html': GOOGLE_DOCS, 'text/plain': 'Lab report' })
  await expect(editor().locator('h2')).toContainText('Lab report')
  await page.waitForTimeout(1000)
  await page.keyboard.press('Meta+Z')
  await expect(editor().locator('h2')).toHaveCount(0)
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('undo.md')).toBe('start\n')
})
