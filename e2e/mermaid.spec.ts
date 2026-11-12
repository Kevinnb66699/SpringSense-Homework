// Mermaid 图（离线，#49，mermaidRender.ts、markdownMermaid.ts、markdownMathCaret.ts）：
// 即时渲染里 ```mermaid 画成图（blob: 的图片，没有字），和公式块一样平时只显示图；点图 / 方向键进来露出原文、图跟着打的字变，离开只剩图；
// 方向键、点图旁边和公式块一样（在整篇最前 / 最后也能到图外面写）；保存的文件逐字节不变（没动的块），改了的块就是打的字；
// 撤销 / 重做时图在同一个赋值里放回去（不闪）；查找替换找不到图里的字、找得到原文（当前匹配在原文里时展开）；深浅色换了重画；
// 写错了留着上一张图（变淡）+ 一行原因；别的语言的代码块照旧；宽的图横向滚动；关了再打开读到哪不跳；
// 「源码 + 预览」、作业说明、老师的评语（不受信任）里也画；strict：画出的图片里 javascript: 链接被去掉、没有事件属性（%%{init}%% 改不成 loose），
// 标签里的外部图片不请求（主进程的 webRequest 数）；拖宽的图的滚动条不挪光标；双击图（和普通图片）不打开看大图的层；输入法拼字时不画拼了一半的字；
// 报错的第几行算上 %% 注释行；点原因那一行改原文；从只读预览复制图得到原文；新出现 / 离开的图有过渡；
// 减少动态效果时过渡都是 0。每种新样子在浅色 / 深色下各截一张图（test-results/mermaid-*.png）
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, writeLocal, type CourseFixture } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

/** 图的标签里的外部图片：一个请求都不能有（主进程的 webRequest 数这个地址） */
const TRACKER = 'mermaid-tracker.invalid'
const mm = (body: string): string => '```mermaid\n' + body + '\n```\n'
const FLOW = 'graph TD\n  A[开始] --> B{判断}\n  B -->|是| C[好]\n  B -->|否| D[结束]'
const VIEW = `before para\n\n${mm(FLOW)}\nafter para\n`
const README = `# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n\n${mm('graph LR\n  读题 --> 写答案 --> 提交')}`
/** 不受信任的内容里太大的图（超过 mermaidRender.ts 的 UNTRUSTED.text）：不画 */
const HUGE = mm(`graph TD\n  A["${'很长'.repeat(5100)}"]`)
const REVIEW = `# 评语\n\n流程图画得不错：\n\n${mm(`graph TD\n  A[审题] --> B["<img src='https://${TRACKER}/review.png'> 计算"]\n  B --> C[结论]`)}\n${HUGE}`
const BYTES = '| a | b |\n|---|---|\n| 1 | 22 |\n\n[链式法则](链式法则.md)\n\n~~~mermaid\ngraph TD\n    A-->B\n~~~\n\n```js\nlet x = 1\n```\n\nedit me\n'
const FILES: Record<string, string> = {
  'view.md': VIEW,
  'keys.md': VIEW,
  'edge.md': mm(FLOW),
  'live.md': `${mm('graph TD\n  A --> B')}\nend\n`,
  'bytes.md': BYTES,
  'block.md': BYTES,
  'undo.md': `para one\n\n${mm('graph TD\n  A --> B')}\npara two\n`,
  'find.md': `开始写作业\n\n${mm(FLOW)}`,
  'invalid.md': `${mm('graph TD\n  A --> B')}\nend\n`,
  'dark.md': mm('sequenceDiagram\n  Alice->>Bob: 你好\n  Bob-->>Alice: 好的'),
  'strict.md': `${mm(`%%{init: {"securityLevel": "loose"}}%%\ngraph TD\n  A[点我] --> B[链接]\n  B --> C["<img src='https://${TRACKER}/label.png'> 图"]\n  click A call window.__pwned()\n  click B href "javascript:window.__pwned=1"`)}\nend\n`,
  'xml.md': mm('graph TD\n  A["第一行<br>第二行 &amp; <b>粗</b>&nbsp;x"] --> B[中文 &lt;b&gt;]'),
  'wide.md': `top\n\n${mm(`graph LR\n  ${Array.from({ length: 24 }, (_, i) => `N${i}[节点${i}]`).join(' --> ')}`)}\nend\n`,
  'broken.md': `${mm('grph TD\n  A --> B')}\nend\n`,
  'list.md': '- item one\n\n  ```mermaid\n  graph TD\n    A-->B\n  ```\n- item two\n',
  'position.md': `${mm(FLOW)}\n${Array.from({ length: 80 }, (_, i) => `第 ${i + 1} 段，撑高文档。`).join('\n\n')}\n`,
  'comment.md': `${mm('%% 受力分析\ngraph TD\n  A --> B]\n  B --> C')}\nend\n`,
  'ime.md': `${mm('graph TD\n  A[开始] --> B')}\nend\n`,
  // 语言少写了一个字母（还是代码块），补上就画成图
  'motion.md': 'start\n\n```mermai\ngraph TD\n  动 --> 画\n```\n\nend\n',
  'motion2.md': 'start\n\n```mermai\ngraph TD\n  静 --> 止\n```\n\nend\n',
  'paste.md': 'start\n',
  // 普通图片（双击不弹 Vditor 看大图的那一层）
  'dot.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#4a7"/></svg>',
  'pic.md': 'top\n\n![小图](dot.svg)\n\nend\n'
}

const root = makeTempDir('mermaid-')
let fx: CourseFixture
let launched: LaunchedApp
let page: Page
let course: Course
/** 页面里（包括画图的 frame）试着发往 TRACKER 的请求 */
const attempts: string[] = []

const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const node = (): Locator => editor().locator('.vditor-ir__node[data-type="code-block"]').first()
const host = (scope: Locator = editor()): Locator => scope.locator('.ss-mermaid').first()
const image = (scope: Locator = editor()): Locator => host(scope).locator('img')
const tab = (name: string): Locator => page.getByRole('tablist', { name: '打开的文件' }).getByRole('tab', { name, exact: true })
const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')
const shot = (name: string): Promise<Buffer> => page.screenshot({ path: `test-results/mermaid-${name}.png`, animations: 'disabled' })

async function open(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(tab(name)).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toBeVisible()
}

/** 图画好了：blob: 的图片、有大小、不是报错；框长高的动画放完了（最后的样子） */
async function drawn(scope: Locator = editor()): Promise<string> {
  await expect(host(scope)).toHaveAttribute('data-state', 'ok')
  await expect.poll(() => image(scope).evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true)
  await expect.poll(() => host(scope).evaluate((h) => h.getAnimations().length)).toBe(0)
  const src = (await image(scope).getAttribute('src')) ?? ''
  expect(src).toMatch(/^blob:/)
  return src
}

/** ⌘S 保存，等文件内容变成 expected */
async function saved(name: string, expected: string): Promise<void> {
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file(name)).toBe(expected)
}

/** 光标在哪：在不在第一个 Mermaid 代码块的代码里（offset：代码里的第几个字）、```mermaid 那一行（info）、别的段落里（text：这一段的字） */
const where = (): Promise<{ in: 'code' | 'info' | 'other'; offset: number; text: string }> =>
  page.evaluate(() => {
    const r = getSelection()!.getRangeAt(0)
    const el = r.startContainer instanceof Element ? r.startContainer : r.startContainer.parentElement!
    const code = el.closest('.vditor-ir__node[data-type="code-block"] > pre > code')
    const info = el.closest('[data-type="code-block-info"]')
    const box = code ?? info
    if (!box) return { in: 'other' as const, offset: -1, text: el.closest('p, li')?.textContent ?? '' }
    const before = document.createRange()
    before.setStart(box, 0)
    before.setEnd(r.startContainer, r.startOffset)
    return { in: code ? ('code' as const) : ('info' as const), offset: before.toString().length, text: box.textContent ?? '' }
  })

/** 代码块原文看得见（展开了）/ 藏着（收起来了，动画放完） */
async function sourceShown(shown: boolean): Promise<void> {
  if (shown) await expect(node()).toHaveClass(/vditor-ir__node--expand/)
  else await expect(node()).not.toHaveClass(/vditor-ir__node--expand/)
  await expect
    .poll(() =>
      node()
        .locator(':scope > pre')
        .evaluate((p) => ({ visible: getComputedStyle(p).visibility === 'visible', tall: p.getBoundingClientRect().height > 20 }))
    )
    .toEqual({ visible: shown, tall: shown })
}

/** 点图的正中间 */
async function clickDiagram(): Promise<void> {
  const b = (await image().boundingBox())!
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
}

/**
 * 从现在起数：有没有哪一刻（每次 DOM 变了、放回图之后）图不见了（Mermaid 代码块里没有图、变成了空框）。
 * 返回读数的函数：边打字边换的时候应该一直是 0（不闪）
 */
async function watchFlicker(scope: Locator, block: string): Promise<() => Promise<number>> {
  await scope.evaluate((el, b) => {
    const w = window as unknown as { __flicker: number }
    w.__flicker = 0
    new MutationObserver(() => {
      if (Array.from(el.querySelectorAll(b)).some((n) => !n.querySelector('.ss-mermaid[data-state="ok"] > img, .ss-mermaid[data-state="failed"] > img'))) w.__flicker++
    }).observe(el, { childList: true, subtree: true, characterData: true, attributes: true })
  }, block)
  return () => page.evaluate(() => (window as unknown as { __flicker: number }).__flicker)
}

/** 代码里的字（编辑区里的，带 Lute 放在最后的换行） */
const codeText = (): Promise<string> => node().locator(':scope > pre > code').evaluate((c) => c.textContent ?? '')

/** 老师直接往作业库推一次提交 */
async function teacherPushes(path: string, content: string, message: string): Promise<void> {
  const work = join(root, 'remote', 'grader')
  if (!existsSync(work)) await git(root, ['clone', fx.originBare, work])
  mkdirSync(join(work, path, '..'), { recursive: true })
  writeFileSync(join(work, path), content)
  await git(work, ['add', '-A'])
  const who = { GIT_AUTHOR_NAME: 'M RY', GIT_AUTHOR_EMAIL: 'mry@school.example', GIT_COMMITTER_NAME: 'M RY', GIT_COMMITTER_EMAIL: 'mry@school.example' }
  await git(work, ['commit', '-m', message], who)
  await git(work, ['push', 'origin', 'HEAD:main'])
}

/** 光标放到 ```mermaid 那一行（语言）的最后 */
const caretAtInfoEnd = (): Promise<void> =>
  editor().evaluate((el) => {
    ;(el as HTMLElement).focus()
    const t = el.querySelector('[data-type="code-block-info"]')!.lastChild!
    const r = document.createRange()
    r.setStart(t, t.textContent!.length)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(r)
  })

/** 以后写成的图片（blob）里的 SVG 原文：URL.createObjectURL 时记下（页面的 CSP 不许 fetch blob:） */
async function recordSvgs(): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { __svgs?: string[] }
    if (w.__svgs) return
    const svgs: string[] = []
    w.__svgs = svgs
    const create = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (o: Blob | MediaSource) => {
      if (o instanceof Blob && o.type === 'image/svg+xml') void o.text().then((t) => svgs.push(t))
      return create(o)
    }
  })
  return () => page.evaluate(() => (window as unknown as { __svgs: string[] }).__svgs)
}

/** 主进程看到的、发往 TRACKER 的请求 */
const trackerRequests = (): Promise<string[]> => launched.app.evaluate(() => (globalThis as unknown as { __tracker: string[] }).__tracker)

test.beforeAll(async () => {
  const ctx = testContext(root)
  fx = await createCourseFixture(root, {
    'README.md': '# 2026-TEST\n',
    'assignment-01/README.md': README,
    'assignment-02/README.md': '# 作业 2\n\n截止时间：2099 年 2 月 1 日 21:00\n'
  })
  // 作业 2 交了，老师在作业库里写了评语（里面有 Mermaid 图，标签里有外部图片）
  await fx.remoteStudentCommit({ 'assignment-02/answer.md': '作业 2 的答案\n' }, '提交作业 2')
  await teacherPushes('assignment-02/REVIEW.md', REVIEW, 'assignment-02 review')
  course = await cloneFixtureCourse(ctx, fx)
  writeLocal(course, Object.fromEntries(Object.entries(FILES).map(([name, text]) => [`assignment-01/${name}`, text])))
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  // 页面里连试着请求都不能有（CSP 挡下的也算）：标签里的 <img> 在画之前就被过滤掉
  page.on('request', (r) => void (r.url().includes(TRACKER) && attempts.push(r.url())))
  // 记下（并拦下）发往 TRACKER 的请求：图里写的外部图片在画的时候、显示的时候都不能去请求
  await launched.app.evaluate(({ session }, host) => {
    const list: string[] = []
    ;(globalThis as unknown as { __tracker: string[] }).__tracker = list
    session.defaultSession.webRequest.onBeforeRequest({ urls: [`*://${host}/*`] }, (d, cb) => {
      list.push(d.url)
      cb({ cancel: true })
    })
  }, TRACKER)
  await page.getByText('assignment-01').first().click()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('即时渲染：平时只显示图（blob: 的图片，里面没有字），原文藏着；打开不改，保存后文件一个字节都不变', async () => {
  await open('view.md')
  await drawn()
  await sourceShown(false)
  // 放图的元素：不能编辑，只有一张图片，没有文字节点
  expect(await host().evaluate((h) => ({ editable: h.getAttribute('contenteditable'), kids: Array.from(h.childNodes, (n) => n.nodeName) }))).toEqual({ editable: 'false', kids: ['IMG'] })
  expect(await image().getAttribute('draggable')).toBe('false')
  await shot('ir-light')
  await editor().locator('p').last().click()
  await page.keyboard.press('End')
  await saved('view.md', VIEW)
})

test('点图：光标进原文的开头，原文出来、图在下面跟着打的字变；离开只剩图；保存的就是打的字', async () => {
  await open('live.md')
  const before = await drawn()
  await clickDiagram()
  expect(await where()).toMatchObject({ in: 'code', offset: 0 })
  await sourceShown(true)
  // 到代码最后一行的最后，换一行写新的一条边：Vditor 每个字都把这一块换成新的，图一直在（不闪成空框）
  const flicker = await watchFlicker(editor(), '.vditor-ir__node[data-type="code-block"]:has(> pre > code.language-mermaid)')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.press('Enter')
  await page.keyboard.type('B --> C[新节点]')
  await expect.poll(() => image().getAttribute('src')).not.toBe(before)
  const after = await drawn()
  expect(await flicker()).toBe(0)
  expect(after).not.toBe(before)
  await expect(node()).toHaveClass(/vditor-ir__node--expand/)
  // 图在原文下面
  const pre = (await node().locator(':scope > pre').boundingBox())!
  expect((await host().boundingBox())!.y).toBeGreaterThan(pre.y + pre.height - 1)
  await shot('ir-editing-light')
  const typed = await codeText()
  expect(typed).toContain('B --> C[新节点]')
  await editor().getByText('end', { exact: true }).click()
  await sourceShown(false)
  expect(await image().getAttribute('src')).toBe(after)
  await saved('live.md', '```mermaid\n' + typed + '```\n\nend\n')
})

test('双击图：和点一下一样改原文，不打开 Vditor 看大图的那一层（那一层的关闭按钮被 CSP 挡住，关不掉）', async () => {
  await open('view.md')
  await drawn()
  const b = (await image().boundingBox())!
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2)
  await page.waitForTimeout(500)
  await expect(page.locator('.vditor-img')).toHaveCount(0)
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('')
  expect((await where()).in).toBe('code')
  await sourceShown(true)
  await editor().getByText('after para', { exact: true }).click()
  await sourceShown(false)
})

test('双击普通图片：也不打开 Vditor 看大图的那一层（关不掉），文件不变', async () => {
  await open('pic.md')
  const img = editor().locator('img[src*="dot.svg"]')
  await expect.poll(() => img.evaluate((n: HTMLImageElement) => n.complete && n.naturalWidth > 0)).toBe(true)
  // 直接在图片上发双击（鼠标双击时第一下点进去会展开 ![](…) 原文、图片挪开，第二下不一定还落在图片上）
  await img.dispatchEvent('dblclick')
  await page.waitForTimeout(500)
  await expect(page.locator('.vditor-img')).toHaveCount(0)
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('')
  expect(file('pic.md')).toBe(FILES['pic.md'])
})

test('方向键：从上一行 ↓ / → 进来在代码开头，从下一行 ↑ / ← 进来在代码最后；代码最后一行 ↓ 出去，```mermaid 那一行 ↑ 出去', async () => {
  await open('keys.md')
  await drawn()
  const code = FLOW + '\n'
  await editor().getByText('before para', { exact: true }).click()
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.press('ArrowDown')
  expect(await where()).toMatchObject({ in: 'code', offset: 0 })
  await sourceShown(true)
  // 往下走过每一行，最后一行再 ↓ 到下一段
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown')
  expect((await where()).in).toBe('code')
  await page.keyboard.press('ArrowDown')
  expect(await where()).toMatchObject({ in: 'other', text: 'after para' })
  await sourceShown(false)
  // 从下一段 ↑ 进来：代码最后
  await page.keyboard.press('ArrowUp')
  expect(await where()).toMatchObject({ in: 'code', offset: code.length })
  await sourceShown(true)
  // 代码第一行 ↑ 到 ```mermaid 那一行，再 ↑ 到上一段
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowUp')
  expect((await where()).in).toBe('info')
  await page.keyboard.press('ArrowUp')
  expect(await where()).toMatchObject({ in: 'other', text: 'before para' })
  await sourceShown(false)
  // → / ←
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.press('ArrowRight')
  expect(await where()).toMatchObject({ in: 'code', offset: 0 })
  await editor().getByText('after para', { exact: true }).click()
  await page.keyboard.press('Meta+ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  expect(await where()).toMatchObject({ in: 'code', offset: code.length })
  // 点图右边：到后面的一段（和公式块一样）
  await editor().getByText('before para', { exact: true }).click()
  await sourceShown(false)
  const img = (await image().boundingBox())!
  await page.mouse.click(img.x + img.width + 30, img.y + img.height / 2)
  expect(await where()).toMatchObject({ in: 'other', text: 'after para' })
  await page.keyboard.type('Z')
  await saved('keys.md', VIEW.replace('after para', 'Zafter para'))
})

test('整篇只有一张图：↑ 到整篇最前面新开一行、最后一行 ↓ 到整篇最后新开一行，打的字存在图的前后', async () => {
  await open('edge.md')
  await drawn()
  await clickDiagram()
  await page.keyboard.press('ArrowUp')
  expect((await where()).in).toBe('info')
  await page.keyboard.press('ArrowUp')
  expect((await where()).in).toBe('other')
  await page.keyboard.type('T')
  await clickDiagram()
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown')
  expect((await where()).in).toBe('code')
  await page.keyboard.press('ArrowDown')
  expect((await where()).in).toBe('other')
  await page.keyboard.type('E')
  await saved('edge.md', `T\n\n${mm(FLOW)}\nE\n`)
})

test('保存：没动的块（~~~ 写法的 Mermaid、对不齐的表格、中文链接）逐字节不变；改了 Mermaid 的那一块就是打的字', async () => {
  await open('bytes.md')
  await drawn()
  await editor().getByText('edit me', { exact: true }).click()
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.type('X')
  await saved('bytes.md', BYTES.replace('edit me', 'edit meX'))
  // 只改 Mermaid 的原文：别的块照原文，这一块写的就是打的字
  await open('block.md')
  await drawn()
  await clickDiagram()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.type('-->C')
  await drawn()
  const typed = await codeText()
  expect(typed).toBe('graph TD\n    A-->B-->C\n')
  await editor().getByText('edit me', { exact: true }).click()
  const out = file('block.md')
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('block.md')).not.toBe(out)
  const text = file('block.md')
  expect(text.replace(/[`~]{3}mermaid\n[\s\S]*?\n[`~]{3}\n/, 'M')).toBe(BYTES.replace(/~~~mermaid\n[\s\S]*?\n~~~\n/, 'M'))
  expect(text).toMatch(/[`~]{3}mermaid\ngraph TD\n {4}A-->B-->C\n[`~]{3}\n/)
})

test('撤销 / 重做：原文回去、图在同一下里放回（不闪），一次撤销一次打字；存下来和原来一样', async () => {
  await open('undo.md')
  const first = await drawn()
  // Vditor 打开后要停顿 800ms 才记下打开时的样子
  await page.waitForTimeout(1000)
  await clickDiagram()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.type('X')
  await expect.poll(() => image().getAttribute('src')).not.toBe(first)
  const second = await drawn()
  await page.waitForTimeout(1000)
  // 点 Vditor 隐藏的「撤销」按钮（和 ⌘Z 走同一条路），在同一个任务里看：图已经在了，是原文那张（缓存的）
  const undo = (type: 'undo' | 'redo'): Promise<{ img: boolean; src: string | null; code: string }> =>
    editor().evaluate((el, t) => {
      const btn = el.closest('.vditor')!.querySelector(`.vditor-toolbar [data-type="${t}"]`)!
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      const img = el.querySelector('.ss-mermaid > img')
      return { img: !!img, src: img?.getAttribute('src') ?? null, code: el.querySelector('code.language-mermaid')?.textContent ?? '' }
    }, type)
  expect(await undo('undo')).toEqual({ img: true, src: first, code: 'graph TD\n  A --> B\n' })
  expect(await undo('redo')).toEqual({ img: true, src: second, code: 'graph TD\n  A --> BX\n' })
  await page.keyboard.press('Meta+Z')
  await expect.poll(codeText).toBe('graph TD\n  A --> B\n')
  expect(await drawn()).toBe(first)
  await editor().getByText('para two', { exact: true }).click()
  await saved('undo.md', FILES['undo.md'])
})

test('查找替换：图里的字找不到，原文里的找得到（当前匹配在原文里时展开）；全部替换后重画，存下来两处都换了', async () => {
  await open('find.md')
  await drawn()
  await editor().getByText('开始写作业', { exact: true }).click()
  await page.keyboard.press('Meta+Alt+F')
  const bar = page.getByRole('search', { name: '查找和替换' })
  await bar.getByRole('textbox', { name: '查找' }).fill('开始')
  // 段落里 1 处、原文里 1 处；图里画出来的「开始」不算
  await expect(bar.getByRole('status')).toHaveText(/^\d\/2$/)
  for (let i = 0; i < 2 && !(await node().evaluate((n) => n.classList.contains('vditor-ir__node--expand'))); i++) await bar.getByRole('textbox', { name: '查找' }).press('Enter')
  await sourceShown(true)
  await bar.getByRole('textbox', { name: '替换为' }).fill('起点')
  await bar.getByRole('button', { name: '全部替换' }).click()
  await expect(bar.getByRole('status')).toHaveText('已替换 2 处')
  await page.keyboard.press('Escape')
  await drawn()
  await saved('find.md', FILES['find.md'].replaceAll('开始', '起点'))
})

test('写错了：上一张图变淡留着，下面一行写原因（是属性，不是字）；改对了恢复', async () => {
  await open('invalid.md')
  const good = await drawn()
  await clickDiagram()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.type(' -->')
  await expect(host()).toHaveAttribute('data-state', 'failed')
  await expect(host()).toHaveAttribute('data-error', 'Mermaid 语法有误（第 2 行）')
  // 还是上一张画好的图（打 ' -->' 的中途 'A --> B ' 也画得出来，所以不一定是最开始那张）
  await expect.poll(() => image().evaluate((i: HTMLImageElement) => i.src.startsWith('blob:') && i.complete && i.naturalWidth > 0)).toBe(true)
  await expect.poll(() => image().evaluate((i) => getComputedStyle(i).opacity)).toBe('0.4')
  // 原因用 CSS 显示：放图的元素里还是只有图片
  expect(await host().evaluate((h) => ({ kids: Array.from(h.childNodes, (n) => n.nodeName), after: getComputedStyle(h, '::after').content }))).toEqual({
    kids: ['IMG'],
    after: '"Mermaid 语法有误（第 2 行）"'
  })
  await page.waitForTimeout(300)
  await shot('ir-error-light')
  // 离开后只剩变淡的图和原因那一行：点原因那一行是改原文（和公式的报错一样），不是到后面一行
  await editor().getByText('end', { exact: true }).click()
  await sourceShown(false)
  const reason = await host().evaluate((h) => {
    const r = h.getBoundingClientRect()
    const s = getComputedStyle(h)
    return { x: r.left + parseFloat(s.paddingLeft) + 20, y: r.bottom - parseFloat(s.paddingBottom) - 9 }
  })
  await page.mouse.click(reason.x, reason.y)
  expect((await where()).in).toBe('code')
  await sourceShown(true)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Meta+ArrowRight')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace')
  await expect(host()).toHaveAttribute('data-state', 'ok')
  expect(await image().getAttribute('src')).toBe(good)
  await expect.poll(() => image().evaluate((i) => getComputedStyle(i).opacity)).toBe('1')
})

test('一打开就画不出来（没有上一张图）：照旧显示代码，下面一行写原因；「源码 + 预览」里也一样；截图', async () => {
  const toolbar = page.getByRole('toolbar', { name: '格式' }).filter({ visible: true })
  const preview = page.getByRole('region', { name: '预览' })
  await open('broken.md')
  await expect(host()).toHaveAttribute('data-state', 'failed')
  await expect(host()).toHaveAttribute('data-error', /^认不出是哪种图/)
  await expect(image()).toHaveCount(0)
  // 没展开，代码照样看得见（和别的代码块一样）
  await expect(node()).not.toHaveClass(/vditor-ir__node--expand/)
  expect(await node().locator(':scope > pre').evaluate((p) => getComputedStyle(p).visibility === 'visible' && p.getBoundingClientRect().height > 20)).toBe(true)
  await page.waitForTimeout(300)
  await shot('ir-broken-light')
  // mermaid 数行时去掉了 %% 注释行：报的是代码块里的第几行（写错的是第 3 行）
  await open('comment.md')
  await expect(host()).toHaveAttribute('data-error', 'Mermaid 语法有误（第 3 行）')
  await open('broken.md')
  await expect(host()).toHaveAttribute('data-state', 'failed')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(host()).toHaveAttribute('data-state', 'failed')
  await page.waitForTimeout(300)
  await shot('ir-broken-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await toolbar.getByRole('button', { name: '源码 + 预览', exact: true }).click()
  await expect(page.locator('.cm-content').filter({ visible: true }).first()).toBeVisible()
  await expect(host(preview)).toHaveAttribute('data-state', 'failed')
  await expect(preview.locator('.ss-mermaid-source')).toBeVisible()
  await expect(preview.locator('.ss-mermaid-source')).toHaveText('grph TD\n  A --> B')
  await page.waitForTimeout(300)
  await shot('source-preview-broken-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(300)
  await shot('source-preview-broken-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await toolbar.getByRole('button', { name: '即时渲染', exact: true }).click()
  await expect(editor()).toBeVisible()
})

test('strict：画出的图片里 javascript: 链接被去掉、没有事件属性（%%{init}%% 改不成 loose），标签里的外部图片不请求；写成的 SVG 是合法的图片（<br>、&、中文）；拖宽的图的滚动条', async () => {
  const svgs = await recordSvgs()
  await open('strict.md')
  await drawn()
  await clickDiagram()
  expect((await where()).in).toBe('code')
  // 写成图片的 SVG：strict 时 javascript: 链接被去掉（<a> 没有 href；loose 时原样留着），标签里的 HTML 过滤过（没有 on… 属性）
  await expect.poll(async () => (await svgs()).filter((t) => t.includes('点我')).length).toBe(1)
  const svg = (await svgs()).find((t) => t.includes('点我'))!
  expect(svg).not.toMatch(/javascript:/i)
  expect(svg).toMatch(/<a\b/)
  expect(svg).not.toMatch(/<a\b[^>]*href=/)
  expect(svg).not.toMatch(/\son[a-z]+\s*=/i)
  expect(svg).not.toContain(TRACKER)
  // 画图的 frame 里的设置还是 strict（图里的 %%{init}%% 改不了）
  const level = await page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Mermaid"]')
    const m = (frame?.contentWindow as unknown as { mermaid: { mermaidAPI: { getSiteConfig(): { securityLevel: string } } } }).mermaid
    return m.mermaidAPI.getSiteConfig().securityLevel
  })
  expect(level).toBe('strict')
  await open('xml.md')
  await drawn()
  await open('wide.md')
  await drawn()
  // 宽的图在框里横向滚动，编辑区本身不横向滚动
  expect(await host().evaluate((h) => h.scrollWidth > h.clientWidth + 10)).toBe(true)
  expect(await editor().evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  await shot('ir-wide-light')
  // 用鼠标拖框下面的横向滚动条：照旧滚动，光标不动（不当成点在图的下面：不跳到后面一行、不新开一行、不展开原文）
  await editor().getByText('top', { exact: true }).click()
  await page.keyboard.press('Meta+ArrowRight')
  const at = await where()
  expect(at).toMatchObject({ in: 'other', text: 'top' })
  const bar = await host().evaluate((h: HTMLElement) => {
    const r = h.getBoundingClientRect()
    return { x: r.left + 20, y: r.top + h.clientTop + h.clientHeight + (h.offsetHeight - h.clientHeight - h.clientTop) / 2, room: h.offsetHeight - h.clientHeight }
  })
  expect(bar.room).toBeGreaterThan(0)
  await page.mouse.move(bar.x, bar.y)
  await page.mouse.down()
  await page.mouse.move(bar.x + 200, bar.y, { steps: 5 })
  await page.mouse.up()
  expect(await host().evaluate((h) => h.scrollLeft)).toBeGreaterThan(0)
  expect(await where()).toEqual(at)
  await expect(editor().locator('[data-math-gap]')).toHaveCount(0)
  await sourceShown(false)
  await page.waitForTimeout(300)
  expect(await trackerRequests()).toEqual([])
  expect(attempts).toEqual([])
})

test('列表项里的图：改同一个列表里的字（Vditor 重画整个列表）图马上放回、不重画；点图右边在这个列表项里接着写', async () => {
  await open('list.md')
  const src = await drawn()
  await editor().getByText('item two', { exact: true }).click()
  await page.keyboard.press('Meta+ArrowRight')
  // 打一个字：Vditor 把整个列表换成新的元素，同一轮里图就放回去了（还是同一张）
  const kept = await editor().evaluate((el) => {
    // 和打字一样：浏览器插字、发 input，Vditor 在 input 里同步重画
    document.execCommand('insertText', false, 'Z')
    return new Promise<string | null>((resolve) => requestAnimationFrame(() => resolve(el.querySelector('.ss-mermaid > img')?.getAttribute('src') ?? null)))
  })
  expect(kept).toBe(src)
  await expect(host()).toHaveAttribute('data-state', 'ok')
  const img = (await image().boundingBox())!
  await page.mouse.click(img.x + img.width + 30, img.y + img.height / 2)
  expect((await where()).in).toBe('other')
  await page.keyboard.type('Q')
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('list.md')).toContain('item twoZ')
  const text = file('list.md')
  expect(text).toMatch(/```mermaid\n\s*graph TD\n\s*A-->B\n\s*```/)
  expect(text).toMatch(/```\n+\s+Q\n- item twoZ/)
})

test('别的语言的代码块照旧是代码；只有 ```mermaid 画成图', async () => {
  await open('bytes.md')
  await drawn()
  await expect(editor().locator('.ss-mermaid')).toHaveCount(1)
  const js = editor().locator('code.language-js')
  await expect(js).toBeVisible()
  await expect(js).toHaveText('let x = 1\n')
})

test('关了再打开：图从缓存里马上放回，读到哪不跳', async () => {
  await open('position.md')
  await drawn()
  await editor().evaluate((e) => (e.scrollTop = 1200))
  await page.waitForTimeout(400)
  const top = await editor().evaluate((e) => e.scrollTop)
  await page.getByRole('button', { name: '关闭 position.md' }).click()
  await expect(tab('position.md')).toHaveCount(0)
  await open('position.md')
  await expect.poll(() => editor().evaluate((e) => Math.round(e.scrollTop))).toBe(Math.round(top))
  await page.waitForTimeout(500)
  expect(Math.abs((await editor().evaluate((e) => e.scrollTop)) - top)).toBeLessThan(2)
})

test('输入法拼字时不拿拼了一半的字画（图里不出现拼音、不报错），选定后再画', async () => {
  await open('ime.md')
  const before = await drawn()
  await clickDiagram()
  await sourceShown(true)
  // 光标放到「开始」后面
  await node()
    .locator(':scope > pre > code')
    .evaluate((c) => {
      const t = c.firstChild!
      const r = document.createRange()
      r.setStart(t, t.textContent!.indexOf('开始') + 2)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(r)
    })
  const cdp = await page.context().newCDPSession(page)
  try {
    // 每次停得比边打字边画的等待（150ms）久
    for (const t of ['j', 'ji', 'jie', "jie'", "jie's", "jie'sh", "jie'shu"]) {
      await cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length })
      await page.waitForTimeout(250)
    }
    expect(await codeText()).toContain("开始jie'shu")
    expect(await image().getAttribute('src')).toBe(before)
    await expect(host()).toHaveAttribute('data-state', 'ok')
    // 选定：Vditor 重画这一块，图在同一下里放回（不闪成空框），再画新的
    const flicker = await watchFlicker(editor(), '.vditor-ir__node[data-type="code-block"]:has(> pre > code.language-mermaid)')
    await cdp.send('Input.insertText', { text: '结束' })
    await expect.poll(() => image().getAttribute('src')).not.toBe(before)
    await drawn()
    expect(await flicker()).toBe(0)
  } finally {
    await cdp.detach()
  }
  expect(await codeText()).toBe('graph TD\n  A[开始结束] --> B\n')
  await editor().getByText('end', { exact: true }).click()
  await saved('ime.md', `${mm('graph TD\n  A[开始结束] --> B')}\nend\n`)
})

/** 从现在起记下编辑区里每个新放上的图（.ss-mermaid）、离开的图（.ss-mermaid-out）、图的状态变化，和那一刻它身上的动画（时长、从多高开始） */
async function recordMotion(): Promise<() => Promise<{ why: string; cls: string; state: string; anims: { ms: number; from: string }[] }[]>> {
  await editor().evaluate((el) => {
    const w = window as unknown as { __motion: unknown[]; __motionObserver?: MutationObserver }
    w.__motion = []
    w.__motionObserver?.disconnect()
    const note = (n: Element, why: string): void =>
      void w.__motion.push({
        why,
        cls: n.className,
        state: n.getAttribute('data-state') ?? '',
        anims: n.getAnimations().map((a) => ({ ms: Number((a.effect as KeyframeEffect).getTiming().duration), from: String((a.effect as KeyframeEffect).getKeyframes()[0]?.height ?? '') }))
      })
    w.__motionObserver = new MutationObserver((rs) => {
      for (const r of rs) {
        if (r.type === 'attributes') note(r.target as Element, 'state')
        else for (const n of r.addedNodes) if (n instanceof Element && n.matches('.ss-mermaid, .ss-mermaid-out')) note(n, 'add')
      }
    })
    w.__motionObserver.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state'] })
  })
  return () => page.evaluate(() => (window as unknown as { __motion: { why: string; cls: string; state: string; anims: { ms: number; from: string }[] }[] }).__motion)
}

test('出现 / 离开有过渡：语言补成 mermaid 时图从 0 展开、第一次有图时框长高；语言改掉、原文删光时收起再拿掉；减少动态效果时都不动', async () => {
  await open('motion.md')
  const log = await recordMotion()
  const settled = (): Promise<void> => expect.poll(() => editor().evaluate((el) => Array.from(el.querySelectorAll('.ss-mermaid, .ss-mermaid-out')).some((n) => n.getAnimations().length))).toBe(false)
  // 补上 d：新出现的图从 0 展开（200ms），第一次有图时框从原来的高度长高
  await caretAtInfoEnd()
  await page.keyboard.type('d')
  await drawn()
  await settled()
  let l = await log()
  expect(l.some((e) => e.why === 'add' && e.cls === 'ss-mermaid' && e.anims.some((a) => a.ms === 200 && a.from === '0px'))).toBe(true)
  // 第一次有图时框在动：从原来的高度长高；图来得早（框还在从 0 展开的开头）时不另外长高，接着那个展开放完（展开结束就是图的高度）——满负荷时会这样
  expect(l.some((e) => e.why === 'state' && e.state === 'ok' && e.anims.some((a) => a.ms === 200 && (a.from === '0px' || /^[1-9][\d.]*px$/.test(a.from))))).toBe(true)
  // 删掉 d：图收起、淡出，放完拿掉
  await page.keyboard.press('Backspace')
  await expect(editor().locator('.ss-mermaid, .ss-mermaid-out')).toHaveCount(0)
  l = await log()
  expect(l.some((e) => e.why === 'add' && e.cls === 'ss-mermaid-out' && e.anims.some((a) => a.ms === 200))).toBe(true)
  await expect(node().locator(':scope > pre > code')).toHaveClass('language-mermai')
  // 再补上：缓存里的图，也从 0 展开
  await page.keyboard.type('d')
  await drawn()
  await settled()
  l = await log()
  expect(l.filter((e) => e.why === 'add' && e.cls === 'ss-mermaid' && e.anims.some((a) => a.from === '0px'))).toHaveLength(2)
  // 原文删光：图收起再拿掉
  await node()
    .locator(':scope > pre > code')
    .evaluate((c) => {
      const r = document.createRange()
      r.selectNodeContents(c)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(r)
    })
  await page.keyboard.press('Backspace')
  await expect(editor().locator('.ss-mermaid, .ss-mermaid-out')).toHaveCount(0)
  l = await log()
  expect(l.filter((e) => e.why === 'add' && e.cls === 'ss-mermaid-out' && e.anims.some((a) => a.ms === 200))).toHaveLength(2)
  // 存下来没有图的东西
  await editor().getByText('end', { exact: true }).click()
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('motion.md')).toMatch(/^start\n\n```mermaid\n\n?```\n\nend\n$/)

  // 减少动态效果：一样出现、离开，但没有动画，也不留离开的那一层
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await open('motion2.md')
    const log2 = await recordMotion()
    await caretAtInfoEnd()
    await page.keyboard.type('d')
    await drawn()
    await page.keyboard.press('Backspace')
    await expect(editor().locator('.ss-mermaid, .ss-mermaid-out')).toHaveCount(0)
    const l2 = await log2()
    expect(l2.some((e) => e.why === 'add' && e.cls === 'ss-mermaid')).toBe(true)
    expect(l2.filter((e) => e.anims.length)).toEqual([])
    expect(l2.filter((e) => e.cls === 'ss-mermaid-out')).toEqual([])
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})

test('深色：按深色的配色重画（图的地址换了、颜色变深），换回浅色再换回来；截图', async () => {
  await open('dark.md')
  const light = await drawn()
  /** 图的平均亮度（时序图没有 HTML 标签，画到 canvas 上能读像素） */
  const luminance = (): Promise<number> =>
    image().evaluate(async (i: HTMLImageElement) => {
      const im = new Image()
      im.src = i.src
      await im.decode()
      const c = document.createElement('canvas')
      c.width = im.naturalWidth
      c.height = im.naturalHeight
      const ctx = c.getContext('2d')!
      ctx.drawImage(im, 0, 0)
      const d = ctx.getImageData(0, 0, c.width, c.height).data
      let sum = 0
      let n = 0
      for (let k = 0; k < d.length; k += 4)
        if (d[k + 3] > 200) {
          sum += (0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]) / 255
          n++
        }
      return sum / n
    })
  const lightLum = await luminance()
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect.poll(() => image().getAttribute('src')).not.toBe(light)
  await drawn()
  const darkLum = await luminance()
  expect(darkLum).toBeLessThan(lightLum - 0.15)
  // 每种样子的深色截图
  await open('view.md')
  await drawn()
  await page.waitForTimeout(300)
  await shot('ir-dark')
  await clickDiagram()
  await sourceShown(true)
  await shot('ir-editing-dark')
  await open('invalid.md')
  await drawn()
  await clickDiagram()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.type(' -->')
  await expect(host()).toHaveAttribute('data-state', 'failed')
  await page.waitForTimeout(300)
  await shot('ir-error-dark')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace')
  await expect(host()).toHaveAttribute('data-state', 'ok')
  await open('wide.md')
  await drawn()
  await shot('ir-wide-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await open('dark.md')
  // 浅色的那张还在缓存里：马上换回原来那张
  await expect.poll(() => image().getAttribute('src')).toBe(light)
})

test('源码 + 预览：预览里画成图，跟着打的字变；作业说明（只读预览）里也画；截图', async () => {
  const toolbar = page.getByRole('toolbar', { name: '格式' }).filter({ visible: true })
  const preview = page.getByRole('region', { name: '预览' })
  await open('view.md')
  await toolbar.getByRole('button', { name: '源码 + 预览', exact: true }).click()
  await expect(page.locator('.cm-content').filter({ visible: true }).first()).toBeVisible()
  const before = await drawn(preview)
  // 原文藏着（有图了），只显示图
  await expect(preview.locator('.ss-mermaid-source')).toBeHidden()
  await page.waitForTimeout(300)
  await shot('source-preview-light')
  const cm = page.locator('.cm-content').filter({ visible: true }).first()
  await cm.evaluate((el) => {
    const view = (el as unknown as { cmTile: { root: { view: { state: { doc: { toString(): string } }; dispatch(t: unknown): void; focus(): void } } } }).cmTile.root.view
    const at = view.state.doc.toString().indexOf('D[结束]') + 'D[结束]'.length
    view.dispatch({ selection: { anchor: at } })
    view.focus()
  })
  // 预览按块换：换上的那块先显示上一张图（不闪成空框）
  const flicker = await watchFlicker(preview, 'div.language-mermaid')
  await page.keyboard.type('\n  D --> E[再来]')
  await expect.poll(() => image(preview).getAttribute('src')).not.toBe(before)
  await drawn(preview)
  expect(await flicker()).toBe(0)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => image(preview).getAttribute('src')).not.toBe(before)
  await drawn(preview)
  await page.waitForTimeout(300)
  await shot('source-preview-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await toolbar.getByRole('button', { name: '即时渲染', exact: true }).click()
  await expect(editor()).toBeVisible()
  await page.keyboard.press('Meta+S')

  await tab('README.md').click()
  const readme = page.locator('.vditor-reset').filter({ visible: true }).first()
  await drawn(readme)
  await page.waitForTimeout(300)
  await shot('readme-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await drawn(readme)
  await page.waitForTimeout(300)
  await shot('readme-dark')
  await page.emulateMedia({ colorScheme: 'light' })

  // 复制作业说明里的一段（从「截止时间」选到图里）：剪贴板里是图的原文（```mermaid 代码块），不是只在这次打开时有效的 blob: 图片
  const copy = (whole: boolean): Promise<{ html: string; plain: string; prevented: boolean }> =>
    readme.evaluate((el, all) => {
      const r = document.createRange()
      if (all) r.selectNodeContents(el)
      else {
        const p = Array.from(el.querySelectorAll('p')).find((x) => x.textContent?.includes('截止时间'))!
        r.setStart(p.firstChild!, 0)
        r.setEnd(el.querySelector('.ss-mermaid')!, 1)
      }
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(r)
      const dt = new DataTransfer()
      const e = new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true })
      el.querySelector('p')!.dispatchEvent(e)
      return { html: dt.getData('text/html'), plain: dt.getData('text/plain'), prevented: e.defaultPrevented }
    }, whole)
  const SOURCE = 'graph LR\n  读题 --> 写答案 --> 提交'
  for (const whole of [false, true]) {
    const c = await copy(whole)
    expect(c.prevented).toBe(true)
    expect(c.html).toContain(`<pre><code class="language-mermaid">${SOURCE.replaceAll('>', '&gt;')}</code></pre>`)
    expect(c.html).toContain('截止时间')
    expect(c.html).not.toContain('blob:')
    expect(c.plain).toContain('截止时间')
    expect(c.plain).toContain(SOURCE)
  }
  // 粘贴进自己的文件：存下来是图的原文，编辑器里画成图
  const data = await copy(false)
  await open('paste.md')
  await editor().getByText('start', { exact: true }).click()
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.press('Enter')
  await editor().evaluate((el, d) => {
    const dt = new DataTransfer()
    dt.setData('text/html', d.html)
    dt.setData('text/plain', d.plain)
    const n = getSelection()?.anchorNode
    ;((n instanceof Element ? n : n?.parentElement) ?? el).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, data)
  await drawn()
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('paste.md')).toContain('```mermaid\n' + SOURCE + '\n```')
  expect(file('paste.md')).not.toContain('blob:')
  expect(file('paste.md')).toContain('截止时间')
})

test('减少动态效果：原文展开 / 收起、原因那一行、图的淡入都是 0；平时有过渡', async () => {
  const durations = (): Promise<string[]> =>
    page.evaluate(() => {
      const n = document.querySelector('.vditor-reset .vditor-ir__node[data-type="code-block"]:has(> .ss-mermaid)')!
      const pre = n.querySelector(':scope > pre')!
      const h = n.querySelector(':scope > .ss-mermaid')!
      const probe = document.createElement('img')
      probe.className = 'ss-mermaid-in'
      h.append(probe)
      const fade = getComputedStyle(probe).animationDuration
      probe.remove()
      return [getComputedStyle(pre).transitionDuration, getComputedStyle(h).transitionDuration, getComputedStyle(h, '::after').transitionDuration, fade]
    })
  /** 只读预览（作业说明）里原文收起 / 展开的过渡 */
  const previewDurations = (): Promise<string> =>
    page
      .locator('.vditor-reset')
      .filter({ visible: true })
      .first()
      .locator('.ss-mermaid-source')
      .evaluate((c) => getComputedStyle(c).transitionDuration)
  await tab('README.md').click()
  expect((await previewDurations()).split(',').some((x) => parseFloat(x) > 0)).toBe(true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect((await previewDurations()).split(',').every((x) => parseFloat(x) === 0)).toBe(true)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await open('view.md')
  await drawn()
  expect((await durations()).every((d) => d.split(',').some((x) => parseFloat(x) > 0))).toBe(true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    expect((await durations()).every((d) => d.split(',').every((x) => parseFloat(x) === 0))).toBe(true)
    await clickDiagram()
    await sourceShown(true)
    await editor().getByText('after para', { exact: true }).click()
    await sourceShown(false)
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})

test('老师的评语（不受信任的内容）：一样画成图，标签里的外部图片不请求；截图', async () => {
  await nav(page, '作业看板').click()
  await page.getByRole('radio', { name: /^历史作业/ }).click()
  const card = page.locator('article').filter({ hasText: 'assignment-02' })
  await card.getByRole('button', { name: '评语：作业 2', exact: true }).click()
  const viewer = page.getByRole('dialog', { name: /^老师的评语 · / })
  await expect(viewer.getByText('流程图画得不错')).toBeVisible()
  await drawn(viewer)
  await page.waitForTimeout(400)
  await shot('feedback-light')
  // 不受信任的内容里太大的图：不交给 mermaid 画，显示原文和一行原因
  const huge = viewer.locator('.ss-mermaid[data-state="failed"]')
  await expect(huge).toHaveAttribute('data-error', 'Mermaid 图太大了，不画（最多 10000 个字）')
  await expect(huge.locator('img')).toHaveCount(0)
  await huge.scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await huge.screenshot({ path: 'test-results/mermaid-feedback-too-big-light.png', animations: 'disabled' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(300)
  await huge.screenshot({ path: 'test-results/mermaid-feedback-too-big-dark.png', animations: 'disabled' })
  await viewer.locator('.ss-mermaid').first().scrollIntoViewIfNeeded()
  await drawn(viewer)
  await page.waitForTimeout(400)
  await shot('feedback-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  expect(await trackerRequests()).toEqual([])
  expect(attempts).toEqual([])
  // 对照：同样的地址直接放进页面就会去请求（这个数法数得到）
  await page.evaluate((t) => {
    const img = document.createElement('img')
    img.src = `https://${t}/control.png`
    document.body.append(img)
  }, TRACKER)
  await expect.poll(trackerRequests).toEqual([`https://${TRACKER}/control.png`])
})
