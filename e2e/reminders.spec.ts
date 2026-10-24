import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { checkReminders, clickNotification, launchApp, nav, notifications } from './app'

const ID = 'student__2026-TEST'

test('截止提醒（启动时补发、点通知打开作业、重启不重复）', async () => {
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
    expect(note.openMemo).toBeNull()
    await checkReminders(app)
    expect(await notifications(app)).toHaveLength(1)

    // 点通知 → 打开作业工作区
    await expect(page.getByRole('button', { name: '牛顿定律', exact: true })).toBeVisible()
    await clickNotification(app, 0)
    // 工作区顶栏里的作业标题（README 预览里也有一个同名的标题）
    const header = page.getByRole('banner')
    await expect(header.getByRole('heading', { level: 1, name: '牛顿定律' })).toBeVisible()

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
    expect(file.overrides[`${ID}/assignment-01`]).toEqual({ deadline: soon })
    expect(file.remindersSent).toEqual({ [`${ID}/assignment-01`]: { deadline: soon, leads: [1440, 120] } })
  } finally {
    await app.close()
  }

  // 重启：提醒不重复
  const again = await launchApp({ userData, env })
  try {
    await expect(again.page.getByRole('button', { name: '牛顿定律', exact: true })).toBeVisible()
    await checkReminders(again.app)
    expect(await notifications(again.app)).toEqual([])
  } finally {
    await again.app.close()
    removeDir(root)
  }
})
