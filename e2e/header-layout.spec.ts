// 顶栏在窄窗口里不重叠（离线）：每个页面、每个窗口宽度（含最小宽度 1024），顶栏右侧显示着更新提示，内容都取最长的
// （很长的课程代号和课程名、很长的作业标题、最长的倒计时、「编辑中 · 120 个文件未提交」、「上次刷新 HH:MM」/「1 门课需要处理」/「正在同步」），
// 量出顶栏里每一项的位置：两两不重叠、都在顶栏里面、内容没有溢出到外面（被截短的是省略号、有完整内容的悬停提示）、都点得到，
// 只剩图标或数字的按钮有悬停提示；工作区的作业标题至少留 8 个字，提交状态里的文件数不会被截掉一半。
// 一般长度的内容在每个宽度都完整显示（右侧先收起，「上次刷新」比按钮文字先收起）。最窄的工作区截图（浅色、深色）在 test-results/header-*.png。
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, writeLocal, type CourseFixture } from '../tests/helpers/fixtures'
import { launchApp } from './app'

test.describe.configure({ mode: 'serial' })

const root = makeTempDir('header-e2e-')
const otherRoot = makeTempDir('header-e2e-other-')
const LONG_ID = 'student__2026-COMPUTATIONAL-PHYSICS-LAB'
// 冲突的那门课：自己起的作业库名，没有年份，课程名就是代号（很长）
const OTHER_ID = 'student__computational-physics-homework'
const OTHER_CODE = 'computational-physics-homework'
const TYPICAL_ID = 'student__2026-PHY1'
const TITLE = '用有限差分法和蒙特卡洛模拟两种方法分别求解二维非稳态热传导方程并比较误差与收敛速度'
const WORKSPACE = `/assignment/${encodeURIComponent(LONG_ID)}/assignment-01`
// 最小宽度 1024；1105、1165、1181、1261、1271、1315、1351、1395、1491、1535 是刚过各级收起点（见 AppLayout.module.css）、最挤的宽度
const WIDTHS = [1024, 1105, 1165, 1181, 1261, 1271, 1280, 1315, 1351, 1395, 1440, 1491, 1535]
const MIN_WIDTH = 1024

interface PageCase {
  name: string
  route: string
  heading: string | RegExp
  /** 顶栏里一定要有的项（按 aria-label 或文字） */
  items: (string | RegExp)[]
}
const RIGHT = [/^新版本 \d/, '刷新']
const PAGES: PageCase[] = [
  {
    name: '工作区',
    route: WORKSPACE,
    heading: TITLE,
    items: ['返回看板', 'COMPUTATIONAL-PHYSICS-LAB', TITLE, /^还剩 \d+ 天/, '编辑中 · 120 个文件未提交', '终端', '在 Finder 中打开', ...RIGHT]
  },
  { name: '作业看板', route: '/', heading: '作业看板', items: ['作业看板', ...RIGHT] },
  { name: '作业广场', route: '/plaza', heading: '作业广场', items: ['作业广场', ...RIGHT] },
  { name: '备忘录', route: '/memos', heading: '备忘录', items: ['备忘录', ...RIGHT] },
  { name: '笔记', route: '/notes', heading: '笔记', items: ['笔记', '笔记文件夹', ...RIGHT] },
  { name: '课程管理', route: '/courses', heading: '课程管理', items: ['课程管理', ...RIGHT] },
  { name: '外观壁纸', route: '/appearance', heading: '外观与壁纸', items: ['外观与壁纸', ...RIGHT] },
  { name: '设置', route: '/settings', heading: '设置', items: ['设置', ...RIGHT] }
]

let app: ElectronApplication
let page: Page
let otherFixture: CourseFixture
let otherPath = ''

/** 模拟更新器发出的状态（同 update-prompt.spec.ts） */
async function sendUpdate(state: Record<string, unknown>): Promise<void> {
  await app.evaluate(({ BrowserWindow }, s) => {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send('app-event', {
        type: 'update-state',
        state: { current: { code: '0.2.16', shell: '0.2.12', source: 'hot' }, checkedAt: new Date().toISOString(), ...s }
      })
  }, state)
}

/** 把窗口内容区调到这个宽度（窗口最小 1024） */
async function resize(width: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 760), width)
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
}

async function open(p: PageCase): Promise<void> {
  await page.evaluate((r) => {
    location.hash = `#${r}`
  }, p.route)
  await expect(page.getByRole('banner').getByRole('heading', { name: p.heading, exact: true })).toBeVisible()
}

interface Box {
  left: number
  right: number
  top: number
  bottom: number
}
interface Item extends Box {
  label: string
  /** 里面有内容溢出、却没有被裁掉的元素（会画到旁边的东西上） */
  spills: string[]
  /** 里面被截短的元素（裁掉了溢出的部分） */
  truncated: { text: string; ellipsis: boolean }[]
  /** 悬停提示（自己或外层的 title） */
  tooltip: string | null
  /** 按钮：中心点点到的是不是它自己 */
  clickable: boolean | null
  /** 按钮的文字收起了，只剩图标或数字 */
  iconOnly: boolean
}

/** 顶栏里看得见的每一项：只用来排版的 div 往里拆，其余元素算一项；绝对定位的（刷新进度线）不算 */
function measure(): Promise<{ header: Box; items: Item[] }> {
  return page.evaluate(() => {
    const header = document.querySelector('header[data-glass="header"]') as HTMLElement
    const out: Item[] = []
    const visible = (el: Element): boolean => {
      const cs = getComputedStyle(el)
      return cs.display !== 'none' && cs.visibility !== 'hidden'
    }
    const walk = (el: Element): void => {
      for (const c of Array.from(el.children)) {
        const cs = getComputedStyle(c)
        if (!visible(c) || cs.position === 'absolute') continue
        if (c.tagName === 'DIV') {
          walk(c)
          continue
        }
        const r = c.getBoundingClientRect()
        if (r.width === 0 || r.height === 0) continue
        const he = c as HTMLElement
        const spills: string[] = []
        const truncated: Item['truncated'] = []
        for (const d of [he, ...Array.from(he.querySelectorAll<HTMLElement>('*'))]) {
          if (!(d instanceof HTMLElement) || !visible(d) || d.scrollWidth <= d.clientWidth + 1) continue
          const ds = getComputedStyle(d)
          if (ds.overflowX === 'visible') spills.push(d.className || d.tagName)
          else truncated.push({ text: d.textContent ?? '', ellipsis: ds.textOverflow === 'ellipsis' })
        }
        let clickable: boolean | null = null
        if (c.tagName === 'BUTTON') {
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          clickable = !!hit && (hit === c || c.contains(hit))
        }
        out.push({
          label: (he.getAttribute('aria-label') ?? he.textContent ?? '').trim() || c.tagName,
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          spills,
          truncated,
          tooltip: he.closest('[title]')?.getAttribute('title') ?? null,
          clickable,
          iconOnly: c.tagName === 'BUTTON' && /^\d*$/.test(he.innerText.trim())
        })
      }
    }
    walk(header)
    const h = header.getBoundingClientRect()
    return { header: { left: h.left, right: h.right, top: h.top, bottom: h.bottom }, items: out }
  })
}

/** 顶栏里没有重叠、溢出、点不到的；expected 是一定要显示着的项 */
async function checkHeader(what: string, expected: (string | RegExp)[]): Promise<Item[]> {
  // 等换页面的淡入、收起的动画放完
  await page.waitForTimeout(300)
  const { header, items } = await measure()
  const where = `${what}：${items.map((i) => `[${i.label.slice(0, 24)} ${Math.round(i.left)}–${Math.round(i.right)}]`).join(' ')}`
  for (const label of expected)
    expect(items.some((i) => (typeof label === 'string' ? i.label === label : label.test(i.label))), `${where}\n不见了：${label}`).toBe(true)
  for (const i of items) {
    expect(i.left >= header.left - 0.5 && i.right <= header.right + 0.5, `${where}\n${i.label} 超出了顶栏`).toBe(true)
    expect(i.top >= header.top - 0.5 && i.bottom <= header.bottom + 0.5, `${where}\n${i.label} 超出了顶栏`).toBe(true)
    expect(i.spills, `${where}\n${i.label} 的内容溢出到了外面`).toEqual([])
    for (const t of i.truncated) {
      expect(t.ellipsis, `${where}\n${i.label} 被截短了却没有省略号`).toBe(true)
      expect(i.tooltip, `${where}\n${i.label} 被截短了却没有悬停提示`).toBeTruthy()
    }
    if (i.clickable !== null) expect(i.clickable, `${where}\n${i.label} 被挡住了，点不到`).toBe(true)
    if (i.iconOnly) expect(i.tooltip, `${where}\n${i.label} 只剩图标或数字，却没有悬停提示`).toBeTruthy()
  }
  for (let a = 0; a < items.length; a++)
    for (let b = a + 1; b < items.length; b++) {
      const x = items[a]
      const y = items[b]
      const w = Math.min(x.right, y.right) - Math.max(x.left, y.left)
      const h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top)
      expect(w > 0.5 && h > 0.5, `${where}\n${x.label} 和 ${y.label} 重叠`).toBe(false)
    }
  return items
}

/** 工作区的作业标题：至少留 8 个字的宽度（16px 的字） */
async function checkTitleRoom(what: string): Promise<void> {
  const width = await page
    .getByRole('banner')
    .getByRole('heading', { name: TITLE, exact: true })
    .evaluate((el) => el.getBoundingClientRect().width)
  expect(width, `${what}：作业标题只剩 ${Math.round(width)}px`).toBeGreaterThanOrEqual(127)
}

/** 工作区的提交状态被截短时，文件数还是完整的（不会变成「编辑中 · 12…」，看着像 12 个） */
async function checkStatusCount(what: string): Promise<void> {
  const r = await page
    .getByRole('banner')
    .getByTitle(/^编辑中 · \d+ 个文件未提交$/)
    .evaluate((pill) => {
      const label = pill.lastElementChild as HTMLElement
      const text = label.textContent ?? ''
      const m = /\d+/.exec(text) as RegExpExecArray
      const upToCount = document.createRange()
      upToCount.setStart(label.firstChild as Text, 0)
      upToCount.setEnd(label.firstChild as Text, m.index + m[0].length)
      const ctx = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D
      ctx.font = getComputedStyle(label).font
      const truncated = label.scrollWidth > label.clientWidth + 1
      return { text, need: upToCount.getBoundingClientRect().width + (truncated ? ctx.measureText('…').width : 0), room: label.clientWidth }
    })
  expect(r.need, `${what}：提交状态「${r.text}」的文件数被截掉了`).toBeLessThanOrEqual(r.room + 0.5)
}

/** 每个页面、每个宽度都量一遍 */
async function checkAll(state: string, pages: PageCase[]): Promise<void> {
  for (const p of pages) {
    await open(p)
    for (const w of WIDTHS) {
      await resize(w)
      await checkHeader(`${state} · ${p.name} ${w}px`, p.items)
      if (p.route === WORKSPACE) {
        await checkTitleRoom(`${state} · ${w}px`)
        await checkStatusCount(`${state} · ${w}px`)
      }
    }
  }
}

async function shots(name: string): Promise<void> {
  await page.screenshot({ path: `test-results/header-${name}.png`, animations: 'disabled' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(300)
  await page.screenshot({ path: `test-results/header-${name}-dark.png`, animations: 'disabled' })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForTimeout(300)
}

/** 等提示条（「N 门课都已同步到最新」等）消失，免得盖住顶栏的按钮 */
async function noToasts(): Promise<void> {
  await expect(page.locator('.ant-message-notice')).toHaveCount(0, { timeout: 15_000 })
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  // 明年 1 月 15 日截止：总是还有十几天以上（「还剩 N 天 M 小时」），不在今年、日期带年份（最长的写法）
  const far = new Date().getFullYear() + 1
  const fixture = await createCourseFixture(root, {
    'README.md': '# 2026-COMPUTATIONAL-PHYSICS-LAB\n',
    'assignment-01/README.md': `# 作业 1：${TITLE}\n\n截止时间：${far} 年 1 月 15 日 21:00 前\n`
  })
  const course = await cloneFixtureCourse(ctx, fixture, LONG_ID)
  // 很多没提交的文件：「编辑中 · 120 个文件未提交」
  const files: Record<string, string> = {}
  for (let i = 0; i < 120; i++) files[`assignment-01/data/run-${String(i).padStart(3, '0')}.csv`] = `${i}\n`
  writeLocal(course, files)
  ctx.config.update((c) => {
    for (const x of c.courses) if (x.id === LONG_ID) x.name = '计算物理实验：数值方法与模拟（2026 秋季学期）'
  })
  // 一般长度的内容：课程代号 PHY1、8 个字的标题、几天后截止、3 个文件没提交。
  // 截止时间定在 3 天 22 个多小时以后（北京时间，到分钟）：倒计时总是「还剩 3 天 22 小时」（两位数的小时最宽），结果不随跑测试的时刻变
  const due = new Date(Date.now() + (3 * 24 + 22.5) * 3600e3 + 8 * 3600e3)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const typical = await cloneFixtureCourse(
    ctx,
    await createCourseFixture(join(root, 'typical'), {
      'README.md': '# 2026-PHY1\n',
      'assignment-01/README.md': `# 作业 3：牛顿定律实验报告\n\n截止时间：${due.getUTCFullYear()} 年 ${due.getUTCMonth() + 1} 月 ${due.getUTCDate()} 日 ${pad(due.getUTCHours())}:${pad(due.getUTCMinutes())} 前\n`
    }),
    TYPICAL_ID
  )
  writeLocal(typical, { 'assignment-01/a.md': 'a\n', 'assignment-01/b.md': 'b\n', 'assignment-01/c.md': 'c\n' })
  // 第二门课：之后让它和课程库的更新冲突，顶栏右侧变成「1 门课需要处理」
  otherFixture = await createCourseFixture(otherRoot)
  otherPath = (await cloneFixtureCourse(ctx, otherFixture, OTHER_ID)).localPath
  ctx.config.update((c) => {
    for (const x of c.courses) if (x.id === OTHER_ID) x.name = OTHER_CODE
  })
  const launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  app = launched.app
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await expect(page.locator('#root')).not.toBeEmpty()
  // 新版本的弹窗不弹（只看顶栏的提示）
  await page.evaluate(() => localStorage.setItem('ss.update.prompted', JSON.stringify(['0.2.17', '0.3.0'])))
})

test.afterAll(async () => {
  await app?.close()
  removeDir(root)
  removeDir(otherRoot)
})

test('需要新安装包、「上次刷新」：每个页面、每个宽度，顶栏都不重叠', async () => {
  const banner = page.getByRole('banner')
  await banner.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(banner.getByText(/^上次刷新 \d\d:\d\d$/)).toBeVisible()
  await noToasts()
  await sendUpdate({ status: 'installer-required', version: '0.3.0', notes: null, installerUrl: null })
  await expect(banner.getByRole('button', { name: '新版本 0.3.0 下载新安装包' })).toBeVisible()
  await checkAll('需要新安装包', PAGES)

  // 宽的时候什么都不收起；工作区窄到最小宽度时依次收起，名字和悬停提示还在
  const pill = banner.getByRole('button', { name: '新版本 0.3.0 下载新安装包' })
  const refresh = banner.getByRole('button', { name: '刷新', exact: true })
  const finder = banner.getByText('在 Finder 中打开', { exact: true })
  const last = banner.getByText(/^上次刷新 \d\d:\d\d$/)
  await open(PAGES[0])
  // 很长的课程代号截短了：悬停看完整的代号和课程名
  await expect(banner.getByText('COMPUTATIONAL-PHYSICS-LAB', { exact: true })).toHaveAttribute(
    'title',
    'COMPUTATIONAL-PHYSICS-LAB · 计算物理实验：数值方法与模拟（2026 秋季学期）'
  )
  await resize(1491)
  await expect(pill).toHaveText(/^新版本 0\.3\.0\s*下载新安装包$/, { useInnerText: true })
  await expect(last).toBeVisible()
  await expect(finder).toBeVisible()
  await resize(1351)
  await expect(pill).toHaveText('0.3.0', { useInnerText: true })
  await expect(last).toBeVisible()
  // 默认窗口宽度：先不显示「上次刷新」（悬停刷新按钮看），按钮的文字还在
  await resize(1280)
  await expect(last).toBeHidden()
  await expect(finder).toBeVisible()
  await expect(refresh).toHaveAttribute('title', /^上次刷新 \d\d:\d\d/)
  await resize(1261)
  await expect(finder).toBeHidden()
  await resize(1105)
  await expect(refresh).toHaveText('刷新', { useInnerText: true })
  // 最窄：更新提示还留着版本号（看得出是更新，不只是一个图标）
  await resize(MIN_WIDTH)
  await expect(pill).toHaveText('0.3.0', { useInnerText: true })
  await expect(pill).toHaveAttribute('title', '新版本 0.3.0 需要重新安装')
  await expect(refresh).toHaveText('', { useInnerText: true })
  await shots('narrow')
  // 别的页面不挤：最小宽度时也不收起
  await open(PAGES[1])
  await expect(pill).toHaveText(/^新版本 0\.3\.0\s*下载新安装包$/, { useInnerText: true })
  await expect(last).toBeVisible()
  await expect(refresh).toHaveText('刷新', { useInnerText: true })
})

test('一般长度的内容：有没有更新提示，每个宽度作业标题、倒计时、提交状态都完整显示（右侧先收起）', async () => {
  const typical: PageCase = {
    name: '工作区（一般内容）',
    route: `/assignment/${encodeURIComponent(TYPICAL_ID)}/assignment-01`,
    heading: '牛顿定律实验报告',
    items: ['返回看板', 'PHY1', '牛顿定律实验报告', /^还剩 \d+ 天/, '编辑中 · 3 个文件未提交', '终端', '在 Finder 中打开', '刷新']
  }
  await open(typical)
  const banner = page.getByRole('banner')
  // 倒计时是两位数的小时（最宽的情况，见 beforeAll）
  await expect(banner.getByText(/^还剩 3 天 2[23] 小时/)).toBeVisible()
  const finder = banner.getByText('在 Finder 中打开', { exact: true })
  const last = banner.getByText(/^上次刷新 \d\d:\d\d$/)
  for (const update of [{ status: 'ready', version: '0.2.17', notes: null }, { status: 'up-to-date' }]) {
    await sendUpdate(update)
    await expect(page.getByRole('banner').getByRole('button', { name: /^新版本 / })).toHaveCount(update.status === 'ready' ? 1 : 0)
    for (const w of WIDTHS) {
      await resize(w)
      const what = `一般内容 · ${update.status} · ${w}px`
      await checkHeader(what, typical.items)
      const truncated = await page
        .getByRole('banner')
        .locator('h1, span')
        .evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent))
      expect(truncated, `${what}：被截短了`).toEqual([])
      // 「上次刷新」比按钮的文字先收起
      if (await finder.isHidden()) expect(await last.isHidden(), `${what}：按钮只剩图标了，「上次刷新」还在`).toBe(true)
    }
  }
})

test('下载好了、有课冲突（「1 门课需要处理」）：每个页面和冲突页、每个宽度，顶栏都不重叠', async () => {
  // 第二门课：自己提交了一个修改，老师改了同一行 → 刷新时冲突
  writeFileSync(join(otherPath, 'assignment-01', 'README.md'), '# 作业 1\n\n我改了这一行\n')
  await git(otherPath, ['commit', '-am', 'my change'], { GIT_AUTHOR_NAME: 'Test Student', GIT_AUTHOR_EMAIL: 'student@example.com' })
  await otherFixture.teacherCommit({ 'assignment-01/README.md': '# 作业 1\n\n老师改了这一行\n' }, 'Teacher edits')
  await resize(1280)
  await open(PAGES[1])
  const banner = page.getByRole('banner')
  await banner.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(banner.getByRole('button', { name: '1 门课需要处理' })).toBeVisible({ timeout: 60_000 })
  await noToasts()
  await sendUpdate({ status: 'ready', version: '0.2.17', notes: null })
  await expect(banner.getByRole('button', { name: '新版本 0.2.17 重启以更新' })).toBeVisible()
  const problems = [/^新版本 \d/, '1 门课需要处理', '刷新']
  const conflictPage = { name: '冲突页', route: `/conflicts/${encodeURIComponent(OTHER_ID)}`, heading: '解决冲突', items: ['返回', '解决冲突', OTHER_CODE, ...problems] }
  await checkAll('有课冲突', [...PAGES.map((p) => ({ ...p, items: [...p.items.filter((i) => !RIGHT.includes(i)), ...problems] })), conflictPage])
  // 最挤（更新提示 +「1 门课需要处理」+「?」）：一般长度的内容在最小宽度以上都完整显示（右侧先收起）；
  // 最小宽度 1024 时右边已经全是图标，倒计时后面的日期本来（加「?」之前）就截短，悬停看完整的
  const typical: PageCase = {
    name: '工作区（一般内容）',
    route: `/assignment/${encodeURIComponent(TYPICAL_ID)}/assignment-01`,
    heading: '牛顿定律实验报告',
    items: ['返回看板', 'PHY1', '牛顿定律实验报告', /^还剩 \d+ 天/, '编辑中 · 3 个文件未提交', '终端', '在 Finder 中打开', ...problems]
  }
  await open(typical)
  for (const w of WIDTHS.filter((x) => x > MIN_WIDTH)) {
    await resize(w)
    const what = `一般内容 · 有课冲突 · ${w}px`
    await checkHeader(what, typical.items)
    const truncated = await banner.locator('h1, span').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent))
    expect(truncated, `${what}：被截短了`).toEqual([])
  }
  // 冲突页最窄：课程代号很长、课程名就是代号，截短成省略号，悬停看完整的代号
  await open(conflictPage)
  await resize(MIN_WIDTH)
  const tag = banner.getByText(OTHER_CODE, { exact: true })
  await expect(tag).toHaveAttribute('title', OTHER_CODE)
  expect(await tag.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'), '冲突页的课程代号没有截短').toBe(true)
  // 点了会马上重启：悬停提示要说清楚
  await expect(banner.getByRole('button', { name: '新版本 0.2.17 重启以更新' })).toHaveAttribute('title', '新版本 0.2.17 已下载好，点击立即重启并更新')
  // 最窄时「N 门课需要处理」只留数字，点开照样是刷新结果
  await open(PAGES[0])
  await resize(MIN_WIDTH)
  await expect(banner.getByText('门课需要处理', { exact: true })).toBeHidden()
  await expect(banner.getByRole('button', { name: '1 门课需要处理' })).toHaveAttribute('title', /^1 门课需要处理/)
  await shots('narrow-conflict')
  await banner.getByRole('button', { name: '1 门课需要处理' }).click()
  await expect(page.getByRole('dialog', { name: '刷新结果' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: '刷新结果' })).toHaveCount(0)
})

test('刷新中（「正在同步 1/2 门课」）：工作区每个宽度顶栏都不重叠', async () => {
  // 模拟刷新进行中的状态（同 refresh-state 事件）
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send('app-event', { type: 'refresh-state', state: { running: true, progress: { done: 1, total: 2 }, lastAt: new Date().toISOString() } })
  })
  await open(PAGES[0])
  const banner = page.getByRole('banner')
  await expect(banner.getByRole('button', { name: '刷新中' })).toBeVisible()
  for (const w of WIDTHS) {
    await resize(w)
    await checkHeader(`刷新中 · 工作区 ${w}px`, ['返回看板', TITLE, '终端', '在 Finder 中打开', '刷新中'])
    await checkTitleRoom(`刷新中 · ${w}px`)
    await checkStatusCount(`刷新中 · ${w}px`)
  }
  // 最窄时「正在同步」看不见了，读屏照样能读到进度；悬停刷新按钮也看得到
  await resize(MIN_WIDTH)
  await expect(banner.getByRole('status')).toHaveText('正在同步 1/2 门课')
  await expect(banner.getByText('正在同步 1/2 门课')).toHaveCSS('position', 'absolute')
  await expect(banner.getByRole('button', { name: '刷新中' })).toHaveAttribute('title', '正在同步 1/2 门课')
})
