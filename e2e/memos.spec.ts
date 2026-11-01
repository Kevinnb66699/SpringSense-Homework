import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { checkReminders, clickNotification, launchApp, nav, notifications } from './app'

const ID = 'student__2026-TEST'
// GitHub API 指向一个连不上的本机端口：整个测试不访问网络
const env = { SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' }

const pad = (n: number): string => String(n).padStart(2, '0')
const today = (d = new Date()): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
/** 现在这一分钟（本机时间，提醒时间选择框的写法）：已经过了几秒，设好马上提醒 */
function thisMinute(): string {
  const d = new Date()
  return `${today(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

interface MemoItem {
  id: string
  title: string
  content: string
  done: boolean
  remindAt: string | null
  remindedFor?: string
  [k: string]: unknown
}
const memoFile = (userData: string): { version: number; items: MemoItem[] } =>
  existsSync(join(userData, 'memos.json')) ? JSON.parse(readFileSync(join(userData, 'memos.json'), 'utf8')) : { version: 1, items: [] }
const titles = (userData: string): string[] => memoFile(userData).items.map((m) => m.title)

/** 备忘录里的一条（无障碍名称是存好的标题） */
const memoRow = (page: Page, title: string): ReturnType<Page['locator']> => page.getByRole('listitem', { name: title, exact: true })
/** 一组里各条的标题，按页面上的顺序 */
const listTitles = (page: Page, name: '备忘' | '已完成的备忘'): Promise<(string | null)[]> =>
  page
    .getByRole('list', { name, exact: true })
    .getByRole('listitem')
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))

test('备忘录：直接打字、回车新建，就地改、自动保存，打勾，ⓘ 里写备注和设提醒（到点发通知、点通知定位到它），删除和撤销，输入法选字不新建；重启后都在', async () => {
  const root = makeTempDir('memos-e2e-')
  const userData = join(root, 'userData')
  const { app, page } = await launchApp({ userData, env })
  let id = ''
  try {
    await nav(page, '备忘录').click()
    await expect(page.getByRole('banner').getByRole('heading', { name: '备忘录' })).toBeVisible()
    await expect(page.getByText('还没有备忘')).toBeVisible()
    // 不用先点按钮：最下面一行就是输入框，打开页面光标就在里面
    const newLine = page.getByRole('textbox', { name: '新建备忘' })
    await expect(newLine).toBeFocused()
    await expect(newLine).toHaveAttribute('placeholder', '新建备忘…')

    // 切到别的程序（窗口失去焦点时焦点还留在这一行，只收到 focusout）：不算离开这一行，写了一半的不记下（下面查文件里只有三条）
    await newLine.fill('周五前问')
    await newLine.evaluate((el) => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    await expect(newLine).toHaveValue('周五前问')
    await expect(newLine).toBeFocused()

    // 输入法正在选字时的回车（确认候选词）：不新建
    await newLine.fill('wen')
    await newLine.evaluate((el) => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }))
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '问' }))
    })
    await expect(newLine).toHaveValue('wen')
    await expect(page.getByRole('listitem')).toHaveCount(0)

    // 打字、回车、接着打下一条：按打字的先后
    await newLine.fill('问助教实验数据')
    await newLine.press('Enter')
    await expect(newLine).toHaveValue('')
    await newLine.fill('交物理作业')
    await newLine.press('Enter')
    await newLine.fill('买草稿纸')
    await newLine.press('Enter')
    await expect(newLine).toBeFocused()
    await expect.poll(() => titles(userData)).toEqual(['问助教实验数据', '交物理作业', '买草稿纸'])
    await expect.poll(() => listTitles(page, '备忘')).toEqual(['问助教实验数据', '交物理作业', '买草稿纸'])
    await expect(page.getByText('3 条备忘')).toBeVisible()

    // 点字就地改：离开这一行马上存；停笔一会儿也会自己存，不用点保存
    const first = memoRow(page, '问助教实验数据').getByRole('textbox', { name: '标题' })
    await first.fill('问助教要实验数据')
    await first.blur()
    await expect.poll(() => titles(userData)[0]).toBe('问助教要实验数据')
    const second = memoRow(page, '交物理作业').getByRole('textbox', { name: '标题' })
    await second.click()
    await second.press('End')
    await second.pressSequentially('（周日）')
    await expect(second).toBeFocused()
    await expect.poll(() => titles(userData)[1]).toBe('交物理作业（周日）')

    // 按住删除键不放：删到空了就停下，不会接着删到上面几行去
    const third = memoRow(page, '买草稿纸').getByRole('textbox', { name: '标题' })
    await third.click()
    await third.press('End')
    for (let i = 0; i < 8; i++) await page.keyboard.down('Backspace')
    await page.keyboard.up('Backspace')
    await expect(third).toHaveValue('')
    await expect(third).toBeFocused()
    await expect(memoRow(page, '交物理作业（周日）').getByRole('textbox', { name: '标题' })).toHaveValue('交物理作业（周日）')
    // 空了再按一下删除：删掉这一行，光标到上一行；提示里可以撤销
    await third.press('Backspace')
    await expect(memoRow(page, '买草稿纸')).toHaveCount(0)
    await expect(memoRow(page, '交物理作业（周日）').getByRole('textbox', { name: '标题' })).toBeFocused()
    await expect.poll(() => titles(userData)).toEqual(['问助教要实验数据', '交物理作业（周日）'])
    await expect(page.getByText('已删除备忘')).toBeVisible()
    await page.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(memoRow(page, '买草稿纸')).toBeVisible()
    await expect.poll(() => titles(userData)).toEqual(['问助教要实验数据', '交物理作业（周日）', '买草稿纸'])

    // 打勾：实心的勾，留在原地，不弹提示；第一次打勾问要不要自动排序（见 memo-sort.spec.ts），这里选「不排序」
    const homework = memoRow(page, '交物理作业（周日）')
    await homework.getByRole('checkbox', { name: '完成' }).click()
    await expect(homework.getByRole('checkbox', { name: '完成' })).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('dialog').getByRole('button', { name: '不排序' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect.poll(() => memoFile(userData).items[1].done).toBe(true)
    expect(await listTitles(page, '备忘')).toEqual(['问助教要实验数据', '交物理作业（周日）', '买草稿纸'])
    await expect(page.getByText('已标记完成')).toHaveCount(0)
    await expect(page.getByText('2 条备忘')).toBeVisible()

    // ⓘ：写备注（自动保存），设提醒时间（这一分钟，已经过了 → 马上提醒）
    const ask = memoRow(page, '问助教要实验数据')
    await ask.getByRole('button', { name: '备注和提醒' }).click()
    const details = page.getByRole('dialog', { name: '备注和提醒' })
    const notes = details.getByRole('textbox', { name: '备注' })
    await expect(notes).toBeFocused()
    await notes.fill('第 3 题的数据\n周五之前')
    await expect.poll(() => memoFile(userData).items[0].content).toBe('第 3 题的数据\n周五之前')
    await expect(ask.getByText('第 3 题的数据 周五之前')).toBeVisible()
    const picker = details.getByPlaceholder('提醒时间（可以不设）')
    await picker.click()
    await picker.fill(thisMinute())
    await picker.press('Enter')
    await expect.poll(() => memoFile(userData).items[0].remindAt).toBeTruthy()
    await page.screenshot({ path: 'test-results/memo-details.png', animations: 'disabled' })
    await checkReminders(app)
    await expect.poll(() => notifications(app).then((n) => n.length)).toBe(1)
    const [note] = await notifications(app)
    expect(note.title).toBe('备忘提醒：问助教要实验数据')
    expect(note.body).toBe('第 3 题的数据\n周五之前')
    expect(note.open).toBeNull()
    expect(note.openMemo).toBeTruthy()
    id = note.openMemo!
    await expect(ask.getByText(/已提醒$/)).toBeVisible()
    // 日期面板开着时按 Esc 只关日期面板；再按一下关上弹层，光标回到这一条的标题
    await picker.click()
    await expect(page.getByText('此刻')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByText('此刻')).toBeHidden()
    await expect(details).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(details).toBeHidden()
    await expect(ask.getByRole('textbox', { name: '标题' })).toBeFocused()
    await checkReminders(app)
    expect(await notifications(app)).toHaveLength(1)

    // 离开页面：勾掉的收进「已完成」（默认收起）；在别的页面点通知：回到备忘录，定位到这条
    await nav(page, '设置').click()
    await expect(ask).toHaveCount(0)
    await clickNotification(app, 0)
    await expect(page.getByRole('banner').getByRole('heading', { name: '备忘录' })).toBeVisible()
    await expect(ask).toHaveAttribute('data-highlighted', 'true')
    await expect(ask).toHaveAttribute('id', `memo-${id}`)
    expect(await listTitles(page, '备忘')).toEqual(['问助教要实验数据', '买草稿纸'])
    const doneToggle = page.getByRole('button', { name: '已完成（1）' })
    await expect(doneToggle).toHaveAttribute('aria-expanded', 'false')
    await expect(homework).toHaveCount(0)
    await page.screenshot({ path: 'test-results/memo-page.png', animations: 'disabled' })

    // 存在 memos.json，不进 config.json；没有空标题。0.2.15 不认识的只有 doneAt（打勾的时间）和 images：
    // 0.2.15–0.2.19 读写时原样留着（readItem、updateMemo 都带着不认识的字段，用那两版的 memos.ts 实际读写过）
    const file = memoFile(userData)
    expect(file.version).toBe(1)
    expect(file.items.map((m) => [m.title, m.done])).toEqual([
      ['问助教要实验数据', false],
      ['交物理作业（周日）', true],
      ['买草稿纸', false]
    ])
    expect(file.items[0]).toMatchObject({ id, content: '第 3 题的数据\n周五之前' })
    expect(file.items[0].remindedFor).toBe(file.items[0].remindAt)
    expect(file.items[1].doneAt).toBeTruthy()
    const known = ['id', 'title', 'content', 'done', 'createdAt', 'updatedAt', 'remindAt', 'remindedFor', 'remindSkipped', 'assignmentKey', 'doneAt']
    for (const m of file.items) expect(Object.keys(m).filter((k) => !known.includes(k))).toEqual([])
    expect(readFileSync(join(userData, 'config.json'), 'utf8')).not.toContain('问助教')
  } finally {
    await app.close()
  }

  // 重启：不重复提醒，改过的、勾掉的都在
  const again = await launchApp({ userData, env })
  try {
    const p = again.page
    await checkReminders(again.app)
    expect(await notifications(again.app)).toEqual([])
    await nav(p, '备忘录').click()
    await expect.poll(() => listTitles(p, '备忘')).toEqual(['问助教要实验数据', '买草稿纸'])
    await expect(memoRow(p, '问助教要实验数据').getByText(/已提醒$/)).toBeVisible()
    await expect(p.getByText('2 条备忘')).toBeVisible()

    // 「已完成」点开能看到，取消勾：回到列表里原来的位置
    await p.getByRole('button', { name: '已完成（1）' }).click()
    const homework = memoRow(p, '交物理作业（周日）')
    await expect(homework.getByRole('checkbox', { name: '完成' })).toHaveAttribute('aria-checked', 'true')
    await homework.getByRole('checkbox', { name: '完成' }).click()
    await expect.poll(() => listTitles(p, '备忘')).toEqual(['问助教要实验数据', '交物理作业（周日）', '买草稿纸'])
    await expect(p.getByRole('button', { name: /^已完成/ })).toHaveCount(0)
    await expect.poll(() => memoFile(userData).items[1].done).toBe(false)

    // ⓘ 里删除：不用确认
    await memoRow(p, '买草稿纸').getByRole('button', { name: '备注和提醒' }).click()
    await p.getByRole('dialog', { name: '备注和提醒' }).getByRole('button', { name: '删除' }).click()
    await expect(p.getByText('已删除备忘')).toBeVisible()
    await expect(memoRow(p, '买草稿纸')).toHaveCount(0)
    // 光标到上一行（不会跟着弹层一起丢掉）
    await expect(memoRow(p, '交物理作业（周日）').getByRole('textbox', { name: '标题' })).toBeFocused()
    await expect.poll(() => titles(userData)).toEqual(['问助教要实验数据', '交物理作业（周日）'])
    await expect(p.getByRole('dialog').filter({ hasText: '删除这条备忘？' })).toHaveCount(0)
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

    // 备忘录里有搬过来的那条：备注是原来的备忘
    await nav(page, '备忘录').click()
    const memo = memoRow(page, '牛顿定律（2026-TEST）')
    await expect(memo).toBeVisible()
    await expect(memo.getByText('第 3 题还没做完 周五前问助教')).toBeVisible()
    await expect(page.getByText('1 条备忘')).toBeVisible()
    await page.screenshot({ path: 'test-results/memo-migrated.png', animations: 'disabled' })

    // ⓘ 里打开作业：工作区顶栏里没有备忘按钮
    await memo.getByRole('button', { name: '备注和提醒' }).click()
    const details = page.getByRole('dialog', { name: '备注和提醒' })
    await expect(details.getByRole('textbox', { name: '备注' })).toHaveValue('第 3 题还没做完\n周五前问助教')
    await details.getByRole('button', { name: '打开作业' }).click()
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
    await expect(memoRow(again.page, '牛顿定律（2026-TEST）')).toHaveCount(1)
    await expect(again.page.getByText('1 条备忘')).toBeVisible()
    expect(JSON.parse(readFileSync(join(userData, 'memos.json'), 'utf8')).items).toHaveLength(1)
  } finally {
    await again.app.close()
    removeDir(root)
  }
})
