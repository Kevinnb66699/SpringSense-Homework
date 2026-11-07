// 菜单栏图标和 Dock 角标（离线）：测试时不建真的图标（并行跑会往菜单栏里塞一堆），状态记在主进程的 globalThis.__ssTray 上。
// 数字 = 24 小时内截止、还没交的（隐藏的、交了的不算，手动添加的作业这一期没完成的算）；菜单列出最近截止的作业，点了打开它；
// 「立即刷新」后在别的电脑上交了的作业不再算；设置里关掉菜单栏图标 / Dock 角标就去掉，再打开就回来；关了窗口图标还在，「打开 SpringSense Homework」新开窗口
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type ElectronApplication } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, nav } from './app'

const ID = 'student__2026-TEST'

interface TrayState {
  tray: boolean
  title: string
  tooltip: string
  badge: string
  /** 菜单项的文字；分隔线是 --- */
  items: string[]
}

/** 现在的菜单栏图标、角标和（现建的）菜单 */
function trayState(app: ElectronApplication): Promise<TrayState | null> {
  return app.evaluate(() => {
    const t = (globalThis as unknown as { __ssTray?: { tray: boolean; title: string; tooltip: string; badge: string; menu(): { label?: string; type?: string }[] } }).__ssTray
    return t ? { tray: t.tray, title: t.title, tooltip: t.tooltip, badge: t.badge, items: t.menu().map((i) => (i.type === 'separator' ? '---' : (i.label ?? ''))) } : null
  })
}

/** 点菜单里第一个以 prefix 开头的项 */
function clickTrayItem(app: ElectronApplication, prefix: string): Promise<void> {
  return app.evaluate((_electron, prefix) => {
    const t = (globalThis as unknown as { __ssTray: { menu(): { label?: string; click?: () => void }[] } }).__ssTray
    const item = t.menu().find((i) => i.label?.startsWith(prefix))
    if (!item?.click) throw new Error(`菜单里没有「${prefix}」`)
    item.click()
  }, prefix)
}

test('菜单栏图标和 Dock 角标：数字、菜单、点了打开作业、立即刷新、设置开关、关了窗口还在', async () => {
  test.skip(process.platform !== 'darwin', '菜单栏图标和 Dock 角标只有 macOS 有')
  const root = makeTempDir('menu-bar-e2e-')
  const userData = join(root, 'userData')
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, {
    'assignment-01/README.md': '# 牛顿定律\n',
    'assignment-02/README.md': '# 参考资料\n',
    'assignment-03/README.md': '# 实验报告\n',
    'assignment-04/README.md': '# 已经交了\n'
  })
  const course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, { 'assignment-04/answer.md': 'done' })
  await git(course.localPath, ['add', '-A'])
  await git(course.localPath, ['commit', '-m', '提交作业四'], { GIT_AUTHOR_NAME: 'Test Student', GIT_AUTHOR_EMAIL: 'student@example.com' })
  await git(course.localPath, ['push', 'origin', 'HEAD:main'])
  const now = Date.now()
  const iso = (ms: number): string => new Date(now + ms).toISOString()
  ctx.config.update((c) => {
    c.overrides = {
      [`${ID}/assignment-01`]: { deadline: iso(90 * 60e3) },
      [`${ID}/assignment-02`]: { deadline: iso(3 * 3600e3), hidden: true },
      [`${ID}/assignment-03`]: { deadline: iso(2 * 86400e3) },
      [`${ID}/assignment-04`]: { deadline: iso(90 * 60e3) }
    }
  })
  // 手动添加的作业：5 小时后截止
  mkdirSync(userData, { recursive: true })
  writeFileSync(
    join(userData, 'manual-assignments.json'),
    JSON.stringify({
      version: 1,
      items: [
        { id: 'm-1', title: '读书笔记', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(5 * 3600e3) }, since: iso(-3600e3), done: {}, createdAt: iso(-3600e3), updatedAt: iso(-3600e3) }
      ]
    })
  )
  // GitHub API 指向一个连不上的本机端口：整个测试不访问网络。打开窗口时不自动刷新：不然「立即刷新」可能赶上还没结束的这次
  // （refreshAll 去重，它在别的电脑交作业之前就获取过了），菜单栏图标自己会扫描本机的仓库
  const { app, page } = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  try {
    // 作业一和手动作业在 24 小时内；隐藏的作业二、交了的作业四不算；作业三两天后截止，只在列表里
    await expect.poll(() => trayState(app).then((s) => s && { tray: s.tray, title: s.title, badge: s.badge })).toEqual({ tray: true, title: '2', badge: '2' })
    const s = (await trayState(app))!
    expect(s.tooltip).toBe('SpringSense Homework：24 小时内有 2 个作业截止')
    expect(s.items).toHaveLength(7)
    expect(s.items[0]).toMatch(/^牛顿定律 · 2026-TEST · 还有 1 小时 \d+ 分钟$/)
    expect(s.items[1]).toMatch(/^读书笔记 · 还有 \d+ 小时( \d+ 分钟)?$/)
    expect(s.items[2]).toMatch(/^实验报告 · 2026-TEST · 还有 (1 天 \d+ 小时|2 天)$/)
    expect(s.items.slice(3)).toEqual(['---', '打开 SpringSense Homework', '立即刷新', '退出'])

    // 点作业 → 打开作业工作区；点手动作业 → 回到作业看板
    await expect(page.getByRole('button', { name: '牛顿定律', exact: true })).toBeVisible()
    await clickTrayItem(app, '牛顿定律')
    await expect(page.getByRole('banner').getByRole('heading', { level: 1, name: '牛顿定律' })).toBeVisible()
    await clickTrayItem(app, '读书笔记')
    await expect(page.getByRole('button', { name: '牛顿定律', exact: true })).toBeVisible()

    // 在别的电脑上交了作业一：「立即刷新」后不再算
    await fixture.remoteStudentCommit({ 'assignment-01/answer.md': '在别的电脑上写的' }, '提交作业一')
    await clickTrayItem(app, '立即刷新')
    await expect.poll(() => trayState(app).then((s) => s && { title: s.title, badge: s.badge, first: s.items[0] })).toEqual({ title: '1', badge: '1', first: expect.stringMatching(/^读书笔记/) })

    // 设置：关掉菜单栏图标（角标还在），再关掉角标；打开后都回来
    await nav(page, '设置').click()
    const section = page.getByRole('region', { name: '截止提醒' })
    const traySwitch = section.getByRole('switch', { name: '菜单栏图标' })
    const badgeSwitch = section.getByRole('switch', { name: 'Dock 角标' })
    await expect(traySwitch).toBeChecked()
    await expect(badgeSwitch).toBeChecked()
    await traySwitch.click()
    await expect(traySwitch).not.toBeChecked()
    await expect.poll(() => trayState(app).then((s) => s && { tray: s.tray, badge: s.badge })).toEqual({ tray: false, badge: '1' })
    await badgeSwitch.click()
    await expect(badgeSwitch).not.toBeChecked()
    await expect.poll(() => trayState(app).then((s) => s && { tray: s.tray, badge: s.badge })).toEqual({ tray: false, badge: '' })
    expect(JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8')).menuBar).toEqual({ tray: false, dockBadge: false })
    await section.scrollIntoViewIfNeeded()
    await page.screenshot({ path: 'test-results/menu-bar-settings.png', animations: 'disabled' })
    // 系统设置了「减少动态效果」时再打开：开关的滑块、背景和点击时的水波纹都直接变（过渡时长为 0）
    await page.emulateMedia({ reducedMotion: 'reduce' })
    try {
      await traySwitch.click()
      await badgeSwitch.click()
      await expect(badgeSwitch).toBeChecked()
      await expect
        .poll(() =>
          badgeSwitch.evaluate((el) => {
            const handle = el.querySelector('.ant-switch-handle')!
            // 水波纹插在开关的最前面，最新的一个在第一个
            const wave = el.firstElementChild?.querySelector('.ant-wave')
            return [el, handle, el.querySelector('.ant-switch-inner')!].map((e) => getComputedStyle(e).transitionDuration).concat(getComputedStyle(handle, '::before').transitionDuration, wave ? getComputedStyle(wave).transitionDuration : 'no wave')
          })
        )
        .toEqual(['0s', '0s', '0s', '0s', '0s'])
    } finally {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    }
    await expect.poll(() => trayState(app).then((s) => s && { tray: s.tray, title: s.title, badge: s.badge })).toEqual({ tray: true, title: '1', badge: '1' })
    expect(JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8')).menuBar).toEqual({ tray: true, dockBadge: true })

    // 关了窗口（macOS 上不退出）：图标还在；「打开 SpringSense Homework」新开一个窗口
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0)
    expect((await trayState(app))!.tray).toBe(true)
    const [win] = await Promise.all([app.waitForEvent('window'), clickTrayItem(app, '打开 SpringSense Homework')])
    await expect(win.getByRole('heading', { level: 3, name: '读书笔记' })).toBeVisible()
  } finally {
    await app.close()
    removeDir(root)
  }
})
