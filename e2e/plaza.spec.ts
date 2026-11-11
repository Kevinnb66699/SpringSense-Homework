// 作业广场（#40，离线）：GitHub 接口由本地桩扮演（SPRINGSENSE_GITHUB_API_BASE + SPRINGSENSE_PLAZA_REPO），按 Token 认人。
// 还没开放（仓库 404）→ 开放后没 Token 只读：按科目看、看讨论、拉取（不拉第二份）、看板上有它（编辑时说只改自己的）→ 连上 Token：添加作业时同时发布、
// 已有的作业从「…」发布、删掉自己发布的再重新发布、评论、提出异议 → 换成发布的人：通过异议，拉取的那份跟着改（「已按作业广场更新」）
// → 换成管理员：拒绝别人的异议、删除，别处删掉的刷新后拿掉 → 删除评论（#47：自己的、撤回异议、管理员删别人的，读接口晚几秒也不冒出来）
// → 减少动态效果时过渡是 0。头像（github.com）一律不让加载。
// 应用和测试都按洛杉矶时间跑（#44）：作业广场上每周的作业是北京时间，拉取的卡片写「（北京）」、按北京时间截止；在洛杉矶发布每周的作业换成北京时间。
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { localScheduleLabel, nextDeadline, scheduleLabel, WEEKDAY_NAMES, type ManualSchedule } from '../src/shared/manualAssignments'
import { manualSchedule, parseItemBlock, plazaIssueTitle, plazaItemBody, plazaObjectionBody, plazaSchedule, type PlazaBlock } from '../src/shared/plaza'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

const REPO = 'e2e-owner/plaza'
const TOKENS: Record<string, string> = { 'ghp_e2e_student': 'e2e-student', 'ghp_e2e_alice': 'alice', 'ghp_e2e_admin': 'e2e-owner' }
const ADMINS = ['e2e-owner']

test.describe.configure({ mode: 'serial' })

interface Comment {
  id: number
  user: { login: string }
  author_association: string
  created_at: string
  body: string
}
interface Issue {
  number: number
  title: string
  body: string
  user: { login: string }
  state: 'open' | 'closed'
  labels: string[]
  created_at: string
  comments: Comment[]
}

/** exists：仓库在不在；lagDeletes：删掉的评论读接口还读得到（GitHub 晚几秒跟上） */
const stub = { exists: false, lagDeletes: false }
const issues: Issue[] = []
const calls: { method: string; path: string; who: string | null; status: number }[] = []
let nextComment = 5000
/** lagDeletes 时删掉了、读接口还读得到的评论 */
const ghosts: { issue: number; comment: Comment }[] = []
let server: Server
let base = ''

const view = (i: Issue): unknown => ({ number: i.number, title: i.title, body: i.body, user: i.user, state: i.state, labels: i.labels, created_at: i.created_at, comments: i.comments.length })
const assoc = (login: string): string => (login === 'e2e-owner' ? 'OWNER' : ADMINS.includes(login) ? 'COLLABORATOR' : 'NONE')

async function startStub(): Promise<string> {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://stub')
    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? null
    const who = token ? (TOKENS[token] ?? 'bad') : null
    const call = { method: req.method ?? '', path: url.pathname + url.search, who, status: 0 }
    calls.push(call)
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const send = (status: number, data?: unknown): void => {
        const text = JSON.stringify(data ?? {})
        if (status === 200 && req.method === 'GET') {
          const tag = `"${createHash('sha1').update(text).digest('hex')}"`
          res.setHeader('etag', tag)
          if (req.headers['if-none-match'] === tag) status = 304
        }
        call.status = status
        res.statusCode = status
        res.setHeader('content-type', 'application/json')
        res.end(status === 304 ? undefined : text)
      }
      const p = url.pathname
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
      if (who === 'bad') return send(401, { message: 'Bad credentials' })
      if (!p.startsWith(`/repos/${REPO}`) || !stub.exists) return send(404, { message: 'Not Found' })
      if (p === `/repos/${REPO}`) return send(200, { full_name: REPO, ...(who ? { permissions: { push: ADMINS.includes(who) } } : {}) })
      if (p === `/repos/${REPO}/issues` && req.method === 'GET') {
        const page = Number(url.searchParams.get('page'))
        return send(200, [...issues].reverse().filter((i) => i.state === 'open').slice((page - 1) * 100, page * 100).map(view))
      }
      if (p === `/repos/${REPO}/issues` && req.method === 'POST') {
        if (!who) return send(401, {})
        const issue: Issue = {
          number: issues.length + 1,
          title: String(body.title),
          body: String(body.body),
          user: { login: who },
          state: 'open',
          // 没有 push 权限的人设的标签 GitHub 不要
          labels: ADMINS.includes(who) ? (body.labels as string[]) : [],
          created_at: new Date().toISOString(),
          comments: []
        }
        issues.push(issue)
        return send(201, view(issue))
      }
      // 删除评论：发表的人或管理员（204，没有内容）
      const del = /^\/repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/.exec(p)
      if (del && req.method === 'DELETE') {
        const owner = issues.find((i) => i.comments.some((c) => c.id === Number(del[1])))
        const c = owner?.comments.find((x) => x.id === Number(del[1]))
        if (!who) return send(401, {})
        if (!owner || !c) return send(404, { message: 'Not Found' })
        if (who !== c.user.login && !ADMINS.includes(who)) return send(403, { message: 'Must have admin rights to Repository.' })
        owner.comments = owner.comments.filter((x) => x !== c)
        if (stub.lagDeletes) ghosts.push({ issue: owner.number, comment: c })
        call.status = 204
        res.statusCode = 204
        return res.end()
      }
      const m = /^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)(\/comments)?$/.exec(p)
      const issue = m ? issues.find((i) => i.number === Number(m[1])) : undefined
      if (!m || !issue) return send(404, { message: 'Not Found' })
      if (!m[2] && req.method === 'GET') return send(200, view(issue))
      if (!m[2] && req.method === 'PATCH') {
        if (!who || (who !== issue.user.login && !ADMINS.includes(who))) return send(403, { message: 'Must have admin rights to Repository.' })
        Object.assign(issue, body)
        return send(200, view(issue))
      }
      if (m[2] && req.method === 'GET') {
        const lagging = ghosts.filter((g) => g.issue === issue.number).map((g) => g.comment)
        return send(200, Number(url.searchParams.get('page')) === 1 ? [...issue.comments, ...lagging].sort((a, b) => a.id - b.id) : [])
      }
      if (m[2] && req.method === 'POST') {
        if (!who) return send(401, {})
        const c: Comment = { id: nextComment++, user: { login: who }, author_association: assoc(who), created_at: new Date().toISOString(), body: String(body.body) }
        issue.comments.push(c)
        return send(201, c)
      }
      return send(404, { message: 'Not Found' })
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

/** 别人（在别的电脑上）发布的一条 */
function seed(login: string, block: PlazaBlock, comments: Omit<Comment, 'id' | 'author_association' | 'created_at'>[] = []): Issue {
  const issue: Issue = {
    number: issues.length + 1,
    title: plazaIssueTitle(block),
    body: plazaItemBody(block),
    user: { login },
    state: 'open',
    labels: [],
    created_at: '2026-11-01T08:00:00Z',
    comments: comments.map((c) => ({ ...c, id: nextComment++, author_association: assoc(c.user.login), created_at: '2026-11-02T08:00:00Z' }))
  }
  issues.push(issue)
  return issue
}

let root = ''
let userData = ''
let launched: LaunchedApp
let page: Page
const shot = (name: string): Promise<Buffer> => page.screenshot({ path: `test-results/plaza-${name}.png` })

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** 看板上的手动作业卡片 */
const card = (title: string): ReturnType<Page['getByRole']> => page.getByRole('article', { name: new RegExp(`^${esc(title)}（手动添加的作业 · `) })
/** 作业广场列表里的一条 */
const row = (title: string): ReturnType<Page['getByRole']> => page.getByRole('region', { name: '作业广场的作业' }).getByRole('article', { name: title, exact: true })
const detail = (): ReturnType<Page['getByRole']> => page.getByRole('region', { name: '作业详情' })
const thread = (): ReturnType<Page['getByRole']> => detail().getByRole('list', { name: '讨论' })
const chip = (name: string | RegExp): ReturnType<Page['getByRole']> => page.getByRole('group', { name: '按科目筛选' }).getByRole('button', { name })

/** 用这个账号（null = 没有 Token）重新启动应用：配置写在 config.json 里（测试里明文保存） */
async function relaunch(login: 'e2e-student' | 'alice' | 'e2e-owner' | null): Promise<void> {
  await launched?.app.close()
  const ctx = testContext(root)
  const token = Object.keys(TOKENS).find((t) => TOKENS[t] === login)
  ctx.config.update((c) => {
    c.github = token ? { tokenEnc: ctx.secrets.encrypt(token), tokenSource: 'manual', login, scopes: ['public_repo'] } : { tokenEnc: null, tokenSource: null, login: null, scopes: [] }
  })
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: base, SPRINGSENSE_PLAZA_REPO: REPO, TZ: ZONE } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  // 头像（github.com）不让加载：离线，显示首字母
  await launched.app.context().route(/^https:\/\/(github\.com|avatars\.githubusercontent\.com)\//, (route) => route.abort('internetdisconnected'))
  await expect(page.getByText('assignment-01').first()).toBeVisible()
}

/** 应用和这里的时间计算都按这个时区（洛杉矶：和北京差 15 / 16 个小时，有夏令时） */
const ZONE = 'America/Los_Angeles'
let prevTz: string | undefined
/** 作业广场上的「每周四 21:00」（北京时间） */
const WEEKLY_THU = { kind: 'weekly' as const, weekdays: [4], time: '21:00' }
const pad = (n: number): string => String(n).padStart(2, '0')
/** 看板卡片上的截止时间（本机时间，同 ui/format 的 formatDeadline）：「11月12日 周四 05:00 截止」/「今天 05:00 截止」 */
const localDue = (d: Date): string => {
  const now = new Date()
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (d.toDateString() === now.toDateString()) return `今天 ${hm} 截止`
  return `${d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}年`}${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAY_NAMES[d.getDay()]} ${hm} 截止`
}
/** 卡片上的「北京 11/12 21:00」 */
const beijingDue = (d: Date): string => {
  const b = new Date(d.getTime() + 8 * 3600e3)
  return `北京 ${b.getUTCMonth() + 1}/${b.getUTCDate()} ${pad(b.getUTCHours())}:${pad(b.getUTCMinutes())}`
}
const ALICE_ITEM: PlazaBlock = { course: '2026-TEST', title: '第 3 章习题', note: '课本 P45 第 1–10 题\n写在作业本上拍照交', schedule: WEEKLY_THU, updatedAt: '2026-11-01T08:00:00.000Z' }
const CAROL_ITEM: PlazaBlock = { course: '2026-CSF', title: 'CSF 小测复习', note: '', schedule: { kind: 'once', deadline: '2099-01-05T13:00:00.000Z' }, updatedAt: '2026-11-01T09:00:00.000Z' }

test.beforeAll(async () => {
  // 这里的时间计算（本机时间）也按洛杉矶；跑完换回来（同一个 worker 接着跑别的测试文件）
  prevTz = process.env.TZ
  process.env.TZ = ZONE
  // 同一个 worker 再跑一遍（--repeat-each）时从头开始
  stub.exists = false
  stub.lagDeletes = false
  ghosts.length = 0
  issues.length = 0
  calls.length = 0
  root = makeTempDir('plaza-e2e-')
  base = await startStub()
  const ctx = testContext(root)
  userData = ctx.paths.userData
  await cloneFixtureCourse(ctx, await createCourseFixture(root))
  seed('alice', ALICE_ITEM, [{ user: { login: 'bob' }, body: '第 5 题是什么意思？' }])
  seed('carol', CAROL_ITEM, [{ user: { login: 'dave' }, body: plazaObjectionBody(CAROL_ITEM, { ...CAROL_ITEM, title: 'CSF 小测复习（第 1–4 章）' }, '老师说只考前四章') }])
})

test.afterAll(async () => {
  await launched?.app.close()
  server?.close()
  removeDir(root)
  if (prevTz === undefined) delete process.env.TZ
  else process.env.TZ = prevTz
})

test('还没开放：仓库不存在时说「作业广场还没开放」，开放后再看看就有了', async () => {
  await relaunch(null)
  await nav(page, '作业广场').click()
  await expect(page.getByRole('banner').getByRole('heading', { name: '作业广场' })).toBeVisible()
  await expect(page.getByText('作业广场还没开放')).toBeVisible()
  await expect(page.getByText(`GitHub 仓库 ${REPO}`, { exact: false })).toBeVisible()
  await shot('01-closed')
  stub.exists = true
  await page.getByRole('button', { name: '再看看' }).click()
  await expect(row('第 3 章习题')).toBeVisible()
  await expect(row('CSF 小测复习')).toBeVisible()
})

test('没有 Token：按科目看、看讨论、拉取（不拉第二份）；不能评论、提出异议，说怎么连接', async () => {
  // 只读的提示，带「去设置」
  const hint = page.getByRole('note').filter({ hasText: '在设置里连接 GitHub Token 后才能发布、评论和提出异议' }).first()
  await expect(hint).toBeVisible()
  // 按科目：自己的课（TEST）在前；作业广场上别的科目（CSF）也有一个
  await expect(chip(/^全部 2$/)).toHaveAttribute('aria-pressed', 'true')
  await expect(chip(/^CSF 1$/)).toBeVisible()
  await chip(/^TEST 1$/).click()
  await expect(row('第 3 章习题')).toBeVisible()
  await expect(row('CSF 小测复习')).toHaveCount(0)
  await chip(/^全部/).click()
  await expect(row('CSF 小测复习')).toBeVisible()
  await expect(row('CSF 小测复习').getByText(/^截止 /)).toBeVisible()
  // 每周的写北京时间
  await expect(row('第 3 章习题').getByText('每周四 21:00（北京时间）')).toBeVisible()
  await expect(row('第 3 章习题').getByLabel('1 条讨论')).toBeVisible()

  // 详情：说明（纯文本）、讨论；评论框换成提示
  await row('第 3 章习题').getByRole('button', { name: '第 3 章习题' }).click()
  await expect(detail().getByRole('heading', { name: '第 3 章习题' })).toBeVisible()
  await expect(detail().getByText('课本 P45 第 1–10 题')).toBeVisible()
  await expect(detail().getByText('alice 发布于')).toBeVisible()
  // 在洛杉矶：写在这台电脑上是几点（北京周四 21:00 = 洛杉矶周四 05:00，夏令时 06:00）
  const thuLocal = localScheduleLabel(manualSchedule(WEEKLY_THU), new Date())!
  expect(thuLocal).toMatch(/^每周四 0[56]:00$/)
  await expect(detail().getByText(`作业广场上每周的时间是北京时间，在这台电脑上是${thuLocal}。`)).toBeVisible()
  await expect(thread().getByText('第 5 题是什么意思？')).toBeVisible()
  await expect(detail().getByLabel('写评论')).toHaveCount(0)
  await expect(detail().getByRole('note').getByRole('button', { name: '去设置' })).toBeVisible()
  await expect(detail().getByRole('button', { name: '提出异议' })).toBeDisabled()
  await shot('02-readonly')

  // 拉取：看板上多一个连着它的作业；按钮变成「已拉取」，列表里有「已拉取」
  await detail().getByRole('button', { name: '拉取到我的看板' }).click()
  await expect(page.getByText('已把「第 3 章习题」拉取到作业看板')).toBeVisible()
  await expect(detail().getByRole('button', { name: '已拉取到看板' })).toBeDisabled()
  await expect(row('第 3 章习题').getByText('已拉取')).toBeVisible()
  // 没有 Token 时只读：一个写请求都没有，也没带 Token
  expect(calls.every((c) => c.method === 'GET' && c.who === null)).toBe(true)
  // 没有单独的「刷新广场」：顶栏的「刷新」也重新读作业广场（ETag 没变时回 304）
  await expect(page.getByRole('button', { name: '刷新广场' })).toHaveCount(0)
  await page.getByRole('banner').getByRole('button', { name: '刷新', exact: true }).click()
  await expect.poll(() => calls.some((c) => c.status === 304)).toBe(true)

  await nav(page, '作业看板').click()
  const pulled = card('第 3 章习题')
  await expect(pulled).toBeVisible()
  // 拉取的按北京时间：标签写「（北京）」，截止时间是北京时间下一个周四 21:00（卡片上写本机时间和「北京 …」）
  await expect(pulled.getByText('每周四 21:00（北京）', { exact: true })).toBeVisible()
  const due = nextDeadline(manualSchedule(WEEKLY_THU), new Date())!
  await expect(pulled.getByText(localDue(due), { exact: true })).toBeVisible()
  await expect(pulled.getByText(beijingDue(due), { exact: true })).toBeVisible()
  expect(beijingDue(due)).toMatch(/ 21:00$/)
  await shot('02b-pulled-card-la')
  await expect(pulled.getByText('TEST', { exact: true })).toBeVisible()
  // 编辑连着作业广场的作业：说这里改的只在自己的看板上，能直接去作业广场
  await pulled.getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '编辑' }).click()
  const edit = page.getByRole('dialog', { name: '编辑作业' })
  await expect(edit.getByRole('note')).toContainText('这个作业和作业广场连着：这里改的只在你的看板上')
  // 按北京时间算的：时间后面写「北京」，下面写在这台电脑上是几点（保存后照样按北京时间）
  await expect(edit.getByLabel('每周截止的时刻（北京时间）')).toHaveValue('21:00')
  await expect(edit.getByText(`这个作业按北京时间算（作业广场上的时间），在这台电脑上是${thuLocal}。`)).toBeVisible()
  await expect(page.locator('.ant-modal[class*="-appear"], .ant-modal[class*="-enter"]')).toHaveCount(0)
  await shot('02c-edit-beijing')
  await edit.getByRole('button', { name: '去作业广场' }).click()
  await expect(detail().getByRole('heading', { name: '第 3 章习题' })).toBeVisible()
  await nav(page, '作业看板').click()
  await pulled.getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '在作业广场查看' }).click()
  await expect(detail().getByRole('heading', { name: '第 3 章习题' })).toBeVisible()
  await expect(detail().getByRole('button', { name: '已拉取到看板' })).toBeVisible()
})

test('连上 Token：添加作业时同时发布、已有的作业从「…」发布；评论；提出异议（不能自己处理）', async () => {
  await relaunch('e2e-student')
  // ---- 添加作业：不属于任何课也能勾「同时发布到作业广场」，这时要填一个科目名；选了课就不用填 ----
  const day = (new Date().getDay() + 2) % 7
  await page.getByRole('button', { name: '添加作业' }).click()
  const dialog = page.getByRole('dialog', { name: '添加作业' })
  await dialog.getByLabel('作业名称').fill('课本 P23 习题')
  const publishBox = dialog.getByRole('checkbox', { name: '同时发布到作业广场' })
  await publishBox.check()
  const subjectField = dialog.getByRole('combobox', { name: '科目名' })
  await expect(subjectField).toBeVisible()
  await expect(dialog.getByText(/没有课程库的科目（语文、体育……）填一个科目名/)).toBeVisible()
  await dialog.getByRole('combobox', { name: '属于哪门课' }).click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '2026-TEST' }).click()
  await expect(subjectField).toBeHidden()
  await expect(publishBox).toBeChecked()
  await dialog.getByRole('group', { name: '每周哪几天截止' }).getByRole('button', { name: WEEKDAY_NAMES[day].slice(1), exact: true }).click()
  await shot('03-add-publish')
  await dialog.getByRole('button', { name: '添加' }).click()
  await expect(page.getByText('已把「课本 P23 习题」发布到作业广场')).toBeVisible()
  const published = issues.find((i) => i.title === '[2026-TEST] 课本 P23 习题')!
  expect(published.user.login).toBe('e2e-student')
  // 在洛杉矶添加的「每周 X 21:00」：作业广场上换成北京时间（第二天 13:00，夏令时 12:00）
  const added: ManualSchedule = { kind: 'weekly', weekdays: [day], time: '21:00' }
  const bj = plazaSchedule(added, new Date())
  expect(bj).toEqual({ kind: 'weekly', weekdays: [(day + 1) % 7], time: expect.stringMatching(/^1[23]:00$/) })
  expect(parseItemBlock(published.body)).toMatchObject({ course: '2026-TEST', title: '课本 P23 习题', schedule: bj })
  expect(published.body).toContain(`**截止**：${scheduleLabel(bj)}（北京时间）`)
  // 看板上的这份也换成按北京时间算（同一个时刻截止）
  await expect(card('课本 P23 习题').getByText(`${scheduleLabel(bj)}（北京）`, { exact: true })).toBeVisible()
  const addedDue = nextDeadline(added, new Date())!
  await expect(card('课本 P23 习题').getByText(localDue(addedDue), { exact: true })).toBeVisible()

  // ---- 已有的作业：「…」→ 发布到作业广场（先确认）----
  await page.getByRole('button', { name: '添加作业' }).click()
  const d2 = page.getByRole('dialog', { name: '添加作业' })
  await d2.getByLabel('作业名称').fill('实验报告')
  await d2.getByRole('combobox', { name: '属于哪门课' }).click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '2026-TEST' }).click()
  await d2.getByRole('radio', { name: '一次性' }).click()
  await d2.getByRole('button', { name: '添加' }).click()
  await expect(page.getByText('已添加「实验报告」')).toBeVisible()
  expect(issues.some((i) => i.title.endsWith('实验报告'))).toBe(false)
  await card('实验报告').getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '发布到作业广场' }).click()
  await page.getByRole('dialog').filter({ hasText: '发布到作业广场？' }).getByRole('button', { name: '发布', exact: true }).click()
  await expect(page.getByText('已把「实验报告」发布到作业广场')).toBeVisible()
  // 发布过的「…」里换成「在作业广场查看」
  await card('实验报告').getByRole('button', { name: '更多操作' }).click()
  await expect(page.getByRole('menuitem', { name: '在作业广场查看' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '发布到作业广场' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // ---- 没选课的作业：「…」里也有「发布到作业广场」，先选一门课（只设上课程，不建文件夹）再发布 ----
  await page.getByRole('button', { name: '添加作业' }).click()
  const d3 = page.getByRole('dialog', { name: '添加作业' })
  await d3.getByLabel('作业名称').fill('课堂小测订正')
  await d3.getByRole('radio', { name: '一次性' }).click()
  await d3.getByRole('button', { name: '添加' }).click()
  await expect(page.getByText('已添加「课堂小测订正」')).toBeVisible()
  await card('课堂小测订正').getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '发布到作业广场' }).click()
  const pick = page.getByRole('dialog', { name: '发布到作业广场' })
  await expect(pick).toContainText('还没选是哪个科目')
  await expect(pick).toContainText('不会在作业库里建文件夹')
  // 只有一门能选的课：已经选好
  await expect(pick.getByRole('combobox', { name: '属于哪门课' })).toBeVisible()
  // 弹窗放完出现的动画再截图（给人看的）
  await expect(page.locator('.ant-modal[class*="-appear"], .ant-modal[class*="-enter"]')).toHaveCount(0)
  await shot('03b-publish-pick-course')
  await pick.getByRole('button', { name: '发布', exact: true }).click()
  await expect(page.getByText('已把「课堂小测订正」发布到作业广场')).toBeVisible()
  await expect(pick).toHaveCount(0)
  const fromNoCourse = issues.find((i) => i.title === '[2026-TEST] 课堂小测订正')!
  expect(parseItemBlock(fromNoCourse.body)).toMatchObject({ course: '2026-TEST', title: '课堂小测订正' })
  // 本地这份设上了课程、连着作业广场，没有建文件夹
  const savedItems = (): { title: string; courseId: string | null; folder?: { created: boolean }; plaza?: unknown }[] =>
    (JSON.parse(readFileSync(join(userData, 'manual-assignments.json'), 'utf8')) as { items: ReturnType<typeof savedItems> }).items
  const saved = savedItems().find((m) => m.title === '课堂小测订正')!
  expect(saved.courseId).toBe('student__2026-TEST')
  expect(saved.plaza).toBeTruthy()
  expect(saved.folder?.created ?? false).toBe(false)

  // ---- 没有课程库的科目（语文）：选「其他科目」填科目名再发布；本地这份还是不属于任何课 ----
  await page.getByRole('button', { name: '添加作业' }).click()
  const d4 = page.getByRole('dialog', { name: '添加作业' })
  await d4.getByLabel('作业名称').fill('语文作文')
  await d4.getByRole('radio', { name: '一次性' }).click()
  await d4.getByRole('button', { name: '添加' }).click()
  await expect(page.getByText('已添加「语文作文」')).toBeVisible()
  await card('语文作文').getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '发布到作业广场' }).click()
  const pick2 = page.getByRole('dialog', { name: '发布到作业广场' })
  await pick2.getByText('其他科目', { exact: true }).click()
  // 科目名不对时「发布」点不了
  await pick2.getByRole('combobox', { name: '科目名' }).fill('[语文]')
  await expect(pick2.getByRole('button', { name: '发布', exact: true })).toBeDisabled()
  await pick2.getByRole('combobox', { name: '科目名' }).fill('语文')
  await expect(page.locator('.ant-modal[class*="-appear"], .ant-modal[class*="-enter"]')).toHaveCount(0)
  await shot('03c-publish-subject')
  await pick2.getByRole('button', { name: '发布', exact: true }).click()
  await expect(page.getByText('已把「语文作文」发布到作业广场')).toBeVisible()
  const chinese = issues.find((i) => i.title === '[语文] 语文作文')!
  expect(parseItemBlock(chinese.body)).toMatchObject({ course: '语文', title: '语文作文' })
  expect(savedItems().find((m) => m.title === '语文作文')).toMatchObject({ courseId: null, plaza: { number: chinese.number } })

  // ---- 作业广场：自己发布的算已拉取 ----
  await nav(page, '作业广场').click()
  await expect(row('课本 P23 习题').getByText('已拉取')).toBeVisible()
  await expect(row('课本 P23 习题').getByText('e2e-student')).toBeVisible()
  await expect(page.getByRole('note').filter({ hasText: '连接 GitHub Token' })).toHaveCount(0)
  // 自己填的科目（语文）也有一个筛选
  await chip(/^语文 1$/).click()
  await expect(row('语文作文')).toBeVisible()
  await expect(row('课本 P23 习题')).toHaveCount(0)
  await chip(/^全部/).click()

  // ---- 自己发布的删掉：看板上的那份还在、不再连着，能重新发布 ----
  await row('实验报告').getByRole('button', { name: '实验报告' }).click()
  await detail().getByRole('button', { name: '删除', exact: true }).click()
  await page.getByRole('dialog').filter({ hasText: '从作业广场删掉这条作业？' }).getByRole('button', { name: '删除', exact: true }).click()
  await expect(row('实验报告')).toHaveCount(0)
  await nav(page, '作业看板').click()
  await card('实验报告').getByRole('button', { name: '更多操作' }).click()
  await expect(page.getByRole('menuitem', { name: '在作业广场查看' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: '发布到作业广场' }).click()
  await page.getByRole('dialog').filter({ hasText: '发布到作业广场？' }).getByRole('button', { name: '发布', exact: true }).click()
  await expect.poll(() => issues.filter((i) => i.title === '[2026-TEST] 实验报告').map((i) => i.state)).toEqual(['closed', 'open'])
  await card('实验报告').getByRole('button', { name: '更多操作' }).click()
  await expect(page.getByRole('menuitem', { name: '在作业广场查看' })).toBeVisible()
  await page.keyboard.press('Escape')
  await nav(page, '作业广场').click()
  await expect(row('实验报告')).toBeVisible()

  // ---- 评论 ----
  await row('第 3 章习题').getByRole('button', { name: '第 3 章习题' }).click()
  await detail().getByLabel('写评论').fill('我也不太懂第 5 题')
  await detail().getByRole('button', { name: '发表评论' }).click()
  await expect(thread().getByRole('listitem', { name: 'e2e-student 的评论' }).getByText('我也不太懂第 5 题')).toBeVisible()
  await expect(detail().getByLabel('写评论')).toHaveValue('')

  // ---- 提出异议：表单里先填好现在的；改了什么、理由 ----
  await detail().getByRole('button', { name: '提出异议' }).click()
  const form = page.getByRole('dialog', { name: '提出异议' })
  await expect(form.getByLabel('作业名称')).toHaveValue('第 3 章习题')
  await expect(form.getByRole('button', { name: '提出异议' })).toBeDisabled()
  await form.getByLabel('作业名称').fill('第 3 章习题（1–12 题）')
  await expect(form.getByText('改了：名称。写上理由就能提出了。')).toBeVisible()
  await form.getByLabel('理由').fill('老师课上说加了两题')
  await shot('04-objection-form')
  await form.getByRole('button', { name: '提出异议' }).click()
  await expect(form).toHaveCount(0)
  const objection = thread().getByRole('listitem', { name: 'e2e-student 的异议' })
  await expect(objection.getByText('待处理')).toBeVisible()
  await expect(objection.getByLabel('原来：第 3 章习题')).toBeVisible()
  await expect(objection.getByLabel('改为：第 3 章习题（1–12 题）')).toBeVisible()
  await expect(objection.getByText('理由：老师课上说加了两题')).toBeVisible()
  // 不是发布的人也不是管理员：没有「通过」「拒绝」
  await expect(objection.getByRole('button', { name: /通过|拒绝/ })).toHaveCount(0)
  await expect(detail().getByText('有 1 条异议还没处理，等发布的人或管理员处理。')).toBeVisible()
  await expect(detail().getByRole('button', { name: '修改' })).toHaveCount(0)
})

test('发布的人通过异议：作业广场上的这条改了，拉取的那份跟着改（完成记录照旧，有「已按作业广场更新」）', async () => {
  // 先在看板上完成拉取的那份的这一期
  await nav(page, '作业看板').click()
  await card('第 3 章习题').getByRole('button', { name: /^完成「第 3 章习题」/ }).click()
  await expect(page.getByText('「第 3 章习题」这一期已完成')).toBeVisible()

  await relaunch('alice')
  await nav(page, '作业广场').click()
  await row('第 3 章习题').getByRole('button', { name: '第 3 章习题' }).click()
  const objection = thread().getByRole('listitem', { name: 'e2e-student 的异议' })
  await expect(detail().getByText(/有 1 条异议还没处理：看看下面的「原来 → 改为」/)).toBeVisible()
  await expect(detail().getByRole('button', { name: '修改' })).toBeVisible()
  await expect(detail().getByRole('button', { name: '删除', exact: true })).toBeVisible()
  await shot('05-author')
  await objection.getByRole('button', { name: '通过 e2e-student 的异议' }).click()
  await expect(page.getByText('已通过，作业广场上的这条已经按异议改好了')).toBeVisible()
  await expect(detail().getByRole('heading', { name: '第 3 章习题（1–12 题）' })).toBeVisible()
  await expect(objection.getByText('已通过 · alice')).toBeVisible()
  await expect(objection.getByRole('button', { name: /通过|拒绝/ })).toHaveCount(0)
  await expect(thread().getByText(/^alice 通过了 e2e-student 的异议/)).toBeVisible()
  await expect(detail().getByText(/条异议还没处理/)).toHaveCount(0)
  expect(parseItemBlock(issues[0].body)?.title).toBe('第 3 章习题（1–12 题）')
  expect(issues[0].title).toBe('[2026-TEST] 第 3 章习题（1–12 题）')
  await expect(row('第 3 章习题（1–12 题）')).toBeVisible()

  // 看板上拉取的那份：名字改了，这一期还是完成的（在历史里），卡片上有「已按作业广场更新」
  await nav(page, '作业看板').click()
  await page.getByRole('radio', { name: /^历史作业/ }).click()
  const followed = card('第 3 章习题（1–12 题）')
  await expect(followed.getByText(/^已完成 · /)).toBeVisible()
  await expect(followed.getByText('已按作业广场更新')).toBeVisible()
  await shot('06-followed')
  await page.getByRole('radio', { name: /^进行中/ }).click()
})

test('管理员：处理别人的异议（拒绝）、删除别人发布的；删掉后不在列表里', async () => {
  await relaunch('e2e-owner')
  await nav(page, '作业广场').click()
  await row('CSF 小测复习').getByRole('button', { name: 'CSF 小测复习' }).click()
  const objection = thread().getByRole('listitem', { name: 'dave 的异议' })
  await expect(objection.getByText('待处理')).toBeVisible()
  await objection.getByRole('button', { name: '拒绝 dave 的异议' }).click()
  await expect(page.getByText('已拒绝这条异议')).toBeVisible()
  await expect(objection.getByText('没通过 · e2e-owner')).toBeVisible()
  await expect(detail().getByRole('heading', { name: 'CSF 小测复习' })).toBeVisible()
  expect(parseItemBlock(issues[1].body)?.title).toBe('CSF 小测复习')
  // 删除（先确认）
  await detail().getByRole('button', { name: '删除', exact: true }).click()
  await page.getByRole('dialog').filter({ hasText: '从作业广场删掉这条作业？' }).getByRole('button', { name: '删除', exact: true }).click()
  await expect(page.getByText('已从作业广场删掉')).toBeVisible()
  await expect(row('CSF 小测复习')).toHaveCount(0)
  await expect(page.getByText('选一条作业看看')).toBeVisible()
  expect(issues[1].state).toBe('closed')
  // 在别处删掉的（别的电脑上、GitHub 网页上）：刷新后收起、拿掉
  await expect(row('课本 P23 习题')).toBeVisible()
  issues.find((i) => i.title === '[2026-TEST] 课本 P23 习题')!.state = 'closed'
  await page.getByRole('banner').getByRole('button', { name: '刷新', exact: true }).click()
  await expect(row('课本 P23 习题')).toHaveCount(0)
  await expect(row('第 3 章习题（1–12 题）')).toBeVisible()
  // 别人发布的也能修改
  await row('第 3 章习题（1–12 题）').getByRole('button', { name: '第 3 章习题（1–12 题）' }).click()
  await expect(detail().getByRole('button', { name: '修改' })).toBeVisible()
  await shot('07-admin')
  // 深色（只截图，给人看）
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html[data-theme="dark"]')).toHaveCount(1)
  await page.screenshot({ path: 'test-results/plaza-08-dark.png', animations: 'disabled' })
  await page.emulateMedia({ colorScheme: 'light' })
})

test('删除评论（#47）：自己的评论能删、还没处理的异议能撤回，别人的和处理过的不能；管理员都能删；删掉的不会被晚几秒的读接口带回来', async () => {
  await relaunch('e2e-student')
  await nav(page, '作业广场').click()
  await row('第 3 章习题（1–12 题）').getByRole('button', { name: '第 3 章习题（1–12 题）' }).click()
  const mine = thread().getByRole('listitem', { name: 'e2e-student 的评论' })
  await expect(mine.getByText('我也不太懂第 5 题')).toBeVisible()
  await expect(mine.getByRole('button', { name: '删除 e2e-student 的评论' })).toBeVisible()
  // 别人的评论、处理过的异议、处理结果：没有「删除」
  await expect(thread().getByRole('listitem', { name: 'bob 的评论' }).getByRole('button', { name: /删除|撤回/ })).toHaveCount(0)
  await expect(thread().getByRole('listitem', { name: 'e2e-student 的异议' }).getByRole('button', { name: /删除|撤回/ })).toHaveCount(0)
  await expect(thread().getByRole('button', { name: /处理结果/ })).toHaveCount(0)

  // ---- 提出异议的表单：每周的时间写着北京时间、在这台电脑上是几点；提出后撤回 ----
  await detail().getByRole('button', { name: '提出异议' }).click()
  const form = page.getByRole('dialog', { name: '提出异议' })
  await expect(form.getByLabel('每周截止的时刻（北京时间）')).toHaveValue('21:00')
  await expect(form.getByText(`作业广场上每周的时间是北京时间，在这台电脑上是${localScheduleLabel(manualSchedule(WEEKLY_THU), new Date())}。`)).toBeVisible()
  await expect(page.locator('.ant-modal[class*="-appear"], .ant-modal[class*="-enter"]')).toHaveCount(0)
  await shot('08b-objection-form-beijing')
  await form.getByLabel('作业名称').fill('第 3 章习题（1–15 题）')
  await form.getByLabel('理由').fill('又加了三题')
  await form.getByRole('button', { name: '提出异议' }).click()
  await expect(form).toHaveCount(0)
  const pending = thread().getByRole('listitem', { name: 'e2e-student 的异议' }).filter({ hasText: '待处理' })
  await pending.getByRole('button', { name: '撤回 e2e-student 的异议' }).click()
  const withdraw = page.getByRole('dialog').filter({ hasText: '撤回这条异议？' })
  await expect(withdraw).toContainText('不能恢复')
  await expect(page.locator('.ant-modal[class*="-appear"], .ant-modal[class*="-enter"]')).toHaveCount(0)
  await shot('09-withdraw-confirm')
  await withdraw.getByRole('button', { name: '撤回', exact: true }).click()
  await expect(page.getByText('已撤回这条异议')).toBeVisible()
  await expect(pending).toHaveCount(0)
  expect(issues[0].comments.some((c) => c.body.includes('又加了三题'))).toBe(false)

  // ---- 删掉自己的评论；GitHub 的读接口晚几秒跟上（还读得到它）：刷新后也不冒出来 ----
  stub.lagDeletes = true
  await mine.getByRole('button', { name: '删除 e2e-student 的评论' }).click()
  await page.getByRole('dialog').filter({ hasText: '删除这条评论？' }).getByRole('button', { name: '删除', exact: true }).click()
  await expect(page.getByText('已删除这条评论')).toBeVisible()
  await expect(mine).toHaveCount(0)
  expect(calls.filter((c) => c.method === 'DELETE' && c.who === 'e2e-student' && c.status === 204)).toHaveLength(2)
  expect(issues[0].comments.some((c) => c.body === '我也不太懂第 5 题')).toBe(false)
  const reads = calls.filter((c) => c.method === 'GET' && c.path.includes('/issues/1/comments')).length
  await page.getByRole('banner').getByRole('button', { name: '刷新', exact: true }).click()
  await expect.poll(() => calls.filter((c) => c.method === 'GET' && c.path.includes('/issues/1/comments')).length).toBeGreaterThan(reads)
  await expect(thread().getByRole('listitem', { name: 'bob 的评论' })).toBeVisible()
  await expect(mine).toHaveCount(0)
  stub.lagDeletes = false
  ghosts.length = 0

  // ---- 删掉讨论里的最后一条：收起后写「还没有人讨论」（讨论一直挂着，不是一下子换掉） ----
  await row('语文作文').getByRole('button', { name: '语文作文' }).click()
  const empty = detail().getByText(/^还没有人讨论/)
  await expect(empty).toBeVisible()
  await detail().getByLabel('写评论').fill('要写多少字？')
  await detail().getByRole('button', { name: '发表评论' }).click()
  const only = thread().getByRole('listitem', { name: 'e2e-student 的评论' })
  await expect(only.getByText('要写多少字？')).toBeVisible()
  await expect(empty).toHaveCount(0)
  await only.getByRole('button', { name: '删除 e2e-student 的评论' }).click()
  await page.getByRole('dialog').filter({ hasText: '删除这条评论？' }).getByRole('button', { name: '删除', exact: true }).click()
  await expect(only).toHaveCount(0)
  await expect(empty).toBeVisible()
  await expect(thread().getByRole('listitem')).toHaveCount(0)
  await shot('09b-thread-empty-again')

  // ---- 管理员：别人的评论、处理结果也能删 ----
  await relaunch('e2e-owner')
  await nav(page, '作业广场').click()
  await row('第 3 章习题（1–12 题）').getByRole('button', { name: '第 3 章习题（1–12 题）' }).click()
  await expect(thread().getByRole('button', { name: '删除 alice 的处理结果' })).toBeVisible()
  // 删处理结果前说清楚：那条异议还在、只有这一条处理结果，删掉后它变回待处理（这里先不删）
  await thread().getByRole('button', { name: '删除 alice 的处理结果' }).click()
  const undecide = page.getByRole('dialog').filter({ hasText: '删除这条处理结果？' })
  await expect(undecide).toContainText('删掉后那条异议会变回「待处理」')
  await undecide.getByRole('button', { name: '取消' }).click()
  await expect(undecide).toHaveCount(0)
  await expect(thread().getByRole('listitem', { name: 'e2e-student 的异议' }).getByRole('button', { name: '删除 e2e-student 的异议' })).toBeVisible()
  const bob = thread().getByRole('listitem', { name: 'bob 的评论' })
  await bob.getByRole('button', { name: '删除 bob 的评论' }).click()
  await page.getByRole('dialog').filter({ hasText: '删除这条评论？' }).getByRole('button', { name: '删除', exact: true }).click()
  await expect(page.getByText('已删除这条评论')).toBeVisible()
  await expect(bob).toHaveCount(0)
  expect(issues[0].comments.some((c) => c.user.login === 'bob')).toBe(false)
  await shot('10-admin-thread')
  // 减少动态效果：讨论里一条收起、展开的过渡是 0；平时有
  const rowReveal = thread().locator('[data-reveal]').first()
  expect(await rowReveal.evaluate((el) => getComputedStyle(el).transitionDuration)).toMatch(/^0\.2s/)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    expect(await rowReveal.evaluate((el) => getComputedStyle(el).transitionDuration)).toMatch(/^0s(, 0s)*$/)
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})

test('减少动态效果：出现、消失、淡入的时长都是 0；平时有过渡', async () => {
  await relaunch(null)
  await nav(page, '作业广场').click()
  const reveal = page.locator('[data-reveal]').first()
  await expect(reveal).toBeVisible()
  const durations = (): Promise<string[]> =>
    reveal.evaluate((el) => {
      const row = document.querySelector('[aria-label="作业广场的作业"]')!
      return [getComputedStyle(el).transitionDuration, getComputedStyle(el).animationDuration, getComputedStyle(row).animationDuration]
    })
  expect((await durations()).every((d) => /^0\.2s/.test(d))).toBe(true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    expect((await durations()).every((d) => /^0s(, 0s)*$/.test(d))).toBe(true)
    // 「同时发布到作业广场」一直在（没 Token、没选课时勾不了）：外面那层的过渡是 0
    await nav(page, '作业看板').click()
    await page.getByRole('button', { name: '添加作业' }).click()
    const dialog = page.getByRole('dialog', { name: '添加作业' })
    await dialog.getByRole('combobox', { name: '属于哪门课' }).click()
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '2026-TEST' }).click()
    const box = dialog.getByRole('checkbox', { name: '同时发布到作业广场' })
    await expect(box).toBeDisabled()
    await expect(dialog.getByText('在设置里连接 GitHub Token 后才能发布')).toBeVisible()
    expect(await dialog.locator('[data-reveal]').evaluate((el) => getComputedStyle(el).transitionDuration)).toMatch(/^0s(, 0s)*$/)
    await dialog.getByRole('combobox', { name: '属于哪门课' }).click()
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '不属于任何课' }).click()
    await expect(box).toBeDisabled()
    await dialog.getByRole('button', { name: '取消' }).click()
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})
