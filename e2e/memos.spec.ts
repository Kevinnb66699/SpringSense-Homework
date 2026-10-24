import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { checkReminders, clickNotification, launchApp, nav, notifications } from './app'

const ID = 'student__2026-TEST'
// GitHub API 指向一个连不上的本机端口：整个测试不访问网络
const env = { SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' }

const pad = (n: number): string => String(n).padStart(2, '0')
const today = (d = new Date()): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
/** 现在这一分钟（本机时间，提醒时间选择框的写法）：已经过了几秒，保存后马上提醒 */
function thisMinute(): string {
  const d = new Date()
  return `${today(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const memoCard = (page: Page, title: string): ReturnType<Page['locator']> => page.getByRole('article', { name: title, exact: true })

test('备忘录：新建、编辑、提醒（到点发通知、点通知定位到它、重启不重复）、标记完成、删除', async () => {
  const root = makeTempDir('memos-e2e-')
  const userData = join(root, 'userData')
  const { app, page } = await launchApp({ userData, env })
  let id = ''
  try {
    await nav(page, '备忘录').click()
    await expect(page.getByRole('banner').getByRole('heading', { name: '备忘录' })).toBeVisible()
    await expect(page.getByText('还没有备忘')).toBeVisible()

    // 新建：内容保留换行
    await page.getByRole('button', { name: '新建备忘' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('新建备忘', { exact: true })).toBeVisible()
    await dialog.getByLabel('标题', { exact: true }).fill('问助教实验数据')
    await dialog.getByLabel('内容', { exact: true }).fill('第 3 题的数据\n周五之前')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByText('已新建备忘')).toBeVisible()
    await expect(dialog).toHaveCount(0)
    let card = memoCard(page, '问助教实验数据')
    await expect(card).toBeVisible()
    expect(await card.locator('p').innerText()).toBe('第 3 题的数据\n周五之前')
    await expect(page.getByText('1 条备忘')).toBeVisible()

    // 编辑：改标题，设提醒时间（这一分钟，已经过了 → 保存后马上提醒）
    await card.getByRole('button', { name: '编辑' }).click()
    await expect(dialog.getByText('编辑备忘', { exact: true })).toBeVisible()
    await expect(dialog.getByLabel('内容', { exact: true })).toHaveValue('第 3 题的数据\n周五之前')
    await dialog.getByLabel('标题', { exact: true }).fill('问助教要实验数据')
    const picker = dialog.getByPlaceholder('提醒时间（可以不设）')
    await picker.click()
    await picker.fill(thisMinute())
    await picker.press('Enter')
    await expect(dialog.getByText('这个时间已经过了，保存后马上提醒。')).toBeVisible()
    await page.screenshot({ path: 'test-results/memo-edit.png', animations: 'disabled' })
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByText('备忘已保存')).toBeVisible()
    card = memoCard(page, '问助教要实验数据')

    await checkReminders(app)
    await expect.poll(() => notifications(app).then((n) => n.length)).toBe(1)
    const [note] = await notifications(app)
    expect(note.title).toBe('备忘提醒：问助教要实验数据')
    expect(note.body).toBe('第 3 题的数据\n周五之前')
    expect(note.open).toBeNull()
    expect(note.openMemo).toBeTruthy()
    id = note.openMemo!
    await expect(card.getByText(/已提醒$/)).toBeVisible()
    await checkReminders(app)
    expect(await notifications(app)).toHaveLength(1)

    // 在别的页面点通知：打开备忘录，定位到这条
    await nav(page, '设置').click()
    await expect(card).toHaveCount(0)
    await clickNotification(app, 0)
    await expect(page.getByRole('banner').getByRole('heading', { name: '备忘录' })).toBeVisible()
    await expect(card).toHaveAttribute('data-highlighted', 'true')
    await expect(card).toHaveAttribute('id', `memo-${id}`)
    await page.screenshot({ path: 'test-results/memo-page.png', animations: 'disabled' })

    // 存在 memos.json，不进 config.json
    const file = JSON.parse(readFileSync(join(userData, 'memos.json'), 'utf8'))
    expect(file).toMatchObject({ version: 1, items: [{ id, title: '问助教要实验数据', content: '第 3 题的数据\n周五之前', done: false }] })
    expect(file.items[0].remindedFor).toBe(file.items[0].remindAt)
    expect(readFileSync(join(userData, 'config.json'), 'utf8')).not.toContain('问助教')
  } finally {
    await app.close()
  }

  // 重启：不重复提醒，备忘还在
  const again = await launchApp({ userData, env })
  try {
    const p = again.page
    await checkReminders(again.app)
    expect(await notifications(again.app)).toEqual([])
    await nav(p, '备忘录').click()
    const card = memoCard(p, '问助教要实验数据')
    await expect(card.getByText(/已提醒$/)).toBeVisible()

    // 标记完成：收进「已完成」（默认收起），点开能看到、能取消完成
    await card.getByRole('button', { name: '标记完成' }).click()
    await expect(p.getByText('已标记完成')).toBeVisible()
    await expect(p.getByText('都完成了，没有要做的事。')).toBeVisible()
    await expect(card).toHaveCount(0)
    const doneToggle = p.getByRole('button', { name: '已完成（1）' })
    await expect(doneToggle).toHaveAttribute('aria-expanded', 'false')
    await doneToggle.click()
    await expect(card).toBeVisible()

    // 已完成的改到一个过了的时间：不说「保存后马上提醒」，到点也不发；取消完成后照实说当时没有提醒
    await card.getByRole('button', { name: '编辑' }).click()
    const dialog = p.getByRole('dialog')
    const picker = dialog.getByPlaceholder('提醒时间（可以不设）')
    await picker.click()
    await picker.fill(`${today()} 00:00`)
    await picker.press('Enter')
    await expect(dialog.getByText(/已完成的不提醒/)).toBeVisible()
    await expect(dialog.getByText('这个时间已经过了，保存后马上提醒。')).toHaveCount(0)
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(p.getByText('备忘已保存')).toBeVisible()
    await expect(card.getByText(/00:00 · 已完成，不提醒$/)).toBeVisible()
    await checkReminders(again.app)
    await expect.poll(() => JSON.parse(readFileSync(join(userData, 'memos.json'), 'utf8')).items[0].remindSkipped).toBe(true)
    expect(await notifications(again.app)).toEqual([])

    await card.getByRole('button', { name: '取消完成' }).click()
    await expect(p.getByText('已取消完成')).toBeVisible()
    await expect(card.getByRole('button', { name: '标记完成' })).toBeVisible()
    await expect(doneToggle).toHaveCount(0)
    await expect(card.getByText(/00:00 已过（当时已完成，没有提醒）$/)).toBeVisible()
    await checkReminders(again.app)
    expect(await notifications(again.app)).toEqual([])

    // 删除：先确认，取消就不删
    await card.getByRole('button', { name: '删除' }).click()
    const confirm = p.getByRole('dialog').filter({ hasText: '删除这条备忘？' })
    await expect(confirm).toBeVisible()
    await expect(confirm.getByText('删除后不能恢复。')).toBeVisible()
    await confirm.getByRole('button', { name: '取消' }).click()
    await expect(confirm).toHaveCount(0)
    await expect(card).toBeVisible()
    await card.getByRole('button', { name: '删除' }).click()
    await confirm.getByRole('button', { name: '删除', exact: true }).click()
    await expect(p.getByText('已删除备忘')).toBeVisible()
    await expect(p.getByText('还没有备忘')).toBeVisible()
    expect(JSON.parse(readFileSync(join(userData, 'memos.json'), 'utf8')).items).toEqual([])
  } finally {
    await again.app.close()
    removeDir(root)
  }
})

test('旧版本的作业备忘搬进备忘录，「打开作业」能打开；看板卡片和作业工作区不再有备忘', async () => {
  const root = makeTempDir('memos-migrate-e2e-')
  const userData = join(root, 'userData')
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 牛顿定律\n\n完成课本第 3 章习题。\n' })
  await cloneFixtureCourse(ctx, fixture)
  // 0.2.5 写的作业备忘
  ctx.config.update((c) => {
    c.memos = { [`${ID}/assignment-01`]: '第 3 题还没做完\n周五前问助教' }
  })

  const { app, page } = await launchApp({ userData, env })
  try {
    // 看板卡片上没有备忘，「…」菜单里也没有写备忘
    const dashCard = page.locator('article', { hasText: '牛顿定律' })
    await expect(dashCard).toBeVisible()
    await expect(dashCard.getByText(/第 3 题还没做完/)).toHaveCount(0)
    await dashCard.getByRole('button', { name: '更多操作' }).click()
    await expect(page.getByRole('menuitem', { name: '修改截止时间' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: /备忘/ })).toHaveCount(0)
    await page.keyboard.press('Escape')

    // 备忘录里有搬过来的那条
    await nav(page, '备忘录').click()
    const card = memoCard(page, '牛顿定律（2026-TEST）')
    await expect(card).toBeVisible()
    expect(await card.locator('p').innerText()).toBe('第 3 题还没做完\n周五前问助教')
    await expect(page.getByText('1 条备忘')).toBeVisible()
    await page.screenshot({ path: 'test-results/memo-migrated.png', animations: 'disabled' })

    // 打开作业：工作区顶栏里没有备忘按钮
    await card.getByRole('button', { name: '打开作业' }).click()
    const header = page.getByRole('banner')
    await expect(header.getByRole('heading', { level: 1, name: '牛顿定律' })).toBeVisible()
    await expect(header.getByRole('button', { name: '在 Finder 中打开' })).toBeVisible()
    await expect(header.getByRole('button', { name: /备忘/ })).toHaveCount(0)

    // config.memos 原样留着（热更新退回 0.2.5 时它还读），记下了搬过哪些
    const config = JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8'))
    expect(config.memos).toEqual({ [`${ID}/assignment-01`]: '第 3 题还没做完\n周五前问助教' })
    const file = JSON.parse(readFileSync(join(userData, 'memos.json'), 'utf8'))
    expect(file.migrated).toEqual([`${ID}/assignment-01`])
    expect(file.items).toMatchObject([{ title: '牛顿定律（2026-TEST）', assignmentKey: `${ID}/assignment-01` }])
  } finally {
    await app.close()
  }

  // 重启：不再搬一遍
  const again = await launchApp({ userData, env })
  try {
    await nav(again.page, '备忘录').click()
    await expect(memoCard(again.page, '牛顿定律（2026-TEST）')).toHaveCount(1)
    await expect(again.page.getByText('1 条备忘')).toBeVisible()
    expect(JSON.parse(readFileSync(join(userData, 'memos.json'), 'utf8')).items).toHaveLength(1)
  } finally {
    await again.app.close()
    removeDir(root)
  }
})
