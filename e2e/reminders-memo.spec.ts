import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { checkReminders, clickNotification, launchApp, nav, notifications } from './app'

const ID = 'student__2026-TEST'

test('截止提醒（启动时补发、点通知打开作业、重启不重复）+ 作业备忘', async () => {
  const root = makeTempDir('reminders-e2e-')
  const userData = join(root, 'userData')
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, {
    'assignment-01/README.md': '# 牛顿定律\n\n完成课本第 3 章习题。\n',
    'assignment-02/README.md': '# 参考资料\n',
    'assignment-03/README.md': '# 已经交了\n',
    'assignment-04/README.md': '# 还早着呢\n\n截止时间：2099 年 1 月 1 日 21:00\n'
  })
  const course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, { 'assignment-03/answer.md': 'done' })
  await git(course.localPath, ['add', '-A'])
  await git(course.localPath, ['commit', '-m', '提交作业三'], { GIT_AUTHOR_NAME: 'Test Student', GIT_AUTHOR_EMAIL: 'student@example.com' })
  await git(course.localPath, ['push', 'origin', 'HEAD:main'])
  // 一个半小时后截止：提前 1 天、提前 2 小时的提醒时间都已经过了（应用当时没开着）→ 启动后补一条
  const soon = new Date(Date.now() + 90 * 60e3).toISOString()
  ctx.config.update((c) => {
    c.overrides = {
      [`${ID}/assignment-01`]: { deadline: soon },
      [`${ID}/assignment-02`]: { deadline: soon, hidden: true },
      [`${ID}/assignment-03`]: { deadline: soon }
    }
  })
  // GitHub API 指向一个连不上的本机端口：整个测试不访问网络
  const env = { SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' }

  const { app, page } = await launchApp({ userData, env })
  try {
    // 启动时的刷新结束后检查：只提醒没提交、没隐藏的作业一
    await expect.poll(() => notifications(app).then((n) => n.length)).toBe(1)
    const [note] = await notifications(app)
    expect(note.title).toMatch(/^还有 1 小时 \d+ 分钟截止：牛顿定律$/)
    expect(note.body).toContain('2026-TEST · 还没提交')
    expect(note.open).toEqual({ courseId: ID, dir: 'assignment-01' })
    await checkReminders(app)
    expect(await notifications(app)).toHaveLength(1)

    // 点通知 → 打开作业工作区
    await expect(page.getByRole('button', { name: '牛顿定律', exact: true })).toBeVisible()
    await clickNotification(app, 0)
    // 工作区顶栏里的作业标题（README 预览里也有一个同名的标题）
    const header = page.getByRole('banner')
    await expect(header.getByRole('heading', { level: 1, name: '牛顿定律' })).toBeVisible()

    // 在工作区写备忘
    await page.getByRole('button', { name: '写备忘', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('写备忘', { exact: true })).toBeVisible()
    await dialog.getByLabel('备忘', { exact: true }).fill('第 3 题还没做完\n周五前问助教')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByText('备忘已保存')).toBeVisible()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^备忘：第 3 题还没做完/ })).toBeVisible()
    await page.screenshot({ path: 'test-results/memo-workspace.png', animations: 'disabled' })
    // 窗口最窄时备忘按钮只剩图标，不挤掉标题和提交状态
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 680))
    await expect(header.getByRole('heading', { level: 1, name: '牛顿定律' })).toBeVisible()
    await expect(header.getByText('未开始', { exact: true })).toBeVisible()
    await page.screenshot({ path: 'test-results/memo-workspace-narrow.png', animations: 'disabled' })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820))

    // 看板卡片上显示备忘，点一下改
    await nav(page, '作业看板').click()
    const card = page.locator('article', { hasText: '牛顿定律' })
    const memoOnCard = card.getByRole('button', { name: /^备忘：第 3 题还没做完/ })
    await expect(memoOnCard).toBeVisible()
    await page.screenshot({ path: 'test-results/memo-dashboard.png', animations: 'disabled' })
    await memoOnCard.click()
    await expect(dialog.getByText('编辑备忘', { exact: true })).toBeVisible()
    await expect(dialog.getByLabel('备忘', { exact: true })).toHaveValue('第 3 题还没做完\n周五前问助教')
    await dialog.getByLabel('备忘', { exact: true }).fill('第 3 题做完了，还差附图')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(card.getByRole('button', { name: '备忘：第 3 题做完了，还差附图（点击编辑）' })).toBeVisible()
    // 「…」菜单里也能改
    await card.getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('menuitem', { name: '编辑备忘' }).click()
    await expect(dialog.getByText('编辑备忘', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await expect(dialog).toHaveCount(0)

    // 设置：改提前量、发测试提醒
    await nav(page, '设置').click()
    const section = page.getByRole('region', { name: '截止提醒' })
    await expect(section.getByRole('switch', { name: '截止提醒' })).toBeChecked()
    await expect(section.getByRole('checkbox', { name: '提前 1 天' })).toBeChecked()
    const twoHours = section.getByRole('checkbox', { name: '提前 2 小时' })
    await expect(twoHours).toBeChecked()
    await twoHours.uncheck()
    await expect(twoHours).not.toBeChecked()
    await section.getByRole('button', { name: '发送测试提醒' }).click()
    await expect(section.getByText(/已发出一条测试提醒/)).toBeVisible()
    await expect.poll(() => notifications(app).then((n) => n.map((x) => x.title))).toEqual([note.title, '截止提醒测试'])
    await section.scrollIntoViewIfNeeded()
    await page.screenshot({ path: 'test-results/reminder-settings.png', animations: 'disabled' })

    const file = JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8'))
    expect(file.reminders).toEqual({ enabled: true, leadMinutes: [1440] })
    expect(file.memos).toEqual({ [`${ID}/assignment-01`]: '第 3 题做完了，还差附图' })
    expect(file.overrides[`${ID}/assignment-01`]).toEqual({ deadline: soon })
    expect(file.remindersSent).toEqual({ [`${ID}/assignment-01`]: { deadline: soon, leads: [1440, 120] } })
  } finally {
    await app.close()
  }

  // 重启：提醒不重复，备忘还在
  const again = await launchApp({ userData, env })
  try {
    await expect(again.page.locator('article', { hasText: '牛顿定律' }).getByRole('button', { name: /^备忘：第 3 题做完了/ })).toBeVisible()
    await checkReminders(again.app)
    expect(await notifications(again.app)).toEqual([])
  } finally {
    await again.app.close()
    removeDir(root)
  }
})
