// 课程的默认截止时间（#48）：在「课程管理 → 编辑」里设、在「修改截止时间」里顺便设；README 里没写的卡片显示「课程默认」，
// README 里写了的不变，手动设置的优先，「这个作业没有截止时间」只让这一个不按默认；电脑在洛杉矶时写北京时间；减少动态效果时过渡是 0。
// 也查：超出 1–60 天说「填 1 到 60 天」（不悄悄改）、课程库链接空着时不能设、清掉选的时间后「按这个规则…」那句收起、展开收起的行不在有 gap 的一列里。截图都在 test-results/course-default-*.png
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { ruleDeadline } from '../src/shared/courseDeadline'
import { WEEKDAY_NAMES } from '../src/shared/manualAssignments'
import type { CourseDeadlineRule } from '../src/shared/types'
import { defaultAppearance, type WallpaperState } from '../src/shared/wallpaper'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, type TestContext } from '../tests/helpers/fixtures'
import { launchApp, nav } from './app'

const ID = 'student__2026-TEST'
const BJ = 8 * 3600e3

/** 北京时间 daysAgo 天前那天的 hh:mm（带 +08:00 的 ISO） */
function beijingDaysAgo(daysAgo: number, hhmm: string): string {
  const w = new Date(Date.now() + BJ)
  const [h, mi] = hhmm.split(':').map(Number)
  const t = Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate() - daysAgo, h, mi) - BJ
  return new Date(t + BJ).toISOString().replace(/\.\d{3}Z$/, '+08:00')
}
/** 带 +08:00 的 ISO → 卡片上的「11月18日 周三 08:20」（应用在北京时间里跑；年份不同时前面有年份，只比后面这段） */
function cardDate(iso: string): RegExp {
  const w = new Date(Date.parse(iso) + BJ)
  return new RegExp(`${w.getUTCMonth() + 1}月${w.getUTCDate()}日 ${WEEKDAY_NAMES[w.getUTCDay()]} ${iso.slice(11, 16)} 截止`)
}
/** 带 +08:00 的 ISO → 日期选择器里的「2026-11-18 08:20」（北京时间） */
const pickerText = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)}`

/** 课程库：01 的 README 写了截止时间；02 的 README 没写（9 月 20 日发布）；04 没有 README（两天前 13:34）；03 的 README 没写（昨天 10:00，最新） */
async function setup(prefix: string): Promise<{ root: string; ctx: TestContext; pub3: string; pub4: string }> {
  const root = makeTempDir(prefix)
  const ctx = testContext(root)
  const fx = await createCourseFixture(root, {
    'README.md': '# 2026-TEST\n',
    'assignment-01/README.md': '# 写了截止时间\n\n截止时间：2099 年 1 月 1 日 21:00\n',
    'assignment-02/README.md': '# 以前的作业\n\n做第 3 章习题\n'
  })
  const pub4 = beijingDaysAgo(2, '13:34')
  const pub3 = beijingDaysAgo(1, '10:00')
  await fx.teacherCommit({ 'assignment-04/task.py': 'print(1)\n' }, 'Publish 04', pub4)
  await fx.teacherCommit({ 'assignment-03/README.md': '# 新作业\n\n读第 4 章\n' }, 'Publish 03', pub3)
  const course = await cloneFixtureCourse(ctx, fx, ID)
  await git(course.localPath, ['fetch', 'upstream'])
  // 编辑课程的弹窗只认 GitHub 的链接（本地的裸仓库路径会说「无法识别」、不能保存）：配置里写成 GitHub 的，仓库里的 upstream 远端还是本地的
  ctx.config.update((c) => {
    c.courses = c.courses.map((x) => (x.id === ID ? { ...x, upstreamUrl: 'https://github.com/teacher/2026-TEST.git' } : x))
  })
  return { root, ctx, pub3, pub4 }
}

const card = (page: Page, dir: string): Locator => page.locator('article').filter({ hasText: dir })
const toast = (page: Page, text: string | RegExp): Locator => page.locator('.ant-message-notice').filter({ hasText: text })
const durations = (l: Locator): Promise<string> => l.evaluate((el) => getComputedStyle(el).transitionDuration)

/** 浅色、深色各截一张（深色截完换回浅色） */
async function shots(page: Page, name: string, target?: Locator): Promise<void> {
  const take = (path: string): Promise<Buffer> => (target ? target.screenshot({ path }) : page.screenshot({ path }))
  await page.waitForTimeout(300)
  await take(`test-results/course-default-${name}-light.png`)
  await page.emulateMedia({ colorScheme: 'dark' })
  try {
    await page.waitForTimeout(300)
    await take(`test-results/course-default-${name}-dark.png`)
  } finally {
    await page.emulateMedia({ colorScheme: 'light' })
  }
}

async function openDeadlineModal(page: Page, dir: string): Promise<Locator> {
  await card(page, dir).getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '修改截止时间' }).click()
  const dialog = page.getByRole('dialog', { name: '修改截止时间' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function fillPicker(picker: Locator, text: string): Promise<void> {
  await picker.click()
  await picker.fill(text)
  await picker.press('Enter')
}

async function openEditCourse(page: Page): Promise<Locator> {
  await nav(page, '课程管理').click()
  await page.getByRole('button', { name: /编辑/ }).first().click()
  const dialog = page.getByRole('dialog', { name: /编辑课程/ })
  await expect(dialog).toBeVisible()
  return dialog
}

test('设默认截止时间：「修改截止时间」里顺便设、「课程管理 → 编辑」里改；README 里写了的不变，手动的优先，「没有截止时间」只让这一个不按默认', async () => {
  const { root, ctx, pub3, pub4 } = await setup('course-default-')
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', TZ: 'Asia/Shanghai' } })
  try {
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(card(page, 'assignment-02').getByText('未注明截止时间')).toBeVisible()
    await expect(card(page, 'assignment-01').getByText('规则识别')).toBeVisible()

    // ---- 「修改截止时间」里勾「以后都按这个规则」：按这个作业的发布时间推出「发布后 7 天 08:20」----
    const picked = ruleDeadline({ kind: 'days', days: 7, time: '08:20' }, pub4)!
    let dialog = await openDeadlineModal(page, 'assignment-04')
    const picker = dialog.getByLabel('截止时间', { exact: true })
    const offer = dialog.getByRole('checkbox', { name: '以后 2026-TEST 没写截止时间的作业都按这个规则' })
    await fillPicker(picker, pickerText(picked))
    await offer.check()
    await expect(dialog.getByRole('status')).toHaveText('规则：发布后 7 天 08:20')
    await expect(dialog.getByText(/已经发布的、README 里没写截止时间的作业（包括以前的）也马上按它算/)).toBeVisible()
    await shots(page, 'deadline-modal-rule', dialog)
    // 换成「发布后的下周几」：发布那一周的下一周里的同一天 08:20 = 选的那天（发布后 7 天）
    await dialog.getByRole('radio', { name: '发布后的下周几' }).click()
    const weekday = WEEKDAY_NAMES[new Date(Date.parse(picked) + BJ).getUTCDay()]
    await expect(dialog.getByRole('status')).toHaveText(`规则：发布后的下${weekday} 08:20`)
    await shots(page, 'deadline-modal-weekday', dialog)
    // 选两周后的同一天：按「下周X」这个作业是一周后，说一下；那句展开收起，不在有 gap 的一列里
    await fillPicker(picker, pickerText(ruleDeadline({ kind: 'days', days: 14, time: '08:20' }, pub4)!))
    const gives = dialog.getByText(/按这个规则，这个作业是/)
    await expect(gives).toContainText(new RegExp(cardDate(picked).source.replace(' 截止', '')))
    await expect(gives).toContainText('这次保存的是你选的时间')
    const givesReveal = dialog.locator('[data-reveal]').last()
    expect(await givesReveal.evaluate((el) => getComputedStyle(el.parentElement!).rowGap)).toBe('normal')
    await shots(page, 'deadline-modal-gives', dialog)
    // 清掉选的时间：说「先选一个截止时间」，那句收起（不留着上一次的）
    await picker.hover()
    await dialog.locator('.ant-picker-clear').click()
    await expect(dialog.getByRole('status')).toHaveText('先选一个截止时间。')
    await expect(gives).toHaveCount(0)
    await shots(page, 'deadline-modal-cleared', dialog)
    await dialog.getByRole('radio', { name: '发布后几天' }).click()
    // 选了发布那天：推不出「发布后几天」，不能保存
    await fillPicker(picker, pickerText(beijingDaysAgo(2, '21:00')))
    await expect(dialog.getByRole('status')).toContainText('选的截止时间要在发布那天')
    await expect(dialog.getByRole('button', { name: '保存' })).toBeDisabled()
    await shots(page, 'deadline-modal-rule-error', dialog)
    await fillPicker(picker, pickerText(picked))
    await expect(dialog.getByRole('status')).toHaveText('规则：发布后 7 天 08:20')
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(toast(page, '截止时间已更新；2026-TEST 没写截止时间的作业（包括以前的）都按「发布后 7 天 08:20」')).toBeVisible()
    await expect(dialog).toHaveCount(0)
    // 这个作业：手动设置的；别的没写的（包括以前的）：课程默认；README 里写了的不变
    await expect(card(page, 'assignment-04').getByText('手动设置')).toBeVisible()
    await expect(card(page, 'assignment-04').getByText(cardDate(picked))).toBeVisible()
    await expect(card(page, 'assignment-02').getByText('课程默认')).toBeVisible()
    await expect(card(page, 'assignment-02').getByText(/9月27日 周日 08:20 截止/)).toBeVisible()
    await expect(card(page, 'assignment-03').getByText(cardDate(ruleDeadline({ kind: 'days', days: 7, time: '08:20' }, pub3)!))).toBeVisible()
    await expect(card(page, 'assignment-01').getByText('规则识别')).toBeVisible()
    await expect(card(page, 'assignment-01').getByText(/2099年1月1日/)).toBeVisible()

    // ---- 课程管理 → 编辑：读出来是「发布后 7 天 08:20」，改成 08:00，看预览 ----
    dialog = await openEditCourse(page)
    await expect(dialog.getByRole('radio', { name: '发布后几天' })).toBeChecked()
    const days = dialog.getByRole('spinbutton', { name: '发布后几天' })
    await expect(days).toHaveValue('7')
    const preview = dialog.getByRole('status')
    const save = dialog.getByRole('button', { name: '保存' })
    // 超出 1–60 天：不悄悄改成 60 / 1，说「填 1 到 60 天」，不能保存
    await days.fill('75')
    await expect(preview).toHaveText('填 1 到 60 天。')
    await expect(save).toBeDisabled()
    await shots(page, 'edit-days-error', dialog)
    await days.fill('0')
    await expect(preview).toHaveText('填 1 到 60 天。')
    await expect(save).toBeDisabled()
    await days.fill('7')
    await expect(save).toBeEnabled()
    const time = dialog.getByLabel('截止的钟点').first()
    await expect(time).toHaveValue('08:20')
    await fillPicker(time, '08:00')
    const rule: CourseDeadlineRule = { kind: 'days', days: 7, time: '08:00' }
    await expect(preview).toContainText('例：最新的「新作业」')
    await expect(preview).toContainText(cardDate(ruleDeadline(rule, pub3)!).source.replace(' 截止', ''))
    await shots(page, 'edit-days', dialog)
    // 「发布后的下周几」：还没选星期几时不能保存
    await dialog.getByRole('radio', { name: '发布后的下周几' }).click()
    await expect(preview).toHaveText('选一个星期几。')
    await expect(dialog.getByRole('button', { name: '保存' })).toBeDisabled()
    // 后天（北京时间）是星期几：最新的作业（昨天发布）按它是下一周的那一天（预览和共用的 ruleDeadline 算的一样）
    const day = (new Date(Date.now() + BJ).getUTCDay() + 2) % 7
    await dialog.getByRole('group', { name: '星期几' }).getByRole('button', { name: WEEKDAY_NAMES[day].slice(1), exact: true }).click()
    await expect(preview).toContainText(cardDate(ruleDeadline({ kind: 'weekday', weekday: day, time: '08:00' }, pub3)!).source.replace(' 截止', ''))
    await shots(page, 'edit-weekday', dialog)
    // 减少动态效果：展开、收起的过渡是 0；平时有。展开收起的行不在有 gap 的一列里（gap 不跟着收起，拿掉时会跳一下）
    const reveal = dialog.locator('[data-reveal]').first()
    expect(await durations(reveal)).toMatch(/^0\.2s/)
    expect(await reveal.evaluate((el) => getComputedStyle(el.parentElement!).rowGap)).toBe('normal')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    try {
      expect(await durations(reveal)).toMatch(/^0s(, 0s)*$/)
      await dialog.getByRole('radio', { name: '发布后几天' }).click()
      await expect(dialog.getByRole('spinbutton', { name: '发布后几天' })).toBeVisible()
      await expect(dialog.getByRole('group', { name: '星期几' })).toHaveCount(0)
    } finally {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    }
    // 课程库链接清空：用不了默认截止时间（按老师在课程库里发布作业的时间算），不能改；填回去又能改
    const upstreamInput = dialog.getByPlaceholder('留空表示不关联课程库')
    await upstreamInput.fill('')
    await expect(preview).toHaveText(/^这门课没有课程库，用不了默认截止时间/)
    await expect(dialog.getByRole('radio', { name: '发布后几天' })).toBeDisabled()
    await expect(days).toHaveCount(0)
    await shots(page, 'edit-no-course-repo', dialog)
    await upstreamInput.fill('https://github.com/teacher/2026-TEST.git')
    await expect(days).toHaveValue('7')
    await expect(dialog.getByRole('radio', { name: '发布后几天' })).toBeEnabled()
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(toast(page, '已保存')).toBeVisible()
    await expect(dialog).toHaveCount(0)

    // ---- 看板：没写的按 08:00；悬停「课程默认」说是哪条规则 ----
    await nav(page, '作业看板').click()
    const old = card(page, 'assignment-02')
    await expect(old.getByText(/9月27日 周日 08:00 截止/)).toBeVisible()
    await expect(old.getByText(/已截止 \d+ 天/)).toBeVisible()
    await expect(card(page, 'assignment-04').getByText(cardDate(picked))).toBeVisible()
    await old.getByRole('button', { name: '课程默认' }).hover()
    const tip = page.getByRole('tooltip').filter({ hasText: '2026-TEST 的默认' })
    await expect(tip).toHaveText(/2026-TEST 的默认：发布后 7 天 08:00README 里没写截止时间/)
    await shots(page, 'board')
    await page.mouse.move(5, 700)
    await expect(tip).toBeHidden()

    // ---- 手动设置的优先 ----
    dialog = await openDeadlineModal(page, 'assignment-03')
    await expect(dialog.getByLabel('截止时间', { exact: true })).toHaveValue(pickerText(ruleDeadline(rule, pub3)!))
    await fillPicker(dialog.getByLabel('截止时间', { exact: true }), '2099-01-02 21:00')
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(card(page, 'assignment-03').getByText('手动设置')).toBeVisible()
    await expect(card(page, 'assignment-03').getByText(/2099年1月2日/)).toBeVisible()

    // ---- 「这个作业没有截止时间」：只让这一个不按默认；清除手动设置后回到课程默认 ----
    dialog = await openDeadlineModal(page, 'assignment-02')
    await dialog.getByRole('checkbox', { name: '这个作业没有截止时间' }).check()
    await expect(dialog.getByLabel('截止时间', { exact: true })).toBeDisabled()
    await expect(dialog.getByRole('checkbox', { name: /都按这个规则/ })).toHaveCount(0)
    await shots(page, 'deadline-modal-none', dialog)
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(toast(page, '已设为没有截止时间')).toBeVisible()
    await expect(old.getByText('没有截止时间', { exact: true })).toBeVisible()
    await expect(old.getByText('你设置了这个作业没有截止时间')).toBeVisible()
    await expect(old.getByRole('button', { name: '手动设置' })).toBeVisible()
    await shots(page, 'board-opted-out')
    // 重新打开：勾着「没有截止时间」
    dialog = await openDeadlineModal(page, 'assignment-02')
    await expect(dialog.getByRole('checkbox', { name: '这个作业没有截止时间' })).toBeChecked()
    await dialog.getByRole('button', { name: '取消' }).click()
    await expect(dialog).toHaveCount(0)
    await old.getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('menuitem', { name: '清除手动截止时间' }).click()
    await expect(old.getByRole('button', { name: '课程默认' })).toBeVisible()
    await expect(old.getByText(/9月27日 周日 08:00 截止/)).toBeVisible()

    // ---- 修改截止时间的弹窗：减少动态效果时规则那块的过渡是 0 ----
    dialog = await openDeadlineModal(page, 'assignment-02')
    await dialog.getByRole('checkbox', { name: /都按这个规则/ }).check()
    const offerReveal = dialog.locator('[data-reveal]').first()
    expect(await durations(offerReveal)).toMatch(/^0\.2s/)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    try {
      expect(await durations(offerReveal)).toMatch(/^0s(, 0s)*$/)
    } finally {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    }
    await dialog.getByRole('button', { name: '取消' }).click()
    await expect(dialog).toHaveCount(0)

    // ---- 不设了：没写的回到「未注明截止时间」，手动的照旧 ----
    dialog = await openEditCourse(page)
    await dialog.getByRole('radio', { name: '不设' }).click()
    await expect(dialog.getByRole('status')).toHaveText('README 里没写截止时间的作业显示「未注明截止时间」。')
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(dialog).toHaveCount(0)
    await nav(page, '作业看板').click()
    await expect(old.getByText('未注明截止时间')).toBeVisible()
    await expect(card(page, 'assignment-03').getByText('手动设置')).toBeVisible()
    await expect(card(page, 'assignment-01').getByText('规则识别')).toBeVisible()
  } finally {
    await app.close()
    removeDir(root)
  }
})

/** 一张纯色壁纸 + 玻璃材质（外观跟着系统的浅色 / 深色） */
function writeWallpaper(root: string, userData: string, material: 'frost' | 'liquid', fill: string): void {
  const a = defaultAppearance()
  const id = '123e4567-e89b-12d3-a456-426614174000'
  const sourcePath = join(root, 'wall.svg')
  writeFileSync(sourcePath, `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="${fill}"/><path d="M0 500H1600M800 0V1000" stroke="#888" stroke-opacity=".2"/></svg>`)
  a.enabled = true
  a.activeId = id
  a.picture.scrim = 0
  a.playback.transition = 'cut'
  a.glass.global = { ...a.glass.global, material }
  const items: WallpaperState['items'] = [{ id, name: 'wall', kind: 'image', entry: 'wall.svg', sourcePath, addedAt: '2026-11-10T00:00:00Z', hidden: false, favorite: false, properties: [], values: {} }]
  writeFileSync(join(userData, 'wallpapers.json'), JSON.stringify({ version: 1, appearance: a, items } satisfies WallpaperState))
}

for (const material of ['liquid', 'frost'] as const)
  test(`电脑在洛杉矶（${material === 'liquid' ? '液态' : '磨砂'}玻璃壁纸）：规则和截止时间按北京时间，卡片上补北京时间，钟点后面写「北京」`, async () => {
    const { root, ctx, pub3 } = await setup(`course-default-la-${material}-`)
    ctx.config.update((c) => {
      c.courseDeadlines = { [ID]: { kind: 'days', days: 7, time: '08:00' } }
    })
    writeWallpaper(root, ctx.paths.userData, material, material === 'liquid' ? '#7d93b8' : '#3a4a5c')
    const { app, page } = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', TZ: 'America/Los_Angeles' } })
    try {
      await page.emulateMedia({ colorScheme: 'light' })
      await expect(page.locator('html')).toHaveAttribute('data-wallpaper', 'true')
      const old = card(page, 'assignment-02')
      // 北京 9 月 27 日 08:00 = 洛杉矶 9 月 26 日 17:00
      await expect(old.getByText(/9月26日 周六 17:00 截止/)).toBeVisible()
      await expect(old.getByText('北京 9/27 08:00')).toBeVisible()
      await old.getByRole('button', { name: '课程默认' }).hover()
      await expect(page.getByRole('tooltip').filter({ hasText: '2026-TEST 的默认' })).toContainText('发布后 7 天 08:00（北京时间）')
      await shots(page, `la-${material}-board`)
      await page.mouse.move(5, 700)

      const dialog = await openEditCourse(page)
      const time = dialog.getByLabel('截止的钟点（北京时间）').first()
      await expect(time).toHaveValue('08:00')
      await expect(dialog.getByText('北京', { exact: true }).first()).toBeVisible()
      const gives = ruleDeadline({ kind: 'days', days: 7, time: '08:00' }, pub3)!
      const w = new Date(Date.parse(gives) + BJ)
      await expect(dialog.getByRole('status')).toContainText(`（北京 ${w.getUTCMonth() + 1}/${w.getUTCDate()} 08:00） 截止`)
      const p = new Date(Date.parse(pub3) + BJ)
      await expect(dialog.getByRole('status')).toContainText(`（北京 ${p.getUTCMonth() + 1}/${p.getUTCDate()} 10:00） 发布`)
      await shots(page, `la-${material}-edit`, dialog)
      await dialog.getByRole('button', { name: '取消' }).click()
      await expect(dialog).toHaveCount(0)

      // 修改截止时间：在洛杉矶选的本地时间推出北京时间的规则
      await nav(page, '作业看板').click()
      const modal = await openDeadlineModal(page, 'assignment-03')
      // 选的（本地）时间在北京是几点
      const g = new Date(Date.parse(ruleDeadline({ kind: 'days', days: 7, time: '08:00' }, pub3)!) + BJ)
      await expect(modal.getByText(`= 北京时间 ${g.getUTCMonth() + 1}月${g.getUTCDate()}日 08:00`)).toBeVisible()
      await modal.getByRole('checkbox', { name: /都按这个规则/ }).check()
      // 默认填的是课程默认算出来的那个时刻（洛杉矶的本地时间显示），推出来还是「发布后 7 天 08:00」
      await expect(modal.getByRole('status')).toHaveText('规则：发布后 7 天 08:00（北京时间）（和这门课现在的默认一样）')
      await shots(page, `la-${material}-deadline-modal`, modal)
      // 换成「下周几」：和现在的默认不一样，说会替换它（也写北京时间）；保存后的提示也写北京时间
      await modal.getByRole('radio', { name: '发布后的下周几' }).click()
      const weekday = WEEKDAY_NAMES[g.getUTCDay()]
      await expect(modal.getByRole('status')).toHaveText(`规则：发布后的下${weekday} 08:00（北京时间）`)
      await expect(modal.getByText('会替换这门课现在的默认（发布后 7 天 08:00（北京时间））', { exact: false })).toBeVisible()
      await shots(page, `la-${material}-deadline-modal-replace`, modal)
      await modal.getByRole('button', { name: '保存' }).click()
      await expect(toast(page, `截止时间已更新；2026-TEST 没写截止时间的作业（包括以前的）都按「发布后的下${weekday} 08:00（北京时间）」`)).toBeVisible()
      await expect(modal).toHaveCount(0)
    } finally {
      await app.close()
      removeDir(root)
    }
  })
