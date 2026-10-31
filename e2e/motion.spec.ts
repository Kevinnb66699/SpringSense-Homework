// 动画和终端快捷键（离线）：⌘J 在 Markdown 编辑器（不插入任务列表、内容不变）、终端、代码编辑器里都能开关终端，⌃`、⌃J 照样能用；
// 左右栏、终端面板展开 / 收起有过渡，动画中途里面的栏保持原来的宽度，最后的宽度、高度对；拖动条拖的时候没有过渡；
// 系统设置了「减少动态效果」时直接变（过渡时长为 0）；文件树展开文件夹时新出来的行淡入，键盘导航照常，大文件夹不动画；卡片悬停浮起
import { expect, test, type Locator, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const root = makeTempDir('motion-e2e-')
let launched: LaunchedApp
let page: Page

const big: Record<string, string> = {}
for (let i = 0; i < 150; i++) big[`assignment-01/big/f${String(i).padStart(3, '0')}.txt`] = `${i}\n`

const terminal = (): Locator => page.locator('section[aria-label="终端"]')
const screen = (): Promise<string> => page.locator('section[aria-label="终端"] .xterm-rows').innerText()
const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const row = (name: string): Locator => page.getByRole('tree').getByRole('treeitem', { name, exact: true })
const width = (panel: string): Promise<number> => page.locator(`[data-panel="${panel}"]`).evaluate((el) => Math.round(el.getBoundingClientRect().width))
const height = (panel: string): Promise<number> => page.locator(`[data-panel="${panel}"]`).evaluate((el) => Math.round(el.getBoundingClientRect().height))

/** 点按钮，在同一次 evaluate 里（React 提交之后、动画还没放完）读面板外框的过渡时长、宽高，里面那一栏的宽度，收起后的按钮在不在 */
function clickAndMeasure(label: string, panel: string) {
  return page.evaluate(
    async ([label, panel]) => {
      document.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!.click()
      await new Promise((r) => setTimeout(r, 0))
      const slot = document.querySelector<HTMLElement>(`[data-panel="${panel}"]`)!
      const box = slot.getBoundingClientRect()
      return {
        transition: getComputedStyle(slot).transitionDuration,
        width: Math.round(box.width),
        height: Math.round(box.height),
        inner: slot.firstElementChild ? Math.round(slot.firstElementChild.getBoundingClientRect().width) : 0,
        strip: !!document.querySelector('button[aria-label="展开文件栏"], button[aria-label="展开右栏"]')
      }
    },
    [label, panel] as const
  )
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root)
  const course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, { 'assignment-01/answer.md': '# 我的答案\n\n第一段文字。\n', 'assignment-01/notes/a.md': 'a\n', 'assignment-01/notes/b.md': 'b\n', 'assignment-01/notes/main.py': 'print(1)\n', ...big })
  launched = await launchApp({
    userData: ctx.paths.userData,
    env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9', SPRINGSENSE_TERMINAL_SHELL: '/bin/zsh -f -i' }
  })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('卡片悬停微微浮起；换页面时新页面淡入', async () => {
  const card = page.locator('article').filter({ hasText: 'assignment-01' }).first()
  await card.hover()
  await expect.poll(() => card.evaluate((el) => getComputedStyle(el).transform)).toBe('matrix(1, 0, 0, 1, 0, -1)')
  await page.mouse.move(1, 1)
  await expect.poll(() => card.evaluate((el) => getComputedStyle(el).transform)).toBe('none')
  // 进作业工作区：换上来的页面根元素在放淡入动画（一换上来就看，不等它放完）
  const names = await card.getByRole('heading').getByRole('button').evaluate(async (el: HTMLElement) => {
    const main = document.querySelector('main')!
    const before = main.firstElementChild
    el.click()
    const t0 = performance.now()
    while (main.firstElementChild === before && performance.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 0))
    return main.firstElementChild!.getAnimations().map((a) => (a as CSSAnimation).animationName ?? '')
  })
  expect(names.some((n) => n.includes('pageIn'))).toBe(true)
  await expect(page.getByRole('tree')).toBeVisible()
})

test('⌘J 在 Markdown 编辑器、终端、代码编辑器里都能开关终端；⌃`、⌃J 照样能用', async () => {
  test.skip(process.platform !== 'darwin', '终端只支持 macOS')
  const toggle = page.getByRole('button', { name: '终端', exact: true })
  await expect(toggle).toHaveAttribute('title', /⌘J/)

  // Markdown 编辑器里光标在文字中间：⌘J 打开终端，不插入任务列表、不算改动
  await row('answer.md').click()
  await expect(editor()).toBeVisible()
  await editor().getByText('第一段文字。').click()
  const before = await editor().innerHTML()
  await page.keyboard.press('Meta+KeyJ')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(terminal()).toBeVisible()
  expect(await editor().locator('input[type="checkbox"], .vditor-task').count()).toBe(0)
  expect(await editor().innerHTML()).toBe(before)
  await expect(page.getByText(/未保存/)).toHaveCount(0)
  await expect.poll(() => screen()).toContain('%')

  // 终端里：⌘J 收起（不发给 shell），⌃` 再打开，还是同一个终端
  await terminal().locator('.xterm').click()
  await page.keyboard.type("echo READY''1")
  await page.keyboard.press('Enter')
  await expect.poll(() => screen()).toMatch(/\nREADY1/)
  await page.keyboard.press('Meta+KeyJ')
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(terminal()).toHaveCount(0)
  await page.keyboard.press('Control+Backquote')
  await expect(terminal()).toBeVisible()
  await expect.poll(() => screen()).toMatch(/\nREADY1/)
  // ⌃J 也行（在终端里不再当成换行发给 shell）
  await terminal().locator('.xterm').click()
  await page.keyboard.type('echo NOT_SENT')
  await page.keyboard.press('Control+KeyJ')
  await expect(terminal()).toHaveCount(0)
  await page.keyboard.press('Meta+KeyJ')
  await expect(terminal()).toBeVisible()
  expect(await screen()).not.toMatch(/\nNOT_SENT/)
  await terminal().locator('.xterm').click()
  await page.keyboard.press('Control+C')

  // 代码编辑器里：⌘J 收起，内容不变
  await row('notes').click()
  await row('main.py').click()
  const code = page.locator('.cm-content').filter({ visible: true }).first()
  await expect(code).toHaveText('print(1)')
  await code.click()
  await page.keyboard.press('Meta+KeyJ')
  await expect(terminal()).toHaveCount(0)
  await page.keyboard.press('Meta+KeyJ')
  await expect(terminal()).toBeVisible()
  await expect(code).toHaveText('print(1)')
  await expect(page.getByText(/未保存/)).toHaveCount(0)
  // ⌃` 收起
  await page.keyboard.press('Control+Backquote')
  await expect(terminal()).toHaveCount(0)
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
})

test('左右栏、终端面板展开 / 收起有过渡，里面的栏不被挤；最后的宽度、高度对；拖动条拖的时候没有过渡', async () => {
  expect(await width('files')).toBe(244)
  expect(await width('side')).toBe(340)

  // 收起文件栏：外框在过渡，里面的文件栏还是 244 宽（裁掉，不挤）；放完换成窄条
  const mid = await clickAndMeasure('收起文件栏', 'files')
  expect(mid.transition).not.toMatch(/^0s(, 0s)*$/)
  expect(mid.inner).toBe(244)
  expect(mid.strip).toBe(false)
  await expect(page.getByRole('button', { name: '展开文件栏' })).toBeVisible()
  await expect.poll(() => width('files')).toBe(41)
  await expect(page.getByRole('tree')).toHaveCount(0)
  // 展开
  const opening = await clickAndMeasure('展开文件栏', 'files')
  expect(opening.transition).not.toMatch(/^0s(, 0s)*$/)
  expect(opening.inner).toBe(244)
  await expect.poll(() => width('files')).toBe(244)
  await expect(page.getByRole('tree')).toBeVisible()

  // 右栏
  const side = await clickAndMeasure('收起右栏', 'side')
  expect(side.inner).toBe(340)
  await expect(page.getByRole('button', { name: '展开右栏' })).toBeVisible()
  await expect.poll(() => width('side')).toBe(41)
  await page.getByRole('button', { name: '展开右栏' }).click()
  await expect.poll(() => width('side')).toBe(340)
  await expect(page.getByRole('tab', { name: /提交/ })).toBeVisible()

  // 拖动条（键盘、鼠标）：宽度马上变，没有过渡
  const handle = page.getByRole('separator', { name: '拖动调整文件栏宽度' })
  await handle.focus()
  await page.keyboard.press('ArrowRight')
  expect(await width('files')).toBe(260)
  expect(await page.locator('[data-panel="files"]').evaluate((el) => getComputedStyle(el).transitionDuration)).toMatch(/^0s(, 0s)*$/)
  await page.keyboard.press('ArrowLeft')
  expect(await width('files')).toBe(244)
  const drag = async (dx: number): Promise<void> => {
    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 200)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + 200, { steps: 4 })
  }
  await drag(-40)
  expect(await width('files')).toBe(204)
  await page.mouse.up()
  await drag(40)
  expect(await width('files')).toBe(244)
  await page.mouse.up()

  if (process.platform === 'darwin') {
    // 终端面板：高度在过渡，里面的面板一开始就是最后的高度；放完 240
    const term = await clickAndMeasure('终端', 'terminal')
    expect(term.transition).not.toMatch(/^0s(, 0s)*$/)
    expect(term.height).toBeLessThan(240)
    expect(await terminal().evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(240)
    await expect.poll(() => height('terminal')).toBe(240)
    await expect.poll(() => screen()).toContain('%')

    // 终端开着时收起文件栏：动画中途终端不跟着重排（xterm 的宽度只变一次），shell 只收到一次改大小
    await launched.app.evaluate(({ ipcMain }) => {
      const g = globalThis as { __ssResizes?: number }
      g.__ssResizes = 0
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
      const api = handlers.get('api')!
      handlers.set('api', (e: unknown, channel: unknown, ...args: unknown[]) => {
        if (channel === 'terminal.resize') g.__ssResizes!++
        return api(e, channel, ...args)
      })
    })
    const widths = await page.evaluate(async () => {
      const el = document.querySelector<HTMLElement>('section[aria-label="终端"] .xterm-screen')!
      const seen = [el.style.width]
      document.querySelector<HTMLElement>('button[aria-label="收起文件栏"]')!.click()
      const t0 = performance.now()
      while (performance.now() - t0 < 800) {
        await new Promise((r) => requestAnimationFrame(r))
        if (el.style.width !== seen[seen.length - 1]) seen.push(el.style.width)
      }
      return seen
    })
    expect(widths).toHaveLength(2)
    expect(parseFloat(widths[1])).toBeGreaterThan(parseFloat(widths[0]))
    await expect.poll(() => launched.app.evaluate(() => (globalThis as { __ssResizes?: number }).__ssResizes)).toBe(1)
    await page.getByRole('button', { name: '展开文件栏' }).click()
    await expect.poll(() => width('files')).toBe(244)

    await page.getByRole('button', { name: '终端', exact: true }).click()
    await expect(terminal()).toHaveCount(0)
    expect(await height('terminal')).toBe(0)
  }
})

test('系统设置了「减少动态效果」：直接变，过渡时长为 0', async () => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ss-motion').trim())).toBe('0ms')
    const files = await clickAndMeasure('收起文件栏', 'files')
    expect(files.transition).toMatch(/^0s(, 0s)*$/)
    expect(files.width).toBe(41)
    expect(files.strip).toBe(true)
    const back = await clickAndMeasure('展开文件栏', 'files')
    expect(back.transition).toMatch(/^0s(, 0s)*$/)
    expect(back.width).toBe(244)
    const side = await clickAndMeasure('收起右栏', 'side')
    expect(side.transition).toMatch(/^0s(, 0s)*$/)
    expect(side.width).toBe(41)
    await page.getByRole('button', { name: '展开右栏' }).click()
    expect(await width('side')).toBe(340)
    if (process.platform === 'darwin') {
      const term = await clickAndMeasure('终端', 'terminal')
      expect(term.transition).toMatch(/^0s(, 0s)*$/)
      expect(term.height).toBe(240)
      await page.getByRole('button', { name: '终端', exact: true }).click()
      await expect(terminal()).toHaveCount(0)
    }
    // 文件树的箭头、卡片悬停也不动
    expect(await row('notes').locator('svg').first().evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s')
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})

test('文件树：展开文件夹时新出来的行淡入，键盘导航照常；行很多的文件夹不动画', async () => {
  // 上一个用例展开了 notes：先收起
  if ((await row('notes').getAttribute('aria-expanded')) === 'true') await row('notes').click()
  await expect(row('a.md')).toHaveCount(0)
  const entering = await page.evaluate(async () => {
    document.querySelector<HTMLElement>('[role="treeitem"][aria-label="notes"]')!.click()
    await new Promise((r) => setTimeout(r, 0))
    return document.getAnimations().filter((a) => ((a as CSSAnimation).animationName ?? '').includes('ftRowIn')).length
  })
  expect(entering).toBe(3)
  await expect(row('notes')).toHaveAttribute('aria-expanded', 'true')
  // 键盘：左键收起、右键展开，下键马上能移到刚出来的行
  await row('notes').focus()
  await page.keyboard.press('ArrowLeft')
  await expect(row('notes')).toHaveAttribute('aria-expanded', 'false')
  await expect(row('a.md')).toHaveCount(0)
  await page.keyboard.press('ArrowRight')
  await expect(row('notes')).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(row('a.md')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(row('b.md')).toBeFocused()

  // 150 个文件的文件夹：一下子出来，不放动画
  const many = await page.evaluate(async () => {
    document.querySelector<HTMLElement>('[role="treeitem"][aria-label="big"]')!.click()
    await new Promise((r) => setTimeout(r, 0))
    return {
      rows: document.querySelectorAll('[role="treeitem"]').length,
      anims: document.getAnimations().filter((a) => ((a as CSSAnimation).animationName ?? '').includes('ftRowIn')).length
    }
  })
  expect(many.anims).toBe(0)
  expect(many.rows).toBeGreaterThan(150)
  await expect(row('f149.txt')).toBeAttached()
  await row('big').click()
  await expect(row('f000.txt')).toHaveCount(0)
})
