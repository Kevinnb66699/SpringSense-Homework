// 「笔记」页（离线，不需要课程和 GitHub）：新建笔记、停笔后自动保存、文件夹 / 拖动 / 撤销、粘贴图片、左右分栏、离开再回来、
// 换一个文件夹（原来的笔记留在原来的文件夹里）、文件夹不见了、收起文件栏的动画和「减少动态效果」。
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { launchApp, nav, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const root = mkdtempSync(join(tmpdir(), 'ssh-notes-'))
const userData = join(root, 'userData')
const notesDir = join(userData, 'notes')
const vault = join(root, '我的笔记')
let launched: LaunchedApp
let page: Page

const row = (name: string): Locator => page.getByRole('treeitem', { name, exact: true })
const tab = (name: string): Locator => page.getByRole('tab', { name, exact: true })
const toast = (text: string | RegExp): Locator => page.locator('.ss-toast').filter({ hasText: text })
const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const status = (): Locator => page.getByRole('region', { name: '编辑区' })
const menuItem = (name: string): Locator => page.locator('.ant-dropdown:not(.ant-dropdown-hidden)').getByRole('menuitem', { name, exact: true })
const read = (dir: string, rel: string): string => readFileSync(join(dir, rel), 'utf8')

async function start(): Promise<void> {
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
}

/** 名字的弹窗里填好、确定 */
async function name(text: string): Promise<void> {
  await page.getByRole('dialog').getByRole('textbox').fill(text)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

/** 在编辑器最后接着打字 */
async function typeAtEnd(text: string): Promise<void> {
  await editor().click()
  await page.keyboard.press('Meta+ArrowDown')
  await page.keyboard.type(text)
}

/** 主进程的「选择文件夹」窗口直接选 path */
async function pickNext(path: string): Promise<void> {
  await launched.app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog
  }, path)
}

async function drag(from: Locator, to: Locator): Promise<void> {
  const at = async (l: Locator): Promise<{ x: number; y: number }> => {
    const b = (await l.boundingBox())!
    return { x: b.x + Math.min(b.width / 2, 60), y: b.y + b.height / 2 }
  }
  const a = await at(from)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  const b = await at(to)
  await page.mouse.move(b.x, b.y, { steps: 12 })
  await page.mouse.up()
}

test.beforeAll(start)
test.afterAll(async () => {
  await launched?.app.close()
})

test('第一次打开：说明存在哪，还没有建文件夹；新建笔记自动加 .md，停笔后自动保存', async () => {
  await nav(page, '笔记').click()
  await expect(page.getByRole('banner').getByRole('heading', { name: '笔记', exact: true })).toBeVisible()
  await expect(page.getByText('写第一篇笔记')).toBeVisible()
  await expect(page.getByText('不会上传')).toBeVisible()
  await expect(page.getByText('还没有笔记')).toBeVisible()
  await page.screenshot({ path: 'test-results/notes-empty.png' })
  expect(existsSync(notesDir)).toBe(false)

  await page.getByRole('region', { name: '编辑区' }).getByRole('button', { name: '新建笔记' }).click()
  await expect(page.getByRole('dialog')).toContainText('位置：notes/')
  await name('线性代数')
  await expect(tab('线性代数.md')).toHaveAttribute('aria-selected', 'true')
  await expect(row('线性代数.md')).toBeVisible()
  expect(read(notesDir, '线性代数.md')).toBe('')

  await typeAtEnd('特征值和特征向量')
  await expect(status()).toContainText('未保存，停下来会自动保存')
  await expect.poll(() => read(notesDir, '线性代数.md').trim()).toBe('特征值和特征向量')
  await expect(status()).toContainText('已保存')
  // 自动保存不重建编辑器：光标还在，接着打
  await page.keyboard.type('，接着写')
  await expect.poll(() => read(notesDir, '线性代数.md').trim()).toBe('特征值和特征向量，接着写')
  // 没有作业的那些：右键没有「查看版本历史」「添加到 .gitignore」，右边没有提交面板
  await row('线性代数.md').click({ button: 'right' })
  await expect(menuItem('重命名')).toBeVisible()
  await expect(menuItem('查看版本历史')).toHaveCount(0)
  await expect(menuItem('添加到 .gitignore')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-panel="side"]')).toHaveCount(0)
})

test('文件夹：新建、拖进去、⌘Z 撤销；打完字马上改名、关闭标签，内容都不丢', async () => {
  await page.getByRole('button', { name: '新建文件夹' }).click()
  await name('数学')
  await expect(row('数学')).toBeVisible()
  await drag(row('线性代数.md'), row('数学'))
  await expect(toast('已移到「数学」')).toBeVisible()
  await expect.poll(() => existsSync(join(notesDir, '数学', '线性代数.md'))).toBe(true)
  await expect(tab('线性代数.md')).toHaveAttribute('title', '数学/线性代数.md')
  await row('线性代数.md').focus()
  await page.keyboard.press('Meta+z')
  await expect(toast(/已撤销：移动/)).toBeVisible()
  await expect.poll(() => existsSync(join(notesDir, '线性代数.md'))).toBe(true)

  // 自动保存还没到时就改名：存到新的名字
  await typeAtEnd('。改名之前打的')
  await row('线性代数.md').click({ button: 'right' })
  await menuItem('重命名').click()
  await name('线代')
  await expect(tab('线代.md')).toBeVisible()
  await expect.poll(() => read(notesDir, '线代.md')).toContain('改名之前打的')
  expect(existsSync(join(notesDir, '线性代数.md'))).toBe(false)

  // 刚打完字就关闭标签：不问，先存好
  await typeAtEnd('。关闭之前打的')
  await page.getByRole('button', { name: '关闭 线代.md' }).click()
  await expect(tab('线代.md')).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(read(notesDir, '线代.md')).toContain('关闭之前打的')
  await expect(page.getByText('从左边选一篇笔记，或者新建一篇')).toBeVisible()
})

test('粘贴图片存到 assets/，在笔记里看得到；README 不是只读预览；离开再回来标签还在', async () => {
  await page.getByRole('button', { name: '新建笔记' }).first().click()
  await name('README')
  await expect(editor()).toBeVisible()
  await editor().click()
  await page.evaluate(() => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
    const dt = new DataTransfer()
    dt.items.add(new File([png], 'shot.png', { type: 'image/png' }))
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await expect.poll(() => read(notesDir, 'README.md')).toMatch(/!\[[^\]]*\]\(assets\/[^)]+\.png\)/)
  expect(readdirSync(join(notesDir, 'assets'))).toHaveLength(1)
  await expect(row('assets')).toBeVisible()
  await expect.poll(() => editor().locator('img').first().evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1)

  // 刚打完字就离开：回来时标签、内容都在
  await typeAtEnd('离开之前打的')
  await nav(page, '备忘录').click()
  await nav(page, '笔记').click()
  await expect(tab('README.md')).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toContainText('离开之前打的')
  expect(read(notesDir, 'README.md')).toContain('离开之前打的')
})

test('左右分栏；收起、展开文件栏有动画，减少动态效果时没有；宽度和收起状态重启后还在', async () => {
  await row('线代.md').click()
  await row('线代.md').click({ button: 'right' })
  await menuItem('在右边打开').click()
  await expect(page.getByRole('tablist', { name: '右边打开的文件' }).getByRole('tab')).toHaveText(['线代.md'])
  await page.screenshot({ path: 'test-results/notes-split.png' })

  const files = page.locator('[data-panel="files"]')
  await page.getByRole('button', { name: '收起文件栏' }).click()
  expect(await files.evaluate((el) => getComputedStyle(el).transitionDuration)).not.toMatch(/^0s(, 0s)*$/)
  await expect(page.getByRole('button', { name: '展开文件栏' })).toBeFocused()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await page.getByRole('button', { name: '展开文件栏' }).click()
    expect(await files.evaluate((el) => getComputedStyle(el).transitionDuration)).toMatch(/^0s(, 0s)*$/)
    await expect(row('线代.md')).toBeVisible()
    // 没有打开的笔记时中间的说明：淡入也是 0
    for (const n of ['线代.md', 'README.md']) await page.getByRole('button', { name: `关闭 ${n}` }).click()
    const empty = page.locator('[class*="_empty_"]').filter({ hasText: '从左边选一篇笔记' })
    await expect(empty).toBeVisible()
    expect(await empty.evaluate((el) => parseFloat(getComputedStyle(el).animationDuration))).toBe(0)
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  await page.getByRole('button', { name: '收起文件栏' }).click()
  await launched.app.close()
  await start()
  await nav(page, '笔记').click()
  await expect(page.getByRole('button', { name: '展开文件栏' })).toBeVisible()
  await page.getByRole('button', { name: '展开文件栏' }).click()
  await expect(row('线代.md')).toBeVisible()
})

test('换一个文件夹：没存完的先存到原来的文件夹；新的文件夹里已有的笔记直接能用，隐藏的不显示；可以用回默认的', async () => {
  mkdirSync(join(vault, '物理'), { recursive: true })
  mkdirSync(join(vault, '.obsidian'))
  writeFileSync(join(vault, '灵感.md'), '# 灵感\n')
  writeFileSync(join(vault, '物理', '力学.md'), '牛顿\n')
  await row('线代.md').click()
  await typeAtEnd('。换文件夹之前打的')
  await pickNext(vault)
  await page.getByRole('button', { name: '笔记文件夹' }).click()
  await expect(menuItem('用回默认的文件夹')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/notes-folder-menu.png' })
  await menuItem('换一个文件夹…').click()
  await expect(toast('笔记文件夹换成了「我的笔记」，原来的笔记还在「notes」里')).toBeVisible()
  await expect(row('灵感.md')).toBeVisible()
  await expect(row('物理')).toBeVisible()
  await expect(row('.obsidian')).toHaveCount(0)
  await expect(page.getByRole('tab')).toHaveCount(0)
  expect(read(notesDir, '线代.md')).toContain('换文件夹之前打的')
  expect(readdirSync(vault).sort()).toEqual(['.obsidian', '灵感.md', '物理'].sort())
  await row('灵感.md').click()
  await expect(editor()).toContainText('灵感')

  // 换成不能用的（应用自己的数据文件夹）：说原因，还是原来的
  await pickNext(userData)
  await page.getByRole('button', { name: '笔记文件夹' }).click()
  await menuItem('换一个文件夹…').click()
  await expect(toast('没能换笔记文件夹')).toBeVisible()
  await expect(row('灵感.md')).toBeVisible()
})

test('在别处改过的不盖掉：那一份另存在旁边；用着的时候文件夹不见了，标签和没存的字都留着，放回来接着存', async () => {
  // 窗口一直在前面（没有重新读），这时在别的程序、别的电脑上改了
  writeFileSync(join(vault, '灵感.md'), '# 灵感\n\n手机上加的\n')
  await typeAtEnd('电脑上加的')
  await expect(toast('「灵感.md」在别处改过，那一份另存成了「灵感（别处改的）.md」')).toBeVisible()
  await expect(row('灵感（别处改的）.md')).toBeVisible()
  expect(read(vault, '灵感（别处改的）.md')).toContain('手机上加的')
  expect(read(vault, '灵感.md')).toContain('电脑上加的')

  renameSync(vault, `${vault}-moved`)
  await typeAtEnd('，文件夹不见了时打的')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByText('找不到笔记文件夹', { exact: true })).toBeVisible()
  await page.waitForTimeout(400)
  await page.screenshot({ path: 'test-results/notes-gone.png' })
  await page.getByRole('button', { name: '再找一次' }).click()
  await expect(toast('还是找不到这个文件夹')).toBeVisible()
  renameSync(`${vault}-moved`, vault)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    const over = page.locator('[class*="_over_"]')
    expect(await over.evaluate((el) => [getComputedStyle(el).transitionDuration, getComputedStyle(el).animationDuration].map(parseFloat))).toEqual([0, 0])
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  await page.getByRole('button', { name: '再找一次' }).click()
  await expect(page.getByText('找不到笔记文件夹', { exact: true })).toHaveCount(0)
  await expect(tab('灵感.md')).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => read(vault, '灵感.md')).toContain('文件夹不见了时打的')
})

test('文件夹不见了时离开页面：没存上的字留着，放回来再打开接着存；换文件夹时选了不保存就不再报错', async () => {
  await typeAtEnd('，拔掉之前')
  await expect.poll(() => read(vault, '灵感.md')).toContain('拔掉之前')
  renameSync(vault, `${vault}-moved`)
  await typeAtEnd('，拔掉以后打的')
  await expect(page.getByText('找不到笔记文件夹', { exact: true })).toBeVisible()
  await nav(page, '备忘录').click()
  await expect(toast('「灵感.md」还没存上，先留着')).toBeVisible()
  renameSync(`${vault}-moved`, vault)
  await nav(page, '笔记').click()
  await expect(tab('灵感.md')).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toContainText('拔掉以后打的')
  await expect.poll(() => read(vault, '灵感.md')).toContain('拔掉以后打的')

  renameSync(vault, `${vault}-moved`)
  await typeAtEnd('，不要了的')
  await expect(page.getByText('找不到笔记文件夹', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '用回默认的文件夹' }).click()
  await page.getByRole('button', { name: '不保存，直接换' }).click()
  await expect(toast('笔记文件夹换成了')).toBeVisible()
  await expect(row('线代.md')).toBeVisible()
  await page.waitForTimeout(500)
  // 不要了的不再去存（会报「笔记文件夹已经换了，请重新打开…」）
  await expect(toast('请重新打开')).toHaveCount(0)
  renameSync(`${vault}-moved`, vault)
  expect(read(vault, '灵感.md')).not.toContain('不要了的')
  await pickNext(vault)
  await page.getByRole('button', { name: '笔记文件夹' }).click()
  await menuItem('换一个文件夹…').click()
  await expect(row('灵感.md')).toBeVisible()
})

test('文件夹不见了：说清楚，不另建一个空的；放回来再找一次就好；用回默认的，原来的笔记都在', async () => {
  await nav(page, '备忘录').click()
  renameSync(vault, `${vault}-moved`)
  await nav(page, '笔记').click()
  // 上一个测试的「保存失败：找不到笔记文件夹…」提示可能还在
  await expect(page.getByText('找不到笔记文件夹', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'test-results/notes-missing.png' })
  expect(existsSync(vault)).toBe(false)
  renameSync(`${vault}-moved`, vault)
  await page.getByRole('button', { name: '再找一次' }).click()
  await expect(row('灵感.md')).toBeVisible()
  await page.getByRole('button', { name: '笔记文件夹' }).click()
  await menuItem('用回默认的文件夹').click()
  await expect(row('线代.md')).toBeVisible()
  await expect(row('灵感.md')).toHaveCount(0)
})
