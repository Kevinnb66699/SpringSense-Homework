// 粘贴进即时渲染的编辑器（离线，markdownPaste.ts）：从 Google 文档、飞书复制的 HTML 加粗、斜体写在样式里，外面还包着一层不加粗的 <b>，
// 原来整段变成加粗、斜体没了、结尾的 ** 单独一段（显示成星号）；拖进来的也一样（Vditor 当粘贴处理）；回车后在空的一段里粘贴好几段，原来前面多一个空行。
// 每种都看存下来的文件（逐字节）。剪贴板用合成的粘贴、拖放事件（DataTransfer），不碰系统剪贴板
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'
import { CHATGPT_HTML, CHATGPT_PLAIN } from './chatgptClipboard'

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

/** 粘贴 ChatGPT 的回答（chatgptClipboard.ts）存下来的：公式成了 $…$、$$…$$，表格里的 | 写成 \vert，代码块里的不动 */
const CHATGPT_SAVED = String.raw`start

牛顿第二定律的**矢量形式**：

## **1. 矢量公式**

$$
\boxed{\sum \vec F=m\vec a}
$$

其中：

* $\sum\vec F$：合外力，单位 N。
* $\mathrm{m/s^2}$：加速度的单位。

由于质量 $m$ 是正数，所以**加速度 $\vec a$ 与合外力同向。**

| 符号                           | 含义     |
| ------------------------------ | -------- |
| $K=\frac12m\vert\vec v\vert^2$ | 动能     |
| $\Vert\vec F\Vert$             | 力的大小 |

$$
\boxed{
\begin{cases}
\sum F_x=ma_x\\
\sum F_y=ma_y
\end{cases}
}
$$

` + '```\n\\(这不是公式\\)\n```\n'

/** 飞书消息里复制出来的样子（照真的剪贴板的结构写的）：每一行是一个写着 white-space: pre 的 <span>，行和行之间是只有一个换行的 <span>；公式块的 \[、公式、\] 各占一行 */
const lark = (line: string): string => `<span class="text-only" style="white-space: pre;">${line}</span><span class="text-only" style="white-space: pre;">\n</span>`
const FEISHU_MESSAGE =
  "<meta charset='utf-8'><div dir=\"auto\" class=\"richTextContainer text-align-left\" data-lark-html-role=\"root\">" +
  ['一、证明', '4. 梯度：理解 \\(\\nabla\\) 算子。', '\\(\\vec F\\)\t力\t矢量', '', '力做的总功：', '\\[', '\\boxed{W_{A\\to B}=K_B-K_A}', '\\]', '', '其中 \\(m\\) 是质量，', '\\[', 'd(\\vec v\\cdot\\vec v)', '=2\\vec v\\cdot d\\vec v', '\\]', '结束。']
    .map(lark)
    .join('') +
  '</div>'

interface Case {
  /** 剪贴板里的内容 */
  data: Record<string, string>
  /** 粘贴前在 start 后面回车（在空的一段里粘贴）；false：光标在 start 后面直接粘贴 */
  enter?: boolean
  /** 拖进来（drop 事件）而不是粘贴 */
  drop?: boolean
  /** 存下来的文件 */
  saved: string
  /** 编辑区里有渲染好的公式 */
  math?: boolean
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
  'ChatGPT 网页复制的回答：公式换成 $…$、$$…$$（列表、加粗、表格里的也是），代码里的不动': {
    data: { 'text/html': CHATGPT_HTML, 'text/plain': CHATGPT_PLAIN },
    math: true,
    saved: CHATGPT_SAVED
  },
  '只有纯文字的 Markdown：\\( \\)、\\[ \\] 换成 $、$$，行内代码里的不动': {
    data: { 'text/plain': '根据：\n\n\\[\nW=\\int_A^B\\vec F\\cdot d\\vec r\n\\]\n\n其中 \\(W\\) 是功，`\\(x\\)` 不变。\n' },
    math: true,
    saved: 'start\n\n根据：\n\n$$\nW=\\int_A^B\\vec F\\cdot d\\vec r\n$$\n\n其中 $W$ 是功，`\\(x\\)` 不变。\n'
  },
  'Windows 上的剪贴板（HTML 外面还有 <html><body> 和 StartFragment 注释）：和 macOS 一样': {
    data: { 'text/html': `<html>\r\n<body>\r\n<!--StartFragment-->${CHATGPT_HTML.replace("<meta charset='utf-8'>", '')}<!--EndFragment-->\r\n</body>\r\n</html>`, 'text/plain': CHATGPT_PLAIN },
    math: true,
    saved: CHATGPT_SAVED
  },
  '只选了有序列表（里面一个代码块）：编号、代码块都在，不当成整个一段代码；HTML 里没标记的 \\( \\) 也换': {
    data: {
      'text/html': '<meta charset="utf-8"><ol start="3"><li>安装<pre><code>npm i</code></pre></li><li>运行 \\(x^2\\)</li></ol>',
      'text/plain': '安装\nnpm i\n运行 \\(x^2\\)'
    },
    math: true,
    saved: 'start\n\n3. 安装\n   ```\n   npm i\n   ```\n4. 运行 $x^2$\n'
  },
  '只有纯文字、用 \\( \\) 写公式：别处的 $ 是普通的字（$5），不和公式的 $ 配对': {
    data: { 'text/plain': '价格 $5，数量 \\(q\\)，收入 \\(R=5q\\)。' },
    math: true,
    saved: 'start\n\n价格 \\$5，数量 $q$，收入 $R=5q$。\n'
  },
  '飞书消息里复制的（每一行一个 <span>）：跨几行的公式块也换（原来只换了一行里的行内公式），几行字不连成一行': {
    data: { 'text/html': FEISHU_MESSAGE, 'text/plain': '一、证明\n4. 梯度：理解 \\(\\nabla\\) 算子。' },
    math: true,
    saved:
      'start\n\n一、证明\n4. 梯度：理解 $\\nabla$ 算子。\n$\\vec F$ 力\t矢量\n\n力做的总功：\n\n$$\n\\boxed{W_{A\\to B}=K_B-K_A}\n$$\n\n其中 $m$ 是质量，\n\n$$\nd(\\vec v\\cdot\\vec v)\n=2\\vec v\\cdot d\\vec v\n$$\n\n结束。\n'
  },
  '飞书消息里紧接在字下面的分隔线（只有 - 或 =）：上面的字不变成标题（Lute 会当成标题下划线），分隔线前面空一行': {
    data: {
      'text/html':
        "<meta charset='utf-8'><div dir=\"auto\" class=\"richTextContainer text-align-left\" data-lark-html-role=\"root\">" +
        ['通知', '明天上午 9 点交作业', '----------', '班长', '', 'Thanks,', 'Bob', '--', 'Sent from my iPhone'].map(lark).join('') +
        '</div>',
      'text/plain': '通知\n明天上午 9 点交作业\n----------\n班长'
    },
    saved: 'start\n\n通知\n明天上午 9 点交作业\n\n---\n\n班长\n\nThanks,\nBob\n\n--\nSent from my iPhone\n'
  },
  '从 ChatGPT 拖进来：和粘贴一样': {
    enter: false,
    drop: true,
    data: { 'text/html': CHATGPT_HTML, 'text/plain': CHATGPT_PLAIN },
    math: true,
    saved: CHATGPT_SAVED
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
  writeLocal(course, {
    'assignment-01/cell.md': '| a | b |\n| - | - |\n| x | y |\n',
    'assignment-01/math.md': '$$\nE=\n$$\n',
    'assignment-01/inline.md': '其中 $E=$ 是能量。\n',
    'assignment-01/ask.md': 'start\n',
    'assignment-01/ask-drop.md': 'start\n',
    'assignment-01/ask-inline.md': '其中 $E=$ 是能量。\n',
    'assignment-01/ask-cell.md': '| a | b |\n| - | - |\n| x | y |\n'
  })
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  // 粘贴 AI 回答里的公式：先设成「自动转换」（默认是每次弹窗问，问的流程在后面单独测）。设置记在 localStorage，重新加载后读到
  await page.evaluate(() => localStorage.setItem('ss.workspace.markdown', JSON.stringify({ pasteMath: 'convert' })))
  await page.reload()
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
    // 公式渲染出来了，没有露出 \( \[
    if (c.math) {
      await expect(editor().locator('.vditor-ir__preview .katex').first()).toBeVisible()
      await expect(editor().locator('.vditor-ir__preview').filter({ hasText: /\\[([]/ })).toHaveCount(0)
    }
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

test('ChatGPT 的公式粘贴到表格格子里：写成行内的 $…$，| 写成 \\vert（格子不断开）', async () => {
  await page.getByRole('tree').getByText('cell.md', { exact: true }).click()
  await expect(page.getByRole('tab', { name: 'cell.md', exact: true })).toHaveAttribute('aria-selected', 'true')
  /** 光标放到写着 text 的格子的最后 */
  const inCell = async (text: string): Promise<void> => {
    await editor().locator('td').filter({ hasText: text }).click()
    await page.keyboard.press('End')
  }
  // 一个行内公式（Vditor 粘贴 HTML）
  await inCell('x')
  await paste({ 'text/html': `<meta charset='utf-8'><span data-math-source="|x|" data-math-display="false">\\(|x|\\)</span>`, 'text/plain': '\\\\(|x|\\\\)' })
  // 一个公式块（块级的 HTML：当成纯文字放进格子，markdownTables.ts）
  await inCell('y')
  await paste({ 'text/html': `<div><span data-math-source="a|b" data-math-display="true">\\[\na|b\n\\]</span></div>`, 'text/plain': '\\\\[ a|b \\\\]' })
  await expect(editor().locator('td .vditor-ir__preview .katex')).toHaveCount(2)
  await expect(editor().locator('tr')).toHaveCount(2)
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('cell.md')).toBe('| a               | b           |\n| --------------- | ----------- |\n| x$\\vert x\\vert$ | y$a\\vert b$ |\n')
})

test('ChatGPT 的公式粘贴到公式块的原文里：只放公式原文，不带 \\( \\)、$', async () => {
  await page.getByRole('tree').getByText('math.md', { exact: true }).click()
  await expect(page.getByRole('tab', { name: 'math.md', exact: true })).toHaveAttribute('aria-selected', 'true')
  // 光标放到公式块原文「E=」的后面
  await editor().evaluate((el) => {
    ;(el as HTMLElement).focus()
    const code = el.querySelector('code[data-type="math-block"]')!
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent?.indexOf('E=') ?? -1
      if (i < 0) continue
      const range = document.createRange()
      range.setStart(n, i + 2)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
      return
    }
  })
  await paste({ 'text/html': `<meta charset='utf-8'><span data-math-source="mc^2" data-math-display="false">\\(mc^2\\)</span>`, 'text/plain': '\\\\(mc^2\\\\)' })
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('math.md')).toBe('$$\nE=mc^2\n$$\n')
})

test('ChatGPT 的公式粘贴到行内公式的原文里：只放公式原文，预览跟着变（Vditor 自己往行内公式里粘贴会出错，不更新预览）', async () => {
  await page.getByRole('tree').getByText('inline.md', { exact: true }).click()
  await expect(page.getByRole('tab', { name: 'inline.md', exact: true })).toHaveAttribute('aria-selected', 'true')
  await editor().evaluate((el) => {
    ;(el as HTMLElement).focus()
    const code = el.querySelector('code[data-type="math-inline"]')!
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent?.indexOf('E=') ?? -1
      if (i < 0) continue
      const range = document.createRange()
      range.setStart(n, i + 2)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
      return
    }
  })
  await paste({ 'text/html': `<meta charset='utf-8'><span data-math-source="mc^2" data-math-display="false">\\(mc^2\\)</span>`, 'text/plain': '\\\\(mc^2\\\\)' })
  await expect(editor().locator('.vditor-ir__preview .katex').first()).toContainText('mc')
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('inline.md')).toBe('其中 $E=mc^2$ 是能量。\n')
})

test('粘贴公式前先问（设置里改成「每次询问」）：Esc 这次不粘贴；保留原样；转换；勾「以后不再询问」后照这次的选择，设置里改回来；减少动态效果时弹窗没有动画', async () => {
  const dialog = page.getByRole('dialog', { name: /^检测到 \d+ 个公式/ })
  const prefSelect = (): Locator => page.locator('section').filter({ hasText: '粘贴 AI 回答里的公式' }).locator('.ant-select')
  /** 设置 → 编辑器 里选 label，回到这个作业 */
  const setPref = async (label: RegExp): Promise<void> => {
    await nav(page, '设置').click()
    await prefSelect().click()
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: label }).click()
    await nav(page, '作业看板').click()
    await page.getByText('assignment-01').first().click()
  }
  await setPref(/每次询问/)
  await openAtStart('ask.md')
  await page.keyboard.press('Enter')
  const plain = { 'text/plain': '其中 \\(x\\) 是位移，\\(t\\) 是时间。' }
  // 先问：编辑区不变，默认焦点在「转换」；Esc 这次不粘贴，光标还在原来的地方
  await paste(plain)
  await expect(dialog).toHaveAccessibleName('检测到 2 个公式，要转换成 $ 写法吗？')
  await expect(dialog.getByRole('button', { name: '转换', exact: true })).toBeFocused()
  await expect(editor()).not.toContainText('位移')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(editor()).not.toContainText('位移')
  await page.keyboard.type('a')
  // 减少动态效果：弹窗出现、消失都没有动画
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await paste(plain)
    await expect(dialog).toBeVisible()
    // 第二次问：还是「转换」有焦点（弹窗关上时卸掉，下次打开再自动聚焦）
    await expect(dialog.getByRole('button', { name: '转换', exact: true })).toBeFocused()
    expect(await dialog.evaluate((el) => (el.closest('.ant-modal-root') ?? el).getAnimations({ subtree: true }).length)).toBe(0)
    // 保留原样：照原样粘贴（\( 在 Markdown 里是转义的括号）
    await dialog.getByRole('button', { name: '保留原样', exact: true }).click()
    await expect(dialog).toHaveCount(0)
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  // 转换（先点一下弹窗里的字：编辑区的选区不动，粘贴还是放在原来的光标处）
  await paste(plain)
  await expect(dialog.getByRole('button', { name: '转换', exact: true })).toBeFocused()
  await dialog.getByText('直接粘贴会显示成乱码').click()
  await dialog.getByRole('button', { name: '转换', exact: true }).click()
  await expect(editor().locator('.vditor-ir__preview .katex')).toHaveCount(2)
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('ask.md')).toBe('start\n\na其中 \\(x\\) 是位移，\\(t\\) 是时间。其中 $x$ 是位移，$t$ 是时间。\n')
  // 勾「以后不再询问」+ 转换：之后不再问，直接转换；设置里显示「自动转换」，改回每次询问
  await page.keyboard.press('Enter')
  await paste({ 'text/plain': '再来 \\(y\\)' })
  await dialog.getByRole('checkbox', { name: '以后不再询问' }).check()
  await dialog.getByRole('button', { name: '转换', exact: true }).click()
  await page.keyboard.press('Enter')
  await paste({ 'text/plain': '不问了 \\(z\\)' })
  await expect(editor().locator('.vditor-ir__preview .katex')).toHaveCount(4)
  await expect(dialog).toHaveCount(0)
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('ask.md')).toContain('不问了 $z$')
  await nav(page, '设置').click()
  await expect(prefSelect()).toContainText('自动转换成 $ 写法')
  await setPref(/每次询问/)

  // 拖进来的也问
  await openAtStart('ask-drop.md')
  await paste({ 'text/html': CHATGPT_HTML, 'text/plain': CHATGPT_PLAIN }, { drop: true })
  await dialog.getByRole('button', { name: '转换', exact: true }).click()
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('ask-drop.md')).toBe(CHATGPT_SAVED)

  // 光标在行内公式里：问的是只放公式本身
  await page.getByRole('tree').getByText('ask-inline.md', { exact: true }).click()
  await expect(page.getByRole('tab', { name: 'ask-inline.md', exact: true })).toHaveAttribute('aria-selected', 'true')
  await editor().evaluate((el) => {
    ;(el as HTMLElement).focus()
    const t = el.querySelector('code[data-type="math-inline"]')!.firstChild!
    const range = document.createRange()
    range.setStart(t, (t.textContent ?? '').indexOf('E=') + 2)
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(range)
  })
  await paste({ 'text/html': `<meta charset='utf-8'><span data-math-source="mc^2" data-math-display="false">\\(mc^2\\)</span>`, 'text/plain': '\\\\(mc^2\\\\)' })
  await expect(dialog).toHaveAccessibleName('检测到 1 个公式，只放公式本身吗？')
  await dialog.getByRole('button', { name: '转换', exact: true }).click()
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('ask-inline.md')).toBe('其中 $E=mc^2$ 是能量。\n')

  // 几行字粘贴进表格格子
  await page.getByRole('tree').getByText('ask-cell.md', { exact: true }).click()
  await expect(page.getByRole('tab', { name: 'ask-cell.md', exact: true })).toHaveAttribute('aria-selected', 'true')
  await editor().locator('td').filter({ hasText: 'y' }).click()
  await page.keyboard.press('End')
  await paste({ 'text/html': `<div><span data-math-source="a|b" data-math-display="true">\\[\na|b\n\\]</span></div>`, 'text/plain': '\\\\[ a|b \\\\]' })
  await dialog.getByRole('button', { name: '转换', exact: true }).click()
  // 只问一次（格子里粘贴由表格那边管，原来同一次粘贴还会再问一遍、转换后放进去的没换）
  await expect(dialog).toHaveCount(0)
  await expect(editor().locator('td .vditor-ir__preview .katex')).toHaveCount(1)
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('ask-cell.md')).toBe('| a | b           |\n| - | ----------- |\n| x | y$a\\vert b$ |\n')
})
