// 外观壁纸 →「自定义 CSS」（issue #43，离线）：打字停下后马上用到整个应用上、关掉开关就拿掉、重启后还在；
// 按住 ⌥ 启动（SPRINGSENSE_SAFE_CSS=1）这一次不加载并提示；恢复默认（能撤销）；导入 / 导出 .css（主进程里换掉系统对话框）；
// 点主题变量插进编辑器（随深浅变的套在现在的 :root[data-theme] 里）；太大的、引用网上地址的不用也不存；存着的文件太大时说明、改了后留 .bak；
// 减少动态效果时动画都是 0（自己插的时长也是）
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { launchApp, type LaunchedApp } from './app'

let root = ''
let userData = ''
let launched: LaunchedApp | null = null
const errors: string[] = []

const RED = ':root { --ss-primary: #d6455d !important; --ss-paper: rgb(18, 52, 86) !important; }\n'
const SKIPPED = '按住了 ⌥：这次没有加载自定义 CSS，可以在 外观壁纸 → 自定义 CSS 里改'

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'springsense-css-'))
  userData = join(root, 'userData')
  mkdirSync(userData)
  errors.length = 0
})

test.afterEach(async () => {
  try {
    await launched?.app.close()
  } finally {
    launched = null
    rmSync(root, { recursive: true, force: true })
  }
  expect(errors).toEqual([])
})

/** 启动应用（同一个数据目录）；stored：先写好存着的 CSS 和开关 */
async function start(opts: { stored?: { css: string; enabled?: boolean }; env?: Record<string, string> } = {}): Promise<Page> {
  if (opts.stored) {
    writeFileSync(join(userData, 'custom-theme.css'), opts.stored.css)
    if (opts.stored.enabled !== undefined) writeFileSync(join(userData, 'custom-theme.json'), JSON.stringify({ enabled: opts.stored.enabled }))
  }
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9', ...opts.env } })
  launched.page.on('pageerror', (e) => errors.push(e.message))
  await expect(launched.page.getByRole('navigation', { name: '主导航' })).toBeVisible()
  return launched.page
}

async function relaunch(env: Record<string, string> = {}): Promise<Page> {
  await launched?.app.close()
  launched = null
  return start({ env })
}

const editor = (page: Page): Locator => page.getByRole('textbox', { name: '自定义 CSS' })
const toggle = (page: Page): Locator => page.getByRole('switch', { name: '启用自定义 CSS' })
const variable = (page: Page, name: string): Locator => page.getByRole('button', { name: new RegExp(`^插入 ${name}：`) })
const styleTag = (page: Page): Locator => page.locator('style#ss-custom-css')
const toast = (page: Page, text: string | RegExp): Locator => page.locator('.ant-message-notice').filter({ hasText: text })

/** <html> 上算出来的 CSS 变量 */
const cssVar = (page: Page, name: string): Promise<string> => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name)
const bodyBg = (page: Page): Promise<string> => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
/** 存着的 CSS（还没存过是空的） */
const stored = (): string => (existsSync(join(userData, 'custom-theme.css')) ? readFileSync(join(userData, 'custom-theme.css'), 'utf8') : '')
const storedFlag = (): unknown => JSON.parse(readFileSync(join(userData, 'custom-theme.json'), 'utf8'))

async function openTab(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '外观壁纸', exact: true }).click()
  await page.getByRole('tab', { name: '自定义 CSS', exact: true }).click()
  await expect(editor(page)).toBeVisible()
}

/**
 * 编辑器里的字全部换成 text：全选后粘贴（和用户粘贴一样走 CodeMirror 的粘贴，不经过自动补全、自动补括号；
 * keyboard.insertText 让 Chromium 往 contenteditable 里一行一行插，200 KB 要几分钟）
 */
async function typeCss(page: Page, text: string): Promise<void> {
  await editor(page).click()
  await page.keyboard.press('ControlOrMeta+a')
  if (!text) return page.keyboard.press('Backspace')
  await page.evaluate((t) => {
    const data = new DataTransfer()
    data.setData('text/plain', t)
    document.querySelector('.cm-content')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, text)
}

/** 编辑器里现在的字 */
const editorText = (page: Page): Promise<string> =>
  page.evaluate(() => {
    // CodeMirror 挂在 DOM 上的（EditorView.findFromDOM 也是这么找的）
    const tile = (document.querySelector('.cm-content') as unknown as { cmTile?: { root?: { view?: { state: { doc: { toString(): string } } } } } }).cmTile
    const view = tile?.root?.view
    if (!view) throw new Error('找不到编辑器')
    return view.state.doc.toString()
  })

/** 等动画放完（截图前；一直转的不等，最多等 2 秒） */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => {
    const once = document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
    return Promise.race([Promise.all(once.map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 2000))])
  })
}

test('打字后用到整个应用上（等打字停下）、存进 custom-theme.css；关掉开关就拿掉，打开又有；重启后还在', async () => {
  const page = await start()
  const defaultPrimary = await cssVar(page, '--ss-primary')
  const defaultBg = await bodyBg(page)
  expect(defaultPrimary.toLowerCase()).toBe('#3355c8')
  await openTab(page)
  // 空的时候显示例子（占位文字），开关默认开着
  await expect(page.locator('.cm-placeholder')).toContainText('--ss-primary')
  await expect(toggle(page)).toBeChecked()

  await typeCss(page, RED)
  await expect.poll(() => cssVar(page, '--ss-primary')).toBe('#d6455d')
  await expect.poll(() => bodyBg(page)).toBe('rgb(18, 52, 86)')
  // <style> 放在 <body> 最后面（在所有自带的样式后面）
  expect(await styleTag(page).evaluate((el) => el.parentElement === document.body && !document.head.contains(el))).toBe(true)
  await expect.poll(stored).toBe(RED)
  await expect(page.getByLabel('大小')).toHaveText(/^0\.\d KB \/ 200 KB$/)
  await settle(page)
  await page.screenshot({ path: test.info().outputPath('custom-css-applied.png') })

  // 关掉：马上拿掉（不等），开关存下来；编辑器里的字还在
  await toggle(page).click()
  await expect(styleTag(page)).toHaveCount(0)
  expect((await cssVar(page, '--ss-primary')).toLowerCase()).toBe('#3355c8')
  expect(await bodyBg(page)).toBe(defaultBg)
  await expect(page.getByText('「启用自定义 CSS」关着：上面的 CSS 没有用到界面上。')).toBeVisible()
  await expect.poll(storedFlag).toEqual({ enabled: false })
  expect(await editorText(page)).toBe(RED)
  await toggle(page).click()
  await expect.poll(() => cssVar(page, '--ss-primary')).toBe('#d6455d')
  await expect(page.getByText('「启用自定义 CSS」关着：上面的 CSS 没有用到界面上。')).toHaveCount(0)
  await expect.poll(storedFlag).toEqual({ enabled: true })

  // 改一下，马上重启：停下后存好的那份在，一打开就用上（不用进外观页）
  await typeCss(page, RED.replace('#d6455d', '#2a9d8f'))
  await expect.poll(stored).toContain('#2a9d8f')
  const again = await relaunch()
  await expect.poll(() => cssVar(again, '--ss-primary')).toBe('#2a9d8f')
  await expect(toast(again, SKIPPED)).toHaveCount(0)
  await openTab(again)
  expect(await editorText(again)).toContain('#2a9d8f')

  // 关着重启：不加载
  await toggle(again).click()
  await expect.poll(storedFlag).toEqual({ enabled: false })
  const off = await relaunch()
  await expect(off.locator('#root')).not.toBeEmpty()
  await openTab(off)
  await expect(toggle(off)).not.toBeChecked()
  await expect(styleTag(off)).toHaveCount(0)
  expect((await cssVar(off, '--ss-primary')).toLowerCase()).toBe('#3355c8')
})

test('按住 ⌥ 启动（SPRINGSENSE_SAFE_CSS=1）：这一次不加载并提示；页里说明原因，「这次也加载」后用上；下次正常启动照常加载', async () => {
  const page = await start({ stored: { css: RED, enabled: true }, env: { SPRINGSENSE_SAFE_CSS: '1' } })
  await expect(toast(page, SKIPPED)).toBeVisible()
  await expect(styleTag(page)).toHaveCount(0)
  expect((await cssVar(page, '--ss-primary')).toLowerCase()).toBe('#3355c8')
  await openTab(page)
  const alert = page.getByRole('alert').filter({ hasText: '这次启动时按住了 ⌥，自定义 CSS 没有加载' })
  await expect(alert).toBeVisible()
  // 存着的 CSS 照样在编辑器里，可以改；改了也先不用上
  expect(await editorText(page)).toBe(RED)
  await typeCss(page, RED.replace('#d6455d', '#e76f51'))
  await expect.poll(stored).toContain('#e76f51')
  await expect(styleTag(page)).toHaveCount(0)
  await settle(page)
  await page.screenshot({ path: test.info().outputPath('custom-css-safe-mode.png') })
  await alert.getByRole('button', { name: '这次也加载' }).click()
  await expect.poll(() => cssVar(page, '--ss-primary')).toBe('#e76f51')
  await expect(alert).toHaveCount(0)

  // 按住 ⌥ 但没有要加载的（开关关着）：不提示
  await toggle(page).click()
  await expect.poll(storedFlag).toEqual({ enabled: false })
  const quiet = await relaunch({ SPRINGSENSE_SAFE_CSS: '1' })
  await openTab(quiet)
  await expect(quiet.getByRole('alert').filter({ hasText: '按住了 ⌥' })).toHaveCount(0)
  await expect(toast(quiet, SKIPPED)).toHaveCount(0)

  // 正常启动（没按 ⌥）照常加载
  await toggle(quiet).click()
  await expect.poll(storedFlag).toEqual({ enabled: true })
  const normal = await relaunch()
  await expect.poll(() => cssVar(normal, '--ss-primary')).toBe('#e76f51')
  await expect(toast(normal, SKIPPED)).toHaveCount(0)
})

test('恢复默认：清空、拿掉、存成空的，「撤销」放回去；太大的 CSS 不用也不存', async () => {
  const page = await start({ stored: { css: RED, enabled: false } })
  await openTab(page)
  await page.getByRole('button', { name: '恢复默认', exact: true }).click()
  const done = toast(page, '已恢复默认：清空了自定义 CSS')
  await expect(done).toBeVisible()
  expect(await editorText(page)).toBe('')
  await expect.poll(stored).toBe('')
  await expect.poll(storedFlag).toEqual({ enabled: true })
  await expect(toggle(page)).toBeChecked()
  await expect(page.getByRole('button', { name: '恢复默认', exact: true })).toBeDisabled()
  await done.getByRole('button', { name: '撤销' }).click()
  await expect.poll(() => editorText(page)).toBe(RED)
  await expect(toggle(page)).not.toBeChecked()
  await expect.poll(stored).toBe(RED)
  await expect.poll(storedFlag).toEqual({ enabled: false })

  // 开着时恢复默认：马上拿掉
  await toggle(page).click()
  await expect.poll(() => cssVar(page, '--ss-primary')).toBe('#d6455d')
  await page.getByRole('button', { name: '恢复默认', exact: true }).click()
  await expect(styleTag(page)).toHaveCount(0)
  await expect.poll(stored).toBe('')

  // 超过 200 KB：提示，不用上、不存（存着的还是空的）
  const big = `:root { --ss-primary: #000000 !important; }\n${'/* 很长的注释 */\n'.repeat(11000)}`
  await typeCss(page, big)
  const tooBig = page.getByRole('alert').filter({ hasText: '自定义 CSS 太大了：最多 200 KB' })
  await expect(tooBig).toBeVisible()
  await page.waitForTimeout(600)
  await expect(styleTag(page)).toHaveCount(0)
  expect(stored()).toBe('')
  // 改小了：提示收起、用上、存好
  await typeCss(page, RED)
  await expect(tooBig).toHaveCount(0)
  await expect.poll(() => cssVar(page, '--ss-primary')).toBe('#d6455d')
  await expect.poll(stored).toBe(RED)
})

test('导入 / 导出 .css：系统对话框选的文件读进来马上用上（能撤销）；太大的文件不导入；导出存着的 CSS', async () => {
  const page = await start({ stored: { css: RED, enabled: true } })
  const app = launched!.app
  const file = join(root, 'my-theme.css')
  writeFileSync(file, '﻿:root { --ss-primary: rgb(10, 120, 30) !important; }\n')
  await openTab(page)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (async (...args: unknown[]) => {
      ;(globalThis as unknown as { __cssOpen: unknown }).__cssOpen = args[args.length - 1]
      return { canceled: false, filePaths: [path] }
    }) as typeof dialog.showOpenDialog
  }, file)
  await page.getByRole('button', { name: '导入 .css', exact: true }).click()
  const imported = toast(page, '已导入 my-theme.css')
  await expect(imported).toBeVisible()
  await expect.poll(() => cssVar(page, '--ss-primary')).toBe('rgb(10, 120, 30)')
  // 开头的 BOM 去掉了
  expect(await editorText(page)).toBe(':root { --ss-primary: rgb(10, 120, 30) !important; }\n')
  expect(stored()).toBe(':root { --ss-primary: rgb(10, 120, 30) !important; }\n')
  expect(await app.evaluate(() => (globalThis as unknown as { __cssOpen: unknown }).__cssOpen)).toMatchObject({ properties: ['openFile'], filters: [{ name: 'CSS', extensions: ['css'] }] })
  await imported.getByRole('button', { name: '撤销' }).click()
  await expect.poll(() => cssVar(page, '--ss-primary')).toBe('#d6455d')
  await expect.poll(stored).toBe(RED)

  // 太大的文件：报错，什么都不换
  writeFileSync(file, 'a{}'.repeat(80_000))
  await page.getByRole('button', { name: '导入 .css', exact: true }).click()
  await expect(toast(page, /导入失败.*my-theme\.css 太大了/)).toBeVisible()
  expect(await editorText(page)).toBe(RED)
  expect(stored()).toBe(RED)

  // 取消：什么都不做
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = (async () => ({ canceled: true, filePaths: [] })) as unknown as typeof dialog.showOpenDialog
  })
  await page.getByRole('button', { name: '导入 .css', exact: true }).click()
  await page.waitForTimeout(300)
  expect(await editorText(page)).toBe(RED)

  // 导出：刚打的字先存好再导出
  const out = join(root, 'exported.css')
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      ;(globalThis as unknown as { __cssSave: unknown }).__cssSave = args[args.length - 1]
      return { canceled: false, filePath: path }
    }) as typeof dialog.showSaveDialog
  }, out)
  const latest = RED.replace('#d6455d', '#264653')
  await typeCss(page, latest)
  await page.getByRole('button', { name: '导出 .css', exact: true }).click()
  await expect(toast(page, '自定义 CSS 已导出')).toBeVisible()
  expect(readFileSync(out, 'utf8')).toBe(latest)
  expect(await app.evaluate(() => (globalThis as unknown as { __cssSave: unknown }).__cssSave)).toMatchObject({
    defaultPath: 'SpringSense-theme.css',
    filters: [{ name: 'CSS', extensions: ['css'] }]
  })
})

test('主题变量：列出说明和现在的值，点一下插到编辑器里（不在 { } 里时套上 :root，随深浅变的套上现在的 :root[data-theme]）；搜索只留对上的；减少动态效果时动画都是 0（自己插的时长也是）', async () => {
  const page = await start()
  await openTab(page)
  const radius = variable(page, '--ss-radius-card')
  await expect(radius).toContainText('卡片的圆角')
  await expect(radius).toContainText('12px')
  // 现在的值跟着深浅色、自定义 CSS 变
  await expect(variable(page, '--ss-paper')).toContainText('#F7F5F0')
  await expect(variable(page, '--glass-rail-radius')).toBeVisible()
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(variable(page, '--ss-paper')).toContainText('#1B1A17')
  await settle(page)
  await page.screenshot({ path: test.info().outputPath('custom-css-dark.png') })
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(variable(page, '--ss-paper')).toContainText('#F7F5F0')

  await radius.click()
  await expect.poll(() => editorText(page)).toBe(':root {\n  --ss-radius-card: 12px !important;\n}\n')
  await expect(editor(page)).toBeFocused()
  // 随深浅变的（主色、底色）：不插进 :root 里，在它后面套上现在的 :root[data-theme="light"]；光标停在声明后面，接着点的插在同一块里
  await variable(page, '--ss-primary').click()
  await variable(page, '--ss-paper').click()
  const light = ':root[data-theme="light"] {\n  --ss-primary: #3355C8 !important;\n  --ss-paper: #F7F5F0 !important;\n}\n'
  await expect.poll(() => editorText(page)).toBe(`:root {\n  --ss-radius-card: 12px !important;\n}\n\n${light}`)
  // 换成深色：浅色的值不跟过去（卡片、底色还是深色的）
  await expect.poll(stored).toContain(light)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => cssVar(page, '--ss-paper')).toBe('#1B1A17')
  await page.emulateMedia({ colorScheme: 'light' })
  // 改成别的值后，列表里的「现在的值」跟着变
  await typeCss(page, ':root {\n  --ss-radius-card: 20px !important;\n}\n')
  await expect(radius).toContainText('20px')
  await expect.poll(() => cssVar(page, '--ss-radius-card')).toBe('20px')

  // 搜索：只留对上的（收起的点不到）；什么都没对上时说一声
  const search = page.getByRole('textbox', { name: '搜索主题变量' })
  await search.fill('圆角')
  await expect(radius).toBeVisible()
  await expect(variable(page, '--ss-radius-control')).toBeVisible()
  await expect(variable(page, '--ss-primary')).toBeHidden()
  await expect(page.getByRole('heading', { name: '主色', exact: true })).toBeHidden()
  await settle(page)
  await page.screenshot({ path: test.info().outputPath('custom-css-variables.png') })
  await search.fill('没有这个变量')
  await expect(page.getByText('没有对上的变量')).toBeVisible()
  await search.fill('')
  await expect(variable(page, '--ss-primary')).toBeVisible()
  await expect(page.getByText('没有对上的变量')).toHaveCount(0)

  // 动画用 tokens：平时有时长，减少动态效果时都是 0
  const panel = page.getByRole('heading', { name: '自定义 CSS', level: 3 }).locator('xpath=../..')
  const editorBox = page.locator('[data-enabled]')
  const fold = radius.locator('xpath=../..')
  expect(await panel.evaluate((el) => getComputedStyle(el).animationDuration)).toBe('0.2s')
  expect(await editorBox.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0.2s, 0.15s')
  expect(await fold.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0.2s, 0.2s, 0s')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(() => panel.evaluate((el) => getComputedStyle(el).animationDuration)).toBe('0s')
  expect(await editorBox.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s, 0s')
  expect(await fold.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s, 0s, 0s')
  // 开关关掉：提示马上出现（不过渡）
  await toggle(page).click()
  const note = page.getByText('「启用自定义 CSS」关着：上面的 CSS 没有用到界面上。')
  await expect(note).toBeVisible()
  expect(await note.locator('xpath=ancestor::*[@data-reveal][1]').evaluate((el) => `${getComputedStyle(el).transitionDuration} ${getComputedStyle(el).animationDuration}`)).toBe('0s, 0s 0s')
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  // 点「--ss-motion」插进去的不带 !important：自己改了时长，系统开了减少动态效果时照样是 0
  await toggle(page).click()
  await typeCss(page, '')
  await variable(page, '--ss-motion').click()
  await expect.poll(() => editorText(page)).toBe(':root {\n  --ss-motion: 200ms;\n}\n')
  await typeCss(page, ':root {\n  --ss-motion: 300ms;\n}\n')
  await expect.poll(() => cssVar(page, '--ss-motion')).toBe('300ms')
  expect(await panel.evaluate((el) => getComputedStyle(el).animationDuration)).toBe('0.3s')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(() => cssVar(page, '--ss-motion')).toBe('0ms')
  expect(await panel.evaluate((el) => getComputedStyle(el).animationDuration)).toBe('0s')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect.poll(stored).toContain('300ms')
})

test('用不了的 CSS：存着的文件超过 200 KB 时说明没加载，改了以后原来的改名成 .bak；引用网上的地址的不用也不存', async () => {
  const big = `:root { --ss-primary: #000000 !important; }\n${'/* 很长的注释 */\n'.repeat(11000)}`
  const page = await start({ stored: { css: big, enabled: true } })
  await openTab(page)
  const tooLarge = page.getByRole('alert').filter({ hasText: /custom-theme\.css 有 2\d\d\.\d KB，超过 200 KB，没有加载/ })
  await expect(tooLarge).toBeVisible()
  await expect(styleTag(page)).toHaveCount(0)
  expect(await editorText(page)).toBe('')
  await expect(page.getByRole('button', { name: '恢复默认', exact: true })).toBeEnabled()
  await tooLarge.scrollIntoViewIfNeeded()
  await settle(page)
  await page.screenshot({ path: test.info().outputPath('custom-css-too-large.png') })

  // 网上的地址：说明原因，不用上、不存（大文件也还没动）
  await typeCss(page, 'body { background: url(https://example.com/a.png); }\n')
  const remote = page.getByRole('alert').filter({ hasText: '自定义 CSS 不能引用网上的地址：https://example.com/a.png' })
  await expect(remote).toBeVisible()
  await page.waitForTimeout(600)
  await expect(styleTag(page)).toHaveCount(0)
  expect(stored()).toBe(big)
  await remote.scrollIntoViewIfNeeded()
  await settle(page)
  await page.screenshot({ path: test.info().outputPath('custom-css-remote-url.png') })

  // 改成能用的：用上、存好，原来的大文件改名成 custom-theme.css.bak 留着；提示收起
  await typeCss(page, RED)
  await expect.poll(() => cssVar(page, '--ss-primary')).toBe('#d6455d')
  await expect.poll(stored).toBe(RED)
  expect(readFileSync(join(userData, 'custom-theme.css.bak'), 'utf8')).toBe(big)
  await expect(remote).toHaveCount(0)
  await expect(tooLarge).toHaveCount(0)
})

test('顶栏「?」和使用指南里有自定义 CSS 和按住 ⌥ 的说明', async () => {
  const page = await start()
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '外观壁纸', exact: true }).click()
  await page.getByRole('banner').getByRole('button', { name: '使用帮助', exact: true }).click()
  const pop = page.getByRole('dialog', { name: '使用帮助：外观与壁纸' })
  await expect(pop).toContainText('「自定义 CSS」自己写 CSS 改样子')
  await expect(pop.locator('kbd', { hasText: '⌥' })).toBeVisible()
  await pop.getByRole('button', { name: '打开完整使用指南' }).click()
  await expect(page.locator('#guide-look-css')).toContainText('按住')
})
