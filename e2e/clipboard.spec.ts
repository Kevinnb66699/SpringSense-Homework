// 「复制」按钮（#30，离线）：设置里 SSH 公钥的「复制」、错误详情里的「复制」真的把文字放进系统剪贴板（以前写剪贴板的权限被拒、却照样显示「已复制」）；
// 写不进去时显示「复制失败」，剪贴板不变；变成「已复制」/「复制失败」时的颜色过渡跟着「减少动态效果」。
// 应用菜单换成自己的（#45，main/appMenu.ts）以后，⌘C / ⌘V / ⌘Z / ⇧⌘Z 在 Markdown 编辑器、输入框里照样能用。
// 会动到系统剪贴板（只有这个文件碰它）：同时跑的几份（几个工作目录各自跑全套、--repeat-each）排队，一次一份；
// 开始前记下原来的内容，结束时剪贴板里还是这个文件放进去的文字才放回去（中途自己复制了东西就不动）
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const root = makeTempDir('clipboard-e2e-')
let launched: LaunchedApp
let app: ElectronApplication
let page: Page
let coursePath = ''

/** 系统剪贴板只有一个，别处同时在跑的这个文件也在用：排队的锁是一个固定的文件夹，建得出来就拿到了 */
const LOCK = join(tmpdir(), 'springsense-homework-e2e-clipboard.lock')
let locked = false

/** 拿着锁的进程已经不在了（崩了、被杀了，没来得及放），或者拿了 15 分钟还没放：锁作废 */
function lockIsStale(): boolean {
  try {
    if (Date.now() - statSync(LOCK).mtimeMs > 15 * 60_000) return true
    process.kill(Number(readFileSync(join(LOCK, 'pid'), 'utf8')), 0)
    return false
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

/** 等到拿到锁：别处在用时每半秒看一次 */
async function lockClipboard(): Promise<void> {
  for (;;) {
    try {
      mkdirSync(LOCK)
      locked = true
      writeFileSync(join(LOCK, 'pid'), String(process.pid))
      return
    } catch (e) {
      if (locked || (e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    if (lockIsStale()) rmSync(LOCK, { recursive: true, force: true })
    else await new Promise((r) => setTimeout(r, 500))
  }
}

/** 这个文件放进剪贴板的文字（哨兵、「复制」应该放进去的内容）：结束时剪贴板里还是其中之一，才放回原来的内容 */
const written = new Set<string>()
const readClip = (): Promise<string> => app.evaluate(({ clipboard }) => clipboard.readText())
/** 每次点之前先放一个哨兵：剪贴板里原来就有的文字不会让测试碰巧通过 */
const setClip = (text: string): Promise<void> => {
  written.add(text)
  return app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text)
}

test.beforeAll(async () => {
  // 先排队拿到剪贴板（前面可能还有几份在跑），再记下原来的内容
  test.setTimeout(20 * 60_000)
  await lockClipboard()
  written.clear()
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root)
  const course = await cloneFixtureCourse(ctx, fixture)
  coursePath = course.localPath
  writeLocal(course, { 'assignment-01/notes.md': '复制这一句\n', 'assignment-01/escaped.md': 'x\\(0\\) 和 \\(a\\)\n' })
  // 课程库没了：刷新时同步失败，有「查看详情」（错误详情弹窗，带 git 原始输出）
  rmSync(fixture.upstreamBare, { recursive: true, force: true })
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  app = launched.app
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  // 记下系统剪贴板原来的内容（结束时放回去）
  await app.evaluate(async ({ clipboard }) => {
    const g = globalThis as Record<string, unknown>
    g.__savedClipText = await clipboard.readText()
    g.__savedClipItems = await clipboard.read()
  })
  // 测试时窗口是隐藏的、不在前台：navigator.clipboard.writeText 要求页面有焦点（真实使用时点按钮的那一刻窗口就在前台）
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
})

test.afterAll(async () => {
  try {
    await app
      ?.evaluate(async ({ clipboard }, ours) => {
        // 剪贴板里已经不是这个文件放进去的了：是中途自己复制了东西，不动它
        if (!ours.includes(await clipboard.readText())) return
        const g = globalThis as Record<string, unknown>
        const items = g.__savedClipItems as Awaited<ReturnType<typeof clipboard.read>> | undefined
        try {
          if (items?.length) await clipboard.write(items)
          else clipboard.clear()
        } catch {
          await clipboard.writeText(String(g.__savedClipText ?? ''))
        }
      }, [...written])
      .catch((e) => console.log('[clipboard] 没能放回原来的内容', e))
    await launched?.app.close()
    removeDir(root)
  } finally {
    if (locked) rmSync(LOCK, { recursive: true, force: true })
    locked = false
  }
})

test('设置里 SSH 公钥的「复制」：剪贴板里就是这把公钥；颜色过渡跟着「减少动态效果」', async () => {
  await nav(page, '设置').click()
  await page.getByText('生成应用专用密钥', { exact: true }).click()
  const key = page.locator('code').filter({ hasText: /^ssh-ed25519 / })
  await expect(key).toBeVisible({ timeout: 30_000 })
  const pub = (await key.textContent())!
  expect(pub).toMatch(/^ssh-ed25519 AAAA\S+ springsense-homework@/)
  const region = page.getByRole('region', { name: 'SSH 密钥' })

  await setClip('SENTINEL-SSH')
  written.add(pub)
  // 按钮宽度、公钥折行的位置：复制后都不变（以前「已复制」比「复制」宽，公钥被挤得换行错位）
  const box = (): Promise<{ button: number; keyWidth: number; keyHeight: number }> =>
    region.evaluate((el) => {
      const code = el.querySelector('code')!
      const btn = code.nextElementSibling as HTMLElement
      return { button: btn.offsetWidth, keyWidth: code.offsetWidth, keyHeight: code.offsetHeight }
    })
  const before = await box()
  await region.getByRole('button', { name: '复制', exact: true }).click()
  await expect(region.getByRole('button', { name: '已复制', exact: true })).toBeVisible()
  expect(await box()).toEqual(before)
  await expect.poll(readClip).toBe(pub)
  // 过一会儿回到「复制」
  await expect(region.getByRole('button', { name: '复制', exact: true })).toBeVisible()

  const duration = (): Promise<string> => region.getByRole('button', { name: '复制', exact: true }).evaluate((el) => getComputedStyle(el).transitionDuration)
  // 换字时的淡入淡出
  const labelDuration = (): Promise<string> => region.getByText('已复制', { exact: true }).evaluate((el) => getComputedStyle(el).transitionDuration)
  expect(await duration()).not.toMatch(/^0s(, 0s)*$/)
  expect(await labelDuration()).not.toBe('0s')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await expect.poll(duration).toMatch(/^0s(, 0s)*$/)
    await expect.poll(labelDuration).toBe('0s')
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})

test('错误详情的「复制」：剪贴板里是标题、课程、git 命令和原始输出', async () => {
  await nav(page, '作业看板').click()
  await page.getByRole('banner').getByRole('button', { name: /^刷新/ }).click()
  await page.getByRole('button', { name: '查看详情' }).first().click({ timeout: 60_000 })
  const dialog = page.getByRole('dialog').filter({ hasText: '技术详情' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: /技术详情/ }).click()
  // 弹窗里显示的内容：标题；技术详情里一行一个：git 命令、原始输出的每一行、最后是时间和 Git 版本
  const title = (await dialog.getByRole('heading').textContent())!
  await expect(dialog.getByText(/^\$ git fetch/)).toBeVisible()
  const tech = await dialog.getByText(/^\$ git fetch/).locator('..').evaluate((el) => [...el.children].map((c) => c.textContent ?? ''))
  expect(tech.length).toBeGreaterThan(2)
  // 课程那一行：课程名（课程标签悬停时的说明）· 标签后面的说明
  const tag = dialog.getByTitle('2026-TEST', { exact: true })
  await expect(tag).toHaveText('TEST')
  const context = (await tag.locator('xpath=following-sibling::span[1]').textContent())!
  expect(context).toMatch(/^2026-TEST( · .+)?$/)
  // 和弹窗里显示的一模一样：标题、课程，空一行，命令和 git 的原始输出，空一行，时间和 Git 版本
  const expected = [title, `2026-TEST · ${context}`, '', ...tech.slice(0, -1), '', tech.at(-1)].join('\n')

  await setClip('SENTINEL-ERR')
  written.add(expected)
  // 布局宽度（弹窗打开动画的缩放不算）
  const copyWidth = (): Promise<number> => dialog.getByRole('button', { name: /复制/ }).evaluate((el) => (el as HTMLElement).offsetWidth)
  const widthBefore = await copyWidth()
  await dialog.getByRole('button', { name: '复制', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '已复制', exact: true })).toBeVisible()
  // 按钮宽度不变
  expect(await copyWidth()).toBe(widthBefore)
  await expect.poll(readClip).toBe(expected)
  // 颜色过渡跟着「减少动态效果」
  const duration = (): Promise<string> => dialog.getByRole('button', { name: /复制/ }).evaluate((el) => getComputedStyle(el).transitionDuration)
  expect(await duration()).not.toMatch(/^0s(, 0s)*$/)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await expect.poll(duration).toMatch(/^0s(, 0s)*$/)
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(dialog).toHaveCount(0)
})

test('换了应用菜单（#45）以后 ⌘C / ⌘V / ⌘Z / ⇧⌘Z 照样能用：Markdown 编辑器里、输入框（查找栏）里', async () => {
  await nav(page, '作业看板').click()
  await page.getByText('assignment-01').first().click()
  await page.getByRole('tree').getByText('notes.md', { exact: true }).click()
  const editor = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
  const para = editor.locator('p').first()
  await expect(para).toHaveText('复制这一句')
  await setClip('SENTINEL-KEYS')
  written.add('复制这一句')
  // 选中这一句 ⌘C，光标放到最后 ⌘V
  const select = (collapse: boolean): Promise<void> =>
    para.evaluate((p, c) => {
      ;(p.closest('.vditor-reset') as HTMLElement).focus()
      const r = document.createRange()
      r.selectNodeContents(p.firstChild!)
      if (c) r.collapse(false)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(r)
    }, collapse)
  await select(false)
  await page.keyboard.press('Meta+C')
  await expect.poll(readClip).toBe('复制这一句')
  await select(true)
  await page.keyboard.press('Meta+V')
  await expect(para).toHaveText('复制这一句复制这一句')
  await page.keyboard.press('Meta+Z')
  await expect(para).toHaveText('复制这一句')
  await page.keyboard.press('Meta+Shift+Z')
  await expect(para).toHaveText('复制这一句复制这一句')
  await page.keyboard.press('Meta+Z')
  await expect(para).toHaveText('复制这一句')

  // 输入框：查找栏
  await page.keyboard.press('Meta+F')
  const field = page.getByRole('textbox', { name: '查找', exact: true })
  await expect(field).toBeFocused()
  await field.pressSequentially('abc')
  written.add('abc')
  await page.keyboard.press('Meta+A')
  await page.keyboard.press('Meta+C')
  await expect.poll(readClip).toBe('abc')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Meta+V')
  await expect(field).toHaveValue('abcabc')
  await page.keyboard.press('Meta+Z')
  await expect(field).toHaveValue('abc')
  await page.keyboard.press('Meta+Shift+Z')
  await expect(field).toHaveValue('abcabc')
  await page.keyboard.press('Escape')
})

test('写不进剪贴板时显示「复制失败」，不再假装「已复制」；剪贴板不变', async () => {
  // 模拟写剪贴板的权限被拒（#30 以前的样子）
  await app.evaluate(({ session }) => {
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
  })
  await nav(page, '设置').click()
  const region = page.getByRole('region', { name: 'SSH 密钥' })
  await setClip('SENTINEL-DENIED')
  await region.getByRole('button', { name: '复制', exact: true }).click()
  await expect(region.getByRole('button', { name: '复制失败', exact: true })).toBeVisible()
  await expect(region.getByRole('button', { name: '已复制', exact: true })).toHaveCount(0)
  expect(await readClip()).toBe('SENTINEL-DENIED')
  // 过一会儿回到「复制」
  await expect(region.getByRole('button', { name: '复制', exact: true })).toBeVisible()
})

test('编辑器里复制再粘贴：文件里的 \\( \\) 是转义的括号（老师的题目里有），照原样粘贴，不当成 AI 回答里的公式（即时渲染、源码模式）', async () => {
  const line = 'x\\(0\\) 和 \\(a\\)'
  const file = (): string => readFileSync(join(coursePath, 'assignment-01', 'escaped.md'), 'utf8')
  await nav(page, '作业看板').click()
  await page.getByText('assignment-01').first().click()
  await page.getByRole('tree').getByText('escaped.md', { exact: true }).click()
  const editor = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
  // 编辑区里的字连着 Lute 画的转义标记（不显示的 \）
  await expect(editor.locator('p').first()).toHaveText(line)
  await setClip('SENTINEL-ESCAPED')
  written.add(line)
  // 即时渲染：选中这一段 ⌘C（剪贴板里是 Markdown），回车 ⌘V
  await editor.locator('p').first().evaluate((p) => {
    ;(p.closest('.vditor-reset') as HTMLElement).focus()
    const r = document.createRange()
    r.selectNodeContents(p)
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(r)
  })
  await page.keyboard.press('Meta+C')
  await expect.poll(readClip).toBe(line)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Meta+V')
  await expect(editor.locator('p')).toHaveCount(2)
  await expect(editor.locator('p').nth(1)).toHaveText(line)
  await expect(editor.locator('.katex')).toHaveCount(0)
  await page.keyboard.press('Meta+S')
  await expect.poll(file).toBe(`${line}\n\n${line}\n`)
  // 源码模式：选中第一行 ⌘C，放到最后 ⌘V（CodeMirror 的 EditorView 从 .cm-content 上取：el.cmTile.root.view）
  const toolbar = page.getByRole('toolbar', { name: '格式' }).filter({ visible: true })
  await toolbar.getByRole('button', { name: '源码 + 预览', exact: true }).click()
  const source = page.locator('.cm-content').filter({ visible: true }).first()
  type View = { state: { doc: { toString(): string; length: number } }; dispatch(spec: unknown): void; focus(): void }
  /** 选中从 anchor 到 head（head 是 -1 时光标放到最后），焦点放进编辑器，返回原文 */
  const cm = (anchor: number, head: number): Promise<string> =>
    source.evaluate(
      (el, [a, h]) => {
        const v = (el as unknown as { cmTile: { root: { view: View } } }).cmTile.root.view
        const end = v.state.doc.length
        v.dispatch({ selection: { anchor: a < 0 ? end : a, head: h < 0 ? end : h } })
        v.focus()
        return v.state.doc.toString()
      },
      [anchor, head] as const
    )
  await cm(0, line.length)
  await setClip('SENTINEL-ESCAPED')
  await page.keyboard.press('Meta+C')
  await expect.poll(readClip).toBe(line)
  await cm(-1, -1)
  await page.keyboard.press('Meta+V')
  await expect.poll(() => cm(-1, -1)).toBe(`${line}\n\n${line}\n${line}`)
  await page.keyboard.press('Meta+S')
  await expect.poll(file).toBe(`${line}\n\n${line}\n${line}`)
  await toolbar.getByRole('button', { name: '即时渲染', exact: true }).click()
})
