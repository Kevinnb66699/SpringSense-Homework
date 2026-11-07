// 手动添加的作业交到课程作业库（#18，离线）：每周的作业选了课 → 「打开」在作业库里建好文件夹（README）→ 作业工作区里新建、编辑文件
// → 提交并推送到本地裸仓库扮演的作业库 → 卡片上显示已提交；看板上不多一张课程作业的卡片，「完成」照样自己点，不能 AI 检查。
// 弹窗里的文件夹名：跟着作业名称走、不能用的字符输入时就去掉、建好了只读；换了课说清楚原来的文件夹留着，换到还没下载的课没有「打开」。
// 整张卡都能点开（#33，和课程作业的卡片一样）：第一次点卡片也会建好文件夹；键盘 Tab 到卡片按 Enter 也行；卡片上的按钮、「…」、循环规则的说明照样在上面，
// 课程标签、「北京 …」、提交状态也在上面（悬停照样显示课程名、北京时间、待推送时怎么重试推送）。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { WEEKDAY_NAMES } from '../src/shared/manualAssignments'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp } from './app'

const card = (page: Page): ReturnType<Page['getByRole']> => page.getByRole('article', { name: /^每周物理练习（手动添加的作业 · / })
/** 在它正中间点得到它自己：不被整张卡的点击区域盖住（悬停能显示它的说明） */
const notCovered = (l: Locator): Promise<boolean> =>
  l.evaluate((b) => {
    const r = b.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return !!hit && b.contains(hit)
  })

test('手动作业交到作业库：打开 → 工作区里写 → 提交并推送 → 卡片上已提交', async () => {
  const root = makeTempDir('manual-folder-e2e-')
  const ctx = testContext(root)
  const fx = await createCourseFixture(root)
  const course = await cloneFixtureCourse(ctx, fx)
  // 第二门课还没下载到本地（换到这门课的作业没有「打开」）
  const other = await cloneFixtureCourse(ctx, await createCourseFixture(join(root, 'b')), 'student__2026-OTHER')
  removeDir(other.localPath)
  ctx.config.update((c) => {
    c.courses = c.courses.map((x) => (x.id === other.id ? { ...x, name: '2026-OTHER' } : x))
  })
  const env = { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' }
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env })
  const shot = (name: string): Promise<Buffer> => page.screenshot({ path: `test-results/manual-folder-${name}.png` })
  try {
    await expect(page.getByText('assignment-01').first()).toBeVisible()

    // ---- 添加：每周循环，属于这门课；作业库里的文件夹默认用作业名称，自己改的名字里不能用的字符输入时就去掉 ----
    const day = (new Date().getDay() + 2) % 7
    await page.getByRole('button', { name: '添加作业' }).click()
    const dialog = page.getByRole('dialog', { name: '添加作业' })
    await dialog.getByLabel('作业名称').fill('每周物理练习')
    await dialog.getByLabel('说明（可选）').fill('做完第 3 章习题')
    await expect(dialog.getByLabel('作业库里的文件夹')).toHaveCount(0)
    await dialog.getByRole('combobox', { name: '属于哪门课' }).click()
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: course.name }).click()
    await expect(dialog.getByLabel('作业库里的文件夹')).toHaveValue('每周物理练习')
    await dialog.getByLabel('作业库里的文件夹').fill('物理/周练.')
    await expect(dialog.getByLabel('作业库里的文件夹')).toHaveValue('物理周练.')
    await dialog.getByRole('group', { name: '每周哪几天截止' }).getByRole('button', { name: WEEKDAY_NAMES[day].slice(1), exact: true }).click()
    await shot('01-add')
    await dialog.getByRole('button', { name: '添加' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(card(page)).toBeVisible()
    // 还没建文件夹：没有提交状态
    await expect(card(page).getByText(/^(未开始|编辑中|已提交)/)).toHaveCount(0)

    // ---- 能打开了：整张卡都能点（标题是铺满卡片的按钮）；按钮、「…」、循环规则的说明在它上面 ----
    await expect(card(page).locator('h3 button')).toHaveText('每周物理练习')
    const onTop = await card(page).evaluate((el) =>
      [...el.querySelectorAll<HTMLElement>('[aria-label="更多操作"], [title^="每周循环"], button[aria-label^="完成「"], button[aria-label^="打开「"]')].map((b) => {
        const r = b.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return !!hit && b.contains(hit)
      })
    )
    expect(onTop).toEqual([true, true, true, true])
    // 课程标签（悬停是课程名）、「北京 …」（悬停是北京时间；本机就在北京时间时没有）也在上面
    expect(await notCovered(card(page).getByTitle(course.name, { exact: true }))).toBe(true)
    if (-new Date().getTimezoneOffset() !== 480) expect(await notCovered(card(page).getByTitle(/^北京时间 /))).toBe(true)

    // ---- 打开（点卡片上的说明，不是「打开」按钮）：建好文件夹（结尾的点去掉：Windows 上不能用）和 README，进作业工作区 ----
    // 说明在整张卡的点击区域下面：在它的位置上真的点一下鼠标
    const note = (await card(page).getByText('做完第 3 章习题').boundingBox())!
    await page.mouse.click(note.x + note.width / 2, note.y + note.height / 2)
    await expect(page.getByTitle('每周物理练习（物理周练）')).toBeVisible()
    const dir = join(course.localPath, '物理周练')
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toBe('# 每周物理练习\n\n做完第 3 章习题\n')
    await expect(page.getByRole('tab', { name: 'README.md' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByText('做完第 3 章习题').first()).toBeVisible()
    // 没有老师写的作业要求：不能 AI 检查
    await expect(page.getByRole('button', { name: 'AI 检查' })).toHaveCount(0)
    await page.getByRole('tab', { name: 'AI 检查' }).click()
    await expect(page.getByText('这份作业不能用 AI 检查')).toBeVisible()
    await page.getByRole('tab', { name: /^提交/ }).click()
    await shot('02-workspace')

    // ---- 新建答案、写几句，提交并推送到作业库 ----
    await page.getByRole('button', { name: '新建文件', exact: true }).click()
    await page.getByPlaceholder('例如 我的答案.md').fill('答案.md')
    await page.getByRole('button', { name: '确定' }).click()
    const editor = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
    await editor.click()
    await page.keyboard.type('第 3 章的答案')
    await page.keyboard.press('Meta+S')
    await expect.poll(() => existsSync(join(dir, '答案.md')) && readFileSync(join(dir, '答案.md'), 'utf8')).toContain('第 3 章的答案')
    await page.getByRole('button', { name: /提交并推送/ }).click()
    await expect(page.getByText(/已提交到你的作业库/)).toBeVisible({ timeout: 30_000 })
    expect(await git(fx.originBare, ['show', 'main:物理周练/答案.md'])).toContain('第 3 章的答案')
    expect(await git(fx.originBare, ['show', 'main:物理周练/README.md'])).toContain('# 每周物理练习')
    await shot('03-submitted')

    // ---- 回到看板：卡片上已提交，「完成」照样在；没有多一张课程作业的卡片 ----
    await page.getByRole('button', { name: '返回看板' }).click()
    await expect(card(page).getByText(/^已提交 · /)).toBeVisible()
    // 提交状态在整张卡的点击区域之上（待推送时悬停说怎么重试推送）
    expect(await notCovered(card(page).getByText(/^已提交 · /).locator('..'))).toBe(true)
    await expect(card(page).getByRole('button', { name: /^完成「每周物理练习」.+截止的这一期$/ })).toBeVisible()
    await expect(page.getByRole('article').filter({ hasText: '每周物理练习' })).toHaveCount(1)
    await shot('04-board')

    // ---- 再打开（「打开」按钮）：还是那个文件夹，刚才写的都在 ----
    await card(page).getByRole('button', { name: '打开「每周物理练习」在作业库里的文件夹' }).click()
    await expect(page.getByTitle('每周物理练习（物理周练）')).toBeVisible()
    await expect(page.getByRole('treeitem', { name: '答案.md' })).toBeVisible()

    // ---- 键盘：从「…」按 Tab 到卡片（整张卡一圈焦点框），Enter 打开 ----
    await page.getByRole('button', { name: '返回看板' }).click()
    await card(page).getByRole('button', { name: '更多操作' }).focus()
    await page.keyboard.press('Tab')
    const title = card(page).getByRole('button', { name: '每周物理练习', exact: true })
    await expect(title).toBeFocused()
    expect(await title.evaluate((el) => getComputedStyle(el, '::after').boxShadow)).not.toBe('none')
    await page.keyboard.press('Enter')
    await expect(page.getByTitle('每周物理练习（物理周练）')).toBeVisible()

    // ---- 卡片底下的「完成」「撤销」点得到（不被整张卡的点击区域挡住）；历史里完成了的卡片照样点开 ----
    await page.getByRole('button', { name: '返回看板' }).click()
    await card(page).getByRole('button', { name: /^完成「每周物理练习」.+截止的这一期$/ }).click()
    await expect(card(page)).toHaveCount(0)
    await page.getByRole('radio', { name: /^历史作业/ }).click()
    await card(page).getByRole('heading', { name: '每周物理练习' }).click()
    await expect(page.getByTitle('每周物理练习（物理周练）')).toBeVisible()
    await page.getByRole('button', { name: '返回看板' }).click()
    await page.getByRole('radio', { name: /^历史作业/ }).click()
    await card(page).getByRole('button', { name: /^撤销完成「每周物理练习」/ }).click()
    await expect(card(page)).toHaveCount(0)
    await page.getByRole('radio', { name: /^进行中/ }).click()
    await expect(card(page).getByRole('button', { name: /^完成「每周物理练习」/ })).toBeVisible()

    // ---- 编辑：建好了的文件夹名只读（还能选中、复制）；不属于任何课了、换了课：说清楚原来的文件夹留着 ----
    await card(page).getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('menuitem', { name: '编辑' }).click()
    const edit = page.getByRole('dialog', { name: '编辑作业' })
    const folder = edit.getByLabel('作业库里的文件夹')
    const left = edit.getByText('原来的文件夹「物理周练」留在原来那门课的作业库里，不会删。')
    await expect(folder).toHaveValue('物理周练')
    await expect(folder).toBeEnabled()
    await expect(folder).not.toBeEditable()
    await expect(edit.getByText('已经建在这门课的作业库里了，名字不能再改。')).toBeVisible()
    await expect(left).toHaveCount(0)
    const pick = async (name: string): Promise<void> => {
      await edit.getByRole('combobox', { name: '属于哪门课' }).click()
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: name }).click()
    }
    await pick('不属于任何课')
    await expect(folder).toHaveCount(0)
    await expect(left).toBeVisible()
    // 换到另一门课：文件夹名重新跟着作业名称走（不带原来那门课里的名字）
    await pick('2026-OTHER')
    await expect(folder).toHaveValue('每周物理练习')
    await expect(folder).toBeEditable()
    await expect(left).toBeVisible()
    await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0)
    await shot('05-edit')
    await edit.getByRole('button', { name: '保存' }).click()
    await expect(edit).toHaveCount(0)
    // 那门课还没下载到本地：没有「打开」；原来的文件夹不算这个作业的了，没有提交状态（文件还在）
    await expect(card(page)).toBeVisible()
    await expect(card(page).getByRole('button', { name: /^打开「/ })).toHaveCount(0)
    // 整张卡也不能点了
    await expect(card(page).locator('h3 button')).toHaveCount(0)
    await expect(card(page).getByText(/^(未开始|编辑中|已提交)/)).toHaveCount(0)
    expect(existsSync(join(dir, '答案.md'))).toBe(true)
  } finally {
    await app.close()
    removeDir(root)
  }
})
