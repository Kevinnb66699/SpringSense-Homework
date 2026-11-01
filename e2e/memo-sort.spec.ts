// 第一次打勾时问「完成的备忘要自动排到最下面吗？」：没选就关了下次再问；「不排序」照原来（留在原处，离开页面后收进「已完成」）；
// 「自动排序」打了勾的马上滑到最下面（新建那一行下面，最近完成的在前），光标跟着它；选过就不再问，备忘录顶上的开关可以改；重启后还记得。离线
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { makeTempDir, removeDir } from '../tests/helpers/fixtures'
import { launchApp, nav } from './app'

const env = { SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9', SPRINGSENSE_NO_AUTO_REFRESH: '1' }
const SHOTS = process.env.MEMO_SHOTS_DIR
const TITLE = '完成的备忘要自动排到最下面吗？'

const memoRow = (page: Page, title: string): Locator => page.getByRole('listitem', { name: title, exact: true })
const check = (page: Page, title: string): Locator => memoRow(page, title).getByRole('checkbox', { name: '完成' })
const listTitles = (page: Page, name: '备忘' | '已完成的备忘'): Promise<(string | null)[]> =>
  page
    .getByRole('list', { name, exact: true })
    .getByRole('listitem')
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
const askDialog = (page: Page): Locator => page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: TITLE }) })
const memoFile = (userData: string): { items: { title: string; done: boolean }[] } => JSON.parse(readFileSync(join(userData, 'memos.json'), 'utf8'))
const doneOf = (userData: string, title: string): boolean | undefined => memoFile(userData).items.find((m) => m.title === title)?.done
/** config.json（还没写过时是空的） */
const config = (userData: string): Record<string, unknown> =>
  existsSync(join(userData, 'config.json')) ? JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8')) : {}
const sortSwitch = (page: Page): Locator => page.getByRole('switch', { name: '完成的自动排到最下面' })

async function addMemos(page: Page, titles: string[]): Promise<void> {
  const newLine = page.getByRole('textbox', { name: '新建备忘' })
  for (const t of titles) {
    await newLine.fill(t)
    await newLine.press('Enter')
    await expect(memoRow(page, t)).toBeVisible()
  }
}

interface Motion {
  moving: number
  duration: number
  /** 新建那一行也跟着滑（不是一下子跳过去） */
  newLine: number
  /** 滑着的这一行：铺上了底色（不透明）、盖在别的行上面 */
  lifted: { moving: string | undefined; opaque: boolean; zIndex: string } | null
}

/** 点勾（和鼠标点一样，焦点先到勾上），React 处理完这一下（微任务）马上看这一行有没有在动（不受机器忙不忙影响） */
function clickAndCheckMotion(page: Page, title: string): Promise<Motion> {
  return page.evaluate(async (title) => {
    const row = () => document.querySelector<HTMLElement>(`[role="listitem"][aria-label="${title}"]`)!
    const box = row().querySelector<HTMLButtonElement>('[role="checkbox"]')!
    box.focus()
    box.click()
    for (let i = 0; i < 5; i++) await Promise.resolve()
    const anims = row().getAnimations()
    const css = getComputedStyle(row())
    return {
      moving: anims.length,
      duration: anims.length ? Number(anims[0].effect?.getTiming().duration) : 0,
      newLine: document.querySelector('[data-motion-key="new"]')!.getAnimations().length,
      lifted: anims.length ? { moving: row().dataset.moving, opaque: css.backgroundColor !== 'rgba(0, 0, 0, 0)', zIndex: css.zIndex } : null
    }
  }, title)
}

test('第一次打勾问一次：没选就关了下次再问；「不排序」照原来；顶上的开关改成自动排序后，打了勾的马上滑到最下面；重启后还记得', async () => {
  const root = makeTempDir('memo-sort-e2e-')
  const userData = join(root, 'userData')
  const { app, page } = await launchApp({ userData, env })
  try {
    await nav(page, '备忘录').click()
    await addMemos(page, ['问助教', '交物理作业', '买草稿纸'])
    await expect(sortSwitch(page)).toHaveAttribute('aria-checked', 'false')

    // 第一次打勾：问；这一下照不排序（留在原处）。光标在「自动排序」上（不在 × 上）
    await check(page, '交物理作业').click()
    await expect(askDialog(page)).toBeVisible()
    await expect(askDialog(page).getByRole('button', { name: '自动排序' })).toBeFocused()
    await expect(check(page, '交物理作业')).toHaveAttribute('aria-checked', 'true')
    await expect.poll(() => doneOf(userData, '交物理作业')).toBe(true)
    expect(await listTitles(page, '备忘')).toEqual(['问助教', '交物理作业', '买草稿纸'])
    await page.waitForTimeout(400)
    await page.screenshot({ path: 'test-results/memo-sort-ask.png' })
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'memo-sort-dialog-light.png') })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(300)
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'memo-sort-dialog-dark.png') })
    await page.emulateMedia({ colorScheme: 'light' })

    // 没选就关了（Esc）：照不排序，什么都没记；光标回到它的勾上
    await page.keyboard.press('Escape')
    await expect(askDialog(page)).toHaveCount(0)
    await expect(check(page, '交物理作业')).toBeFocused()
    expect(config(userData)).not.toHaveProperty('memoAutoSort')
    expect(await listTitles(page, '备忘')).toEqual(['问助教', '交物理作业', '买草稿纸'])
    // 取消勾不问；再打勾再问，这次选「不排序」
    await check(page, '交物理作业').click()
    await expect.poll(() => doneOf(userData, '交物理作业')).toBe(false)
    await expect(askDialog(page)).toHaveCount(0)
    await check(page, '交物理作业').click()
    await expect(askDialog(page)).toBeVisible()
    await askDialog(page).getByRole('button', { name: '不排序' }).click()
    await expect(askDialog(page)).toHaveCount(0)
    await expect.poll(() => config(userData).memoAutoSort).toBe(false)
    await expect(check(page, '交物理作业')).toBeFocused()
    await expect(sortSwitch(page)).toHaveAttribute('aria-checked', 'false')
    // 选过了：不再问；勾了的留在原处
    await check(page, '买草稿纸').click()
    await expect.poll(() => doneOf(userData, '买草稿纸')).toBe(true)
    await expect(askDialog(page)).toHaveCount(0)
    expect(await listTitles(page, '备忘')).toEqual(['问助教', '交物理作业', '买草稿纸'])
    // 离开页面再回来：收进「已完成」（收起着）
    await nav(page, '设置').click()
    await nav(page, '备忘录').click()
    await expect.poll(() => listTitles(page, '备忘')).toEqual(['问助教'])
    await expect(page.getByRole('button', { name: '已完成（2）' })).toHaveAttribute('aria-expanded', 'false')

    // 顶上的开关改成自动排序：已完成的都在最下面（新建那一行下面），看得到，没有「已完成（2）」
    await sortSwitch(page).click()
    await expect(sortSwitch(page)).toHaveAttribute('aria-checked', 'true')
    await expect.poll(() => config(userData).memoAutoSort).toBe(true)
    await expect(page.getByRole('button', { name: /^已完成（/ })).toHaveCount(0)
    await expect.poll(() => listTitles(page, '已完成的备忘')).toEqual(['买草稿纸', '交物理作业'])
    expect(await listTitles(page, '备忘')).toEqual(['问助教'])
    // 新建那一行在没完成的下面、已完成的上面
    const newLineBox = (await page.getByRole('textbox', { name: '新建备忘' }).boundingBox())!
    expect((await memoRow(page, '问助教').boundingBox())!.y).toBeLessThan(newLineBox.y)
    expect((await memoRow(page, '买草稿纸').boundingBox())!.y).toBeGreaterThan(newLineBox.y)

    // 打勾：马上滑到最下面那一组的最前面（最近完成的在前），用的是 --ss-motion 的时长，新建那一行跟着滑；
    // 滑着的这一行铺上底色、盖在别的行上面（字和勾不和别的行叠在一起），滑完去掉；光标跟着它
    await addMemos(page, ['周五前问老师'])
    const motion = await clickAndCheckMotion(page, '问助教')
    expect(motion).toEqual({ moving: 1, duration: 200, newLine: 1, lifted: { moving: 'top', opaque: true, zIndex: '1' } })
    await expect(memoRow(page, '问助教')).not.toHaveAttribute('data-moving')
    await expect(page.locator('[data-moving]')).toHaveCount(0)
    await expect.poll(() => listTitles(page, '已完成的备忘')).toEqual(['问助教', '买草稿纸', '交物理作业'])
    expect(await listTitles(page, '备忘')).toEqual(['周五前问老师'])
    await expect(check(page, '问助教')).toBeFocused()
    await expect.poll(() => doneOf(userData, '问助教')).toBe(true)
    await expect(askDialog(page)).toHaveCount(0)
    // 取消勾：回到没完成的里面（按新建的先后）
    await check(page, '交物理作业').click()
    await expect.poll(() => listTitles(page, '备忘')).toEqual(['交物理作业', '周五前问老师'])
    await expect(check(page, '交物理作业')).toBeFocused()
    await page.mouse.move(0, 0)
    await page.waitForTimeout(300)
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'memo-sort-auto.png') })

    // 系统设置了「减少动态效果」：直接到位，不动
    await page.emulateMedia({ reducedMotion: 'reduce' })
    expect(await clickAndCheckMotion(page, '周五前问老师')).toEqual({ moving: 0, duration: 0, newLine: 0, lifted: null })
    await expect.poll(() => listTitles(page, '已完成的备忘')).toEqual(['周五前问老师', '问助教', '买草稿纸'])
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  } finally {
    await app.close()
  }

  // 重启：还是自动排序，打勾不问
  const again = await launchApp({ userData, env })
  try {
    const p = again.page
    await nav(p, '备忘录').click()
    await expect(sortSwitch(p)).toHaveAttribute('aria-checked', 'true')
    await expect.poll(() => listTitles(p, '已完成的备忘')).toEqual(['周五前问老师', '问助教', '买草稿纸'])
    await check(p, '交物理作业').click()
    await expect.poll(() => listTitles(p, '已完成的备忘')).toEqual(['交物理作业', '周五前问老师', '问助教', '买草稿纸'])
    await expect(askDialog(p)).toHaveCount(0)
    // 关掉开关：这次勾掉的回原处，以前完成的收进「已完成」
    await sortSwitch(p).click()
    await expect.poll(() => config(userData).memoAutoSort).toBe(false)
    await expect.poll(() => listTitles(p, '备忘')).toEqual(['交物理作业'])
    await expect(p.getByRole('button', { name: '已完成（3）' })).toBeVisible()
  } finally {
    await again.app.close()
    removeDir(root)
  }
})

test('第一次打勾选「自动排序」：这一条马上挪到最下面，光标在它的勾上；之后不再问', async () => {
  const root = makeTempDir('memo-sort-auto-e2e-')
  const userData = join(root, 'userData')
  const { app, page } = await launchApp({ userData, env })
  try {
    await nav(page, '备忘录').click()
    await addMemos(page, ['第一条', '第二条', '第三条'])
    // 用键盘：空格打勾，弹窗里光标在「自动排序」上，回车选它
    await check(page, '第一条').press('Space')
    await expect(askDialog(page)).toBeVisible()
    expect(await listTitles(page, '备忘')).toEqual(['第一条', '第二条', '第三条'])
    await expect(askDialog(page).getByRole('button', { name: '自动排序' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(() => listTitles(page, '备忘')).toEqual(['第二条', '第三条'])
    expect(await listTitles(page, '已完成的备忘')).toEqual(['第一条'])
    await expect(askDialog(page)).toHaveCount(0)
    await expect(check(page, '第一条')).toBeFocused()
    await expect.poll(() => config(userData).memoAutoSort).toBe(true)
    await expect(sortSwitch(page)).toHaveAttribute('aria-checked', 'true')
    // 键盘：新建那一行往下是已完成的
    await page.getByRole('textbox', { name: '新建备忘' }).click()
    await page.keyboard.press('ArrowDown')
    await expect(memoRow(page, '第一条').getByRole('textbox', { name: '标题' })).toBeFocused()

    await check(page, '第三条').click()
    await expect.poll(() => listTitles(page, '已完成的备忘')).toEqual(['第三条', '第一条'])
    await expect(askDialog(page)).toHaveCount(0)
    await expect.poll(() => memoFile(userData).items.filter((m) => m.done).map((m) => m.title).sort()).toEqual(['第一条', '第三条'])
  } finally {
    await app.close()
    removeDir(root)
  }
})

test('长的列表里自动排序：用键盘打勾，挪到下面去的那一行滚动到看得见（光标在它的勾上）；鼠标点的不滚动', async () => {
  const root = makeTempDir('memo-sort-long-e2e-')
  const userData = join(root, 'userData')
  mkdirSync(userData, { recursive: true })
  const at = (i: number): string => new Date(Date.UTC(2026, 9, 1, 8, i)).toISOString()
  const items = Array.from({ length: 30 }, (_, i) => {
    const t = `备忘 ${String(i + 1).padStart(2, '0')}`
    return { id: `m${i + 1}`, title: t, content: '', done: false, createdAt: at(i), updatedAt: at(i), remindAt: null }
  })
  writeFileSync(join(userData, 'memos.json'), JSON.stringify({ version: 1, items, migrated: [] }))
  const { app, page } = await launchApp({ userData, env })
  try {
    await nav(page, '备忘录').click()
    await expect(memoRow(page, '备忘 30')).toBeVisible()
    await sortSwitch(page).click()
    await expect.poll(() => config(userData).memoAutoSort).toBe(true)
    const top = async (): Promise<number> => (await sortSwitch(page).boundingBox())!.y
    /** 这一行滑完了（滑着的时候看到的还是原来的位置） */
    const settled = (title: string): Promise<void> => expect.poll(() => memoRow(page, title).evaluate((el) => el.getAnimations().length)).toBe(0)

    // 鼠标点：挪到最下面（看不到了），页面不滚动
    const before = await top()
    await check(page, '备忘 01').click()
    await expect.poll(() => listTitles(page, '已完成的备忘')).toEqual(['备忘 01'])
    await expect(check(page, '备忘 01')).toBeFocused()
    await settled('备忘 01')
    await page.waitForTimeout(100)
    expect(await top()).toBe(before)
    await expect(check(page, '备忘 01')).not.toBeInViewport()

    // 键盘：从标题 Shift+Tab 到勾上，空格打勾：挪下去以后滚动过去，看得到光标
    await memoRow(page, '备忘 02').getByRole('textbox', { name: '标题' }).click()
    await page.keyboard.press('Shift+Tab')
    await expect(check(page, '备忘 02')).toBeFocused()
    await page.keyboard.press('Space')
    await expect.poll(() => listTitles(page, '已完成的备忘')).toEqual(['备忘 02', '备忘 01'])
    await expect(check(page, '备忘 02')).toBeFocused()
    await settled('备忘 02')
    await expect(check(page, '备忘 02')).toBeInViewport()
    await expect(sortSwitch(page)).not.toBeInViewport()
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'memo-sort-long-keyboard.png') })
  } finally {
    await app.close()
    removeDir(root)
  }
})
