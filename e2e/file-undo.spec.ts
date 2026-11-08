// 文件栏的撤销 / 重做（离线）：焦点在文件栏里时 ⌘Z 撤销、⇧⌘Z 重做移动（含替换）、删除、重命名、新建、从 Finder 拖进来、粘贴，连着按几下做几步；
// 删除不再问，提示「已移到废纸篓 撤销」（和 ⌘Z 是同一份历史），没保存的修改先存好、撤销时一起回来；编辑器里的 ⌘Z 照旧撤销字、不动文件；
// 重新加载页面后照样能撤销；每份作业最多 20 步；系统设置了「减少动态效果」时过渡是 0。
// 「Finder 里的文件」和 file-import.spec.ts 一样用文件选择框拿到再放进拖放 / 粘贴事件。
// 主进程的 shell.trashItem 换成只记下来的（不往真的废纸篓里放东西），放着的都在这次的临时数据目录里，测试完一起删掉
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const A = 'assignment-01'
const root = makeTempDir('file-undo-e2e-')
/** 电脑上（仓库外）要从 Finder 拖进来、拷贝的文件 */
const desk = join(root, 'Desktop')
/** 换掉的 shell.trashItem 把东西挪到这里（不是真的废纸篓） */
const fakeTrash = join(root, 'Trash')
let launched: LaunchedApp
let page: Page
let course: Course

const item = (rel: string): Locator => page.locator(`[role="treeitem"][title="${A}/${rel}"]`)
const tree = (): Locator => page.getByRole('tree', { name: `${A} 的文件` })
/** 显示着的提示（被后来的换掉、正在收起的不算：同样的字的旧提示收起的动画放完之前还看得见） */
const toast = (text: string | RegExp): Locator => page.locator('.ss-toast:not([class*="-leave"] *)').filter({ hasText: text })
const inRepo = (rel: string): string => join(course.localPath, A, rel)
const read = (rel: string): string => readFileSync(inRepo(rel), 'utf8')
const has = (rel: string): boolean => existsSync(inRepo(rel))
const openMenus = (): Locator => page.locator('.ant-dropdown:not(.ant-dropdown-hidden)')
const conflictModal = (): Locator => page.locator('.ant-modal').filter({ hasText: '里已经有' })
const nameModal = (title: string): Locator => page.locator('.ant-modal').filter({ hasText: title })
const tabsAt = (rel: string): Locator => page.locator(`[data-tab-path="${A}/${rel}"]`)
const editor = (rel: string): Locator => page.locator(`[data-pane="${A}/${rel}"]:not([data-fading]) .vditor-ir .vditor-reset`)
const heldSteps = (): string[] => (existsSync(join(launched.userData, 'move-held')) ? readdirSync(join(launched.userData, 'move-held')) : [])
/** 主进程「移到废纸篓」了的（换掉的 shell.trashItem 记下来的） */
const trashed = (): Promise<string[]> => launched.app.evaluate(() => (globalThis as unknown as { __e2eTrashed: string[] }).__e2eTrashed)

const undoKey = (): Promise<void> => page.keyboard.press('Meta+KeyZ')
const redoKey = (): Promise<void> => page.keyboard.press('Meta+Shift+KeyZ')

/** 点文件栏的空白处：焦点到文件栏里（不打开文件） */
async function focusTreeBlank(): Promise<void> {
  const box = (await tree().locator('xpath=..').boundingBox())!
  await page.mouse.click(box.x + 30, box.y + box.height - 16)
}

/** 右键一行，点菜单里的 name */
async function contextMenu(rel: string, name: string | RegExp): Promise<void> {
  await item(rel).click({ button: 'right' })
  await openMenus().getByRole('menuitem', { name }).click()
}

/** 文件是直接写到磁盘上的：刷新文件列表 */
async function refreshTree(): Promise<void> {
  await page.getByRole('button', { name: '刷新文件列表' }).click()
  await expect(toast('文件列表已刷新').last()).toBeVisible()
}

const center = async (l: Locator): Promise<{ x: number; y: number }> => {
  const b = (await l.boundingBox())!
  return { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2 }
}

async function drag(from: Locator, to: Locator): Promise<void> {
  const a = await center(from)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  const b = await center(to)
  await page.mouse.move(b.x, b.y, { steps: 12 })
  await page.mouse.up()
}

/** 页面里准备好一个 DataTransfer（window.__e2eDT）：用文件选择框拿到的本地文件（和拖进来、拷贝的一样带本地路径） */
async function prepareFiles(paths: string[]): Promise<void> {
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.id = 'e2e-files'
    input.style.display = 'none'
    document.body.appendChild(input)
  })
  await page.setInputFiles('#e2e-files', paths)
  await page.evaluate(() => {
    const input = document.getElementById('e2e-files') as HTMLInputElement
    const dt = new DataTransfer()
    for (const f of Array.from(input.files ?? [])) dt.items.add(f)
    input.remove()
    ;(window as unknown as { __e2eDT: DataTransfer }).__e2eDT = dt
  })
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { [`${A}/README.md`]: '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
  course = await cloneFixtureCourse(ctx, fixture)
  // 都是还没提交过的文件：删掉、移走之后原来的位置不留「已删除」的一行
  const local: Record<string, string> = {
    '笔记.md': '# 笔记\n\n第一段\n',
    '答案.md': '# 答案\n',
    'data.csv': 'x,y\n1,2\n',
    'docs/readme.txt': 'docs\n',
    '重名.md': '新的\n',
    'docs/重名.md': '旧的\n'
  }
  for (const [rel, content] of Object.entries(local)) {
    mkdirSync(join(course.localPath, A, rel, '..'), { recursive: true })
    writeFileSync(join(course.localPath, A, rel), content)
  }
  mkdirSync(desk)
  writeFileSync(join(desk, '实验.md'), '# 实验\n')
  writeFileSync(join(desk, '拷贝的.txt'), '拷贝的\n')
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  // 不往真的废纸篓里放：记下来，挪到这次临时文件夹里的「废纸篓」
  mkdirSync(fakeTrash)
  const swapped = await launched.app.evaluate(({ shell }, bin) => {
    const fs = (process as unknown as { mainModule: NodeJS.Module }).mainModule.require('node:fs') as typeof import('node:fs')
    const path = (process as unknown as { mainModule: NodeJS.Module }).mainModule.require('node:path') as typeof import('node:path')
    const g = globalThis as unknown as { __e2eTrashed: string[] }
    g.__e2eTrashed = []
    shell.trashItem = async (p: string) => {
      g.__e2eTrashed.push(p)
      fs.renameSync(p, path.join(bin, `${g.__e2eTrashed.length}-${path.basename(p)}`))
    }
    return shell.trashItem.toString().includes('__e2eTrashed')
  }, fakeTrash)
  expect(swapped).toBe(true)
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await nav(page, '作业看板').click()
  await page.locator('article').filter({ hasText: A }).first().click()
  await expect(item('docs')).toBeVisible()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('删除不再问：提示「已移到废纸篓」，点「撤销」放回来；⌘Z 撤销、⇧⌘Z 重做；几项一起删算一步；删掉的先放着，不直接进废纸篓', async () => {
  await contextMenu('答案.md', '删除（移到废纸篓）')
  await expect(toast('已移到废纸篓')).toBeVisible()
  await expect(page.locator('.ant-modal-confirm')).toHaveCount(0)
  await expect(item('答案.md')).toHaveCount(0)
  expect(has('答案.md')).toBe(false)
  expect(heldSteps()).toHaveLength(1)
  expect(await trashed()).toEqual([])
  await page.screenshot({ path: 'test-results/file-undo-1-deleted.png', animations: 'disabled' })

  // 提示里的「撤销」；「已撤销」是新出来的一条（有出来的动画），不在原来那条上原地换字，原来那条收起
  await toast('已移到废纸篓').evaluate((el) => el.closest('.ant-message-notice')?.setAttribute('data-e2e-old', ''))
  await toast('已移到废纸篓').getByRole('button', { name: '撤销' }).click()
  await expect(toast('已撤销：删除「答案.md」')).toBeVisible()
  expect(await toast('已撤销：删除「答案.md」').evaluate((el) => el.closest('.ant-message-notice')?.hasAttribute('data-e2e-old'))).toBe(false)
  await expect(page.locator('.ant-message-notice[data-e2e-old]')).toHaveCount(0)
  expect(read('答案.md')).toBe('# 答案\n')
  await expect(item('答案.md')).toHaveAttribute('aria-selected', 'true')
  // 焦点回到文件栏里放回来的那一行：接着按 ⇧⌘Z 重做、⌘Z 撤销
  await expect(item('答案.md')).toBeFocused()
  await redoKey()
  await expect(toast('已重做：删除「答案.md」')).toBeVisible()
  expect(has('答案.md')).toBe(false)
  await expect(item('答案.md')).toHaveCount(0)
  // 删掉了焦点所在的那一行：焦点留在文件栏里
  await expect(tree().locator('xpath=..')).toBeFocused()
  await undoKey()
  await expect(toast('已撤销：删除「答案.md」')).toBeVisible()
  expect(read('答案.md')).toBe('# 答案\n')
  expect(heldSteps()).toEqual([])

  // 几项一起删：一步
  await item('答案.md').click()
  await item('data.csv').click({ modifiers: ['Meta'] })
  await contextMenu('data.csv', '删除 2 项（移到废纸篓）')
  await expect(toast('已把 2 项移到废纸篓')).toBeVisible()
  expect(has('答案.md') || has('data.csv')).toBe(false)
  // 右键菜单收起了：焦点留在文件栏里，直接按 ⌘Z
  await undoKey()
  await expect(toast('已撤销：删除 2 项')).toBeVisible()
  expect(read('答案.md')).toBe('# 答案\n')
  expect(read('data.csv')).toBe('x,y\n1,2\n')
  for (const name of ['答案.md', 'data.csv']) await expect(item(name)).toHaveAttribute('aria-selected', 'true')
  expect(await trashed()).toEqual([])
})

test('移动（替换）：⌘Z 两个都回来，⇧⌘Z 再移过去（被替换的又放起来），再 ⌘Z', async () => {
  await drag(item('重名.md'), item('docs'))
  await conflictModal().getByRole('button', { name: '替换' }).click()
  await expect(toast(/^已移到「docs」，替换了 1 项/)).toBeVisible()
  await expect(conflictModal()).toBeHidden()
  expect(read('docs/重名.md')).toBe('新的\n')
  // 重名的弹窗收起了：焦点在移过去的那一行上，直接 ⌘Z
  await expect(item('docs/重名.md')).toBeFocused()
  await undoKey()
  await expect(toast('已撤销：移动「重名.md」')).toBeVisible()
  expect(read('重名.md')).toBe('新的\n')
  expect(read('docs/重名.md')).toBe('旧的\n')
  await redoKey()
  await expect(toast('已重做：移动「重名.md」')).toBeVisible()
  expect(read('docs/重名.md')).toBe('新的\n')
  expect(has('重名.md')).toBe(false)
  expect(heldSteps()).toHaveLength(1)
  await undoKey()
  await expect(toast('已撤销：移动「重名.md」')).toBeVisible()
  expect(read('重名.md')).toBe('新的\n')
  expect(read('docs/重名.md')).toBe('旧的\n')
  expect(heldSteps()).toEqual([])
})

test('重命名、新建：⌘Z / ⇧⌘Z；撤销新建时写进去的内容一起放起来，重做时回来', async () => {
  await contextMenu('笔记.md', '重命名')
  await nameModal('重命名').getByRole('textbox').fill('我的笔记.md')
  await nameModal('重命名').getByRole('button', { name: '确定' }).click()
  // 弹窗关了：焦点在改了名的那一行上，直接 ⌘Z
  await expect(item('我的笔记.md')).toBeFocused()
  await undoKey()
  await expect(toast('已撤销：重命名「笔记.md」')).toBeVisible()
  expect(read('笔记.md')).toBe('# 笔记\n\n第一段\n')
  await expect(item('我的笔记.md')).toHaveCount(0)
  await redoKey()
  await expect(toast('已重做：重命名「笔记.md」')).toBeVisible()
  expect(has('笔记.md')).toBe(false)
  await undoKey()
  await expect(toast('已撤销：重命名「笔记.md」')).toBeVisible()
  expect(has('笔记.md')).toBe(true)

  // 新建：打开着、写了内容存好了
  await page.getByRole('button', { name: '新建文件', exact: true }).click()
  await nameModal('新建文件').getByRole('textbox').fill('新建的.md')
  await nameModal('新建文件').getByRole('button', { name: '确定' }).click()
  await expect(page.getByRole('tab', { name: '新建的.md' })).toHaveAttribute('aria-selected', 'true')
  await editor('新建的.md').click()
  await page.keyboard.type('新写的内容')
  await page.keyboard.press('Meta+KeyS')
  await expect.poll(() => read('新建的.md')).toContain('新写的内容')
  await item('新建的.md').focus()
  await undoKey()
  await expect(toast('已撤销：新建「新建的.md」')).toBeVisible()
  expect(has('新建的.md')).toBe(false)
  await expect(tabsAt('新建的.md')).toHaveCount(0)
  await redoKey()
  await expect(toast('已重做：新建「新建的.md」')).toBeVisible()
  expect(read('新建的.md')).toContain('新写的内容')
  await expect(item('新建的.md')).toHaveAttribute('aria-selected', 'true')

  // 工具条「新建文件夹」：弹窗关了焦点在新建的那一行上，直接 ⌘Z
  await item('新建的.md').click()
  await page.getByRole('button', { name: '新建文件夹', exact: true }).click()
  await nameModal('新建文件夹').getByRole('textbox').fill('空的')
  await nameModal('新建文件夹').getByRole('button', { name: '确定' }).click()
  await expect(item('空的')).toBeFocused()
  await undoKey()
  await expect(toast('已撤销：新建「空的」')).toBeVisible()
  expect(has('空的')).toBe(false)
  // 点了（选中）的文件夹被 ⌘Z 拿走了：之后的新建不再建在它里面（不会又把它建出来）
  await page.getByRole('button', { name: '新建文件夹', exact: true }).click()
  await nameModal('新建文件夹').getByRole('textbox').fill('幽灵')
  await nameModal('新建文件夹').getByRole('button', { name: '确定' }).click()
  await item('幽灵').click()
  await undoKey()
  await expect(toast('已撤销：新建「幽灵」')).toBeVisible()
  await expect(item('幽灵')).toHaveCount(0)
  await page.getByRole('button', { name: '新建文件', exact: true }).click()
  await expect(nameModal('新建文件').locator('.ant-typography')).toHaveText(`位置：${A}/`)
  await nameModal('新建文件').getByRole('button', { name: '取消' }).click()
  await expect(nameModal('新建文件')).toHaveCount(0)
  expect(has('幽灵')).toBe(false)
})

test('从 Finder 拖进来、粘贴：⌘Z 拿走、⇧⌘Z 放回来', async () => {
  await prepareFiles([join(desk, '实验.md')])
  // 在文件栏里点过空白处（上一个测试最后关了弹窗，焦点不在文件栏里）
  await focusTreeBlank()
  await item('docs').evaluate((el) => {
    const dt = (window as unknown as { __e2eDT: DataTransfer }).__e2eDT
    for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
  })
  await expect(toast(`已复制「实验.md」到 ${A}/docs/`)).toBeVisible()
  expect(read('docs/实验.md')).toBe('# 实验\n')
  // 复制进来（打开了它的标签）之后焦点还在文件栏里：直接 ⌘Z
  await undoKey()
  await expect(toast('已撤销：复制「实验.md」')).toBeVisible()
  expect(has('docs/实验.md')).toBe(false)
  await expect(tabsAt('docs/实验.md')).toHaveCount(0)
  await redoKey()
  await expect(toast('已重做：复制「实验.md」')).toBeVisible()
  expect(read('docs/实验.md')).toBe('# 实验\n')
  // 原来的文件还在
  expect(readFileSync(join(desk, '实验.md'), 'utf8')).toBe('# 实验\n')

  // 在文件栏的空白处粘贴拷贝的文件（复制到作业文件夹）
  await prepareFiles([join(desk, '拷贝的.txt')])
  await focusTreeBlank()
  await page.evaluate(() => {
    const dt = (window as unknown as { __e2eDT: DataTransfer }).__e2eDT
    ;(document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
  })
  // 马上按 ⌘Z（可能还在复制）：等复制好了，撤销的是它（不是前面那一步）
  await undoKey()
  await expect(toast('已撤销：复制「拷贝的.txt」')).toBeVisible()
  expect(has('拷贝的.txt')).toBe(false)
  await redoKey()
  await expect(toast('已重做：复制「拷贝的.txt」')).toBeVisible()
  expect(read('拷贝的.txt')).toBe('拷贝的\n')
})

test('连着按几下 ⌘Z 撤销几步，⇧⌘Z 一样', async () => {
  writeFileSync(inRepo('a.md'), 'a\n')
  writeFileSync(inRepo('b.md'), 'b\n')
  writeFileSync(inRepo('c.md'), 'c\n')
  await refreshTree()
  await drag(item('a.md'), item('docs'))
  await expect(toast('已移到「docs」')).toBeVisible()
  await contextMenu('b.md', '重命名')
  await nameModal('重命名').getByRole('textbox').fill('b2.md')
  await nameModal('重命名').getByRole('button', { name: '确定' }).click()
  await expect(item('b2.md')).toBeVisible()
  await contextMenu('c.md', '删除（移到废纸篓）')
  await expect(toast('已移到废纸篓')).toBeVisible()
  // 一下子按三下（不等）
  await focusTreeBlank()
  await undoKey()
  await undoKey()
  await undoKey()
  await expect(toast('已撤销：移动「a.md」')).toBeVisible()
  expect([read('a.md'), read('b.md'), read('c.md')]).toEqual(['a\n', 'b\n', 'c\n'])
  expect(has('docs/a.md') || has('b2.md')).toBe(false)
  await focusTreeBlank()
  await redoKey()
  await redoKey()
  await redoKey()
  await expect(toast('已重做：删除「c.md」')).toBeVisible()
  expect([read('docs/a.md'), read('b2.md'), has('c.md')]).toEqual(['a\n', 'b\n', false])
  await undoKey()
  await expect(toast('已撤销：删除「c.md」')).toBeVisible()
  expect(read('c.md')).toBe('c\n')
  // 按住 ⌘Z 不放（自动重复的按键）：只撤销一步，松开之后不再接着撤销
  await page.keyboard.down('Meta')
  for (let i = 0; i < 4; i++) await page.keyboard.down('KeyZ')
  await page.keyboard.up('KeyZ')
  await page.keyboard.up('Meta')
  await expect(toast('已撤销：重命名「b.md」')).toBeVisible()
  await redoKey()
  await expect(toast('已重做：重命名「b.md」')).toBeVisible()
  expect([read('docs/a.md'), read('b2.md')]).toEqual(['a\n', 'b\n'])
})

test('编辑器里的 ⌘Z / ⇧⌘Z 照旧撤销、重做字，不动文件；回到文件栏里才撤销文件栏的操作', async () => {
  writeFileSync(inRepo('留着.md'), '留着\n')
  await refreshTree()
  await contextMenu('留着.md', '删除（移到废纸篓）')
  await expect(toast('已移到废纸篓')).toBeVisible()
  await item('笔记.md').click()
  // Vditor 打开后、每次改动后都要停顿 800ms 才记一步撤销
  await page.waitForTimeout(1000)
  const p = editor('笔记.md').locator('p').filter({ hasText: '第一段' })
  await editor('笔记.md').getByText('第一段', { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('加的字')
  await expect(p).toContainText('加的字')
  await page.waitForTimeout(1000)
  await undoKey()
  await expect(p).not.toContainText('加的字')
  await redoKey()
  await expect(p).toContainText('加的字')
  await undoKey()
  await expect(p).not.toContainText('加的字')
  // 文件栏的历史没动：删掉的还删着，没有「已撤销」的提示
  expect(has('留着.md')).toBe(false)
  await expect(toast(/^已(撤销|重做)：/)).toHaveCount(0)
  // 存一下（后面要重新加载页面，不留没保存的修改）
  await page.keyboard.press('Meta+KeyS')
  await expect(tabsAt('笔记.md').getByRole('img', { name: '未保存' })).toHaveCount(0)
  await item('笔记.md').focus()
  await undoKey()
  await expect(toast('已撤销：删除「留着.md」')).toBeVisible()
  expect(read('留着.md')).toBe('留着\n')
})

test('删掉打开着、没保存的文件：修改先存好，撤销时连同修改一起回来（不再打开标签）', async () => {
  writeFileSync(inRepo('改了没存.md'), '# 改了没存\n\n原来的\n')
  await refreshTree()
  await item('改了没存.md').click()
  await editor('改了没存.md').getByText('原来的', { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('，新加的')
  await expect(tabsAt('改了没存.md').getByRole('img', { name: '未保存' })).toBeVisible()
  // 马上删（编辑器还没报告刚打的字）
  await contextMenu('改了没存.md', '删除（移到废纸篓）')
  await expect(toast('已移到废纸篓')).toBeVisible()
  await expect(tabsAt('改了没存.md')).toHaveCount(0)
  expect(has('改了没存.md')).toBe(false)
  await undoKey()
  await expect(toast('已撤销：删除「改了没存.md」')).toBeVisible()
  expect(read('改了没存.md')).toContain('原来的，新加的')
  await expect(tabsAt('改了没存.md')).toHaveCount(0)
})

test('重新加载页面后，焦点在文件栏里照样能 ⌘Z / ⇧⌘Z（历史在主进程里）；窗口收到的按键（不经过 Playwright）也一样', async () => {
  writeFileSync(inRepo('重载.md'), '重载\n')
  await refreshTree()
  await contextMenu('重载.md', '删除（移到废纸篓）')
  await expect(toast('已移到废纸篓')).toBeVisible()
  await page.reload()
  await expect(item('docs')).toBeVisible()
  await expect(toast('已移到废纸篓')).toHaveCount(0)
  await focusTreeBlank()
  await undoKey()
  await expect(toast('已撤销：删除「重载.md」')).toBeVisible()
  expect(read('重载.md')).toBe('重载\n')
  // 主进程往窗口里送的按键（和键盘按下去一样先给页面）：⇧⌘Z 重做
  await launched.app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Z', modifiers: ['meta', 'shift'] })
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Z', modifiers: ['meta', 'shift'] })
  })
  await expect(toast('已重做：删除「重载.md」')).toBeVisible()
  expect(has('重载.md')).toBe(false)
  await undoKey()
  await expect(toast('已撤销：删除「重载.md」')).toBeVisible()
  expect(read('重载.md')).toBe('重载\n')
})

test('每份作业最多记 20 步：删了 21 个，⌘Z 只能撤销后 20 个，最早那个放着的移到废纸篓', async () => {
  for (let i = 0; i <= 20; i++) writeFileSync(inRepo(`f${String(i).padStart(2, '0')}.txt`), `${i}\n`)
  await refreshTree()
  // 前面撤销掉、又有了新的操作不能再重做的新建已经移到废纸篓了：只看这之后的
  const before = (await trashed()).length
  for (let i = 0; i <= 20; i++) {
    const name = `f${String(i).padStart(2, '0')}.txt`
    await contextMenu(name, '删除（移到废纸篓）')
    await expect(item(name)).toHaveCount(0)
  }
  await expect.poll(async () => (await trashed()).length).toBe(before + 1)
  expect((await trashed())[before]).toMatch(/move-held\/[0-9a-f-]+\/0\/f00\.txt$/)
  expect(readFileSync(join(fakeTrash, `${before + 1}-f00.txt`), 'utf8')).toBe('0\n')
  expect(heldSteps()).toHaveLength(20)
  await focusTreeBlank()
  for (let i = 20; i >= 1; i--) {
    const name = `f${String(i).padStart(2, '0')}.txt`
    await undoKey()
    await expect(toast(`已撤销：删除「${name}」`)).toBeVisible()
    expect(read(name)).toBe(`${i}\n`)
  }
  await undoKey()
  await expect(toast('没有可以撤销的文件操作')).toBeVisible()
  expect(has('f00.txt')).toBe(false)
  expect(heldSteps()).toEqual([])
})

test('动画：系统设置了「减少动态效果」时删除的淡出、放回来的淡入都是 0', async () => {
  writeFileSync(inRepo('动画.md'), '动画\n')
  await refreshTree()
  const wrap = (): Locator => item('动画.md').locator('xpath=..')
  await expect(wrap()).not.toHaveCSS('transition-duration', '0s')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await expect(wrap()).toHaveCSS('transition-duration', '0s')
    await contextMenu('动画.md', '删除（移到废纸篓）')
    await expect(item('动画.md')).toHaveCount(0)
    await undoKey()
    await expect(toast('已撤销：删除「动画.md」')).toBeVisible()
    await expect(item('动画.md')).toBeVisible()
    expect(await wrap().evaluate((el) => getComputedStyle(el).animationName)).toBe('none')
    await expect(wrap()).toHaveCSS('opacity', '1')
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})

test('有焦点的那一行被拿走、焦点掉到页面上时，⌘Z / ⇧⌘Z 照样算文件栏的（快速连按不丢）；点过文件栏外面就不算', async () => {
  await page.getByRole('button', { name: '新建文件', exact: true }).click()
  await nameModal('新建文件').getByRole('textbox').fill('焦点.md')
  await nameModal('新建文件').getByRole('button', { name: '确定' }).click()
  await expect(item('焦点.md')).toHaveCount(1)
  // 焦点在文件栏的一行上，然后掉到 <body> 上（像那一行被拿走了一样）
  await item('焦点.md').focus()
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
  await undoKey()
  await expect(toast('已撤销：新建「焦点.md」')).toBeVisible()
  expect(has('焦点.md')).toBe(false)

  // 在文件栏外面点过一下（编辑区上方的顶栏），焦点再掉到 <body> 上：⇧⌘Z 不算文件栏的，什么都不做
  await focusTreeBlank()
  await page.getByRole('banner').evaluate((el) => el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await redoKey()
  await page.waitForTimeout(800)
  expect(has('焦点.md')).toBe(false)
  await expect(toast('已重做：新建「焦点.md」')).toHaveCount(0)
})
