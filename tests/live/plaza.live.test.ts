// 作业广场（#40）对真实 GitHub 的冒烟测试（默认跳过）：只写私有测试仓库 Kevinnb66699/homework-app-test（当作作业广场），
// 发布 → 列表里有 → 评论 → 提出异议 → 自己（发布的人）通过 → 本地那份跟着改 → 删除；建的 issue 最后一定关掉，测试里新建的标签删掉。
// 运行：E2E_GITHUB=1 DEEPSEEK_API_KEY=placeholder npx vitest run tests/live/plaza.live.test.ts（需要已登录 gh CLI，Token 要有 repo 权限）
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { getAuthenticatedUser } from '../../src/main/core/githubApi'
import { createManualAssignment, listManualAssignments } from '../../src/main/core/manualAssignments'
import { closePlazaItem, commentOnPlaza, decideObjection, listPlaza, objectOnPlaza, publishToPlaza } from '../../src/main/core/plaza'
import { makeTempDir, removeDir, testContext } from '../helpers/fixtures'

const TEST_REPO = 'Kevinnb66699/homework-app-test'
const LABEL = '2026-PHY1'
const enabled = process.env.E2E_GITHUB === '1'

describe.skipIf(!enabled)('作业广场：真实 GitHub（测试仓库）', () => {
  const root = makeTempDir('plaza-live-')
  const saved = process.env.SPRINGSENSE_PLAZA_REPO
  let created: number | null = null
  let labelExisted = true
  const ctx = testContext(root, { githubApiBase: 'https://api.github.com' })
  const token = enabled ? execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim() : ''
  const gh = (method: string, path: string): Promise<Response> =>
    ctx.fetch(`https://api.github.com${path}`, { method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'SpringSense-Homework' } })

  afterAll(async () => {
    try {
      if (created) await closePlazaItem(ctx, created).catch(() => {})
      if (!labelExisted) await gh('DELETE', `/repos/${TEST_REPO}/labels/${LABEL}`)
    } finally {
      if (saved === undefined) delete process.env.SPRINGSENSE_PLAZA_REPO
      else process.env.SPRINGSENSE_PLAZA_REPO = saved
      removeDir(root)
    }
  })

  it('发布 → 评论 → 异议 → 通过（本地那份跟着改）→ 删除', async () => {
    process.env.SPRINGSENSE_PLAZA_REPO = TEST_REPO
    labelExisted = (await gh('GET', `/repos/${TEST_REPO}/labels/${LABEL}`)).ok
    const user = await getAuthenticatedUser(ctx, token)
    ctx.config.update((c) => {
      c.github = { tokenEnc: ctx.secrets.encrypt(token), tokenSource: 'gh', login: user.login, scopes: user.scopes }
      // 只用来算课程代号（课程库的仓库名），不下载
      c.courses = [
        {
          id: 'live__homework-app-test',
          name: 'PHY1',
          originUrl: `https://github.com/${TEST_REPO}.git`,
          protocol: 'https',
          owner: 'Kevinnb66699',
          repo: 'homework-app-test',
          upstreamUrl: 'https://github.com/SpringSense-Innovation-Institute/2026-PHY1.git',
          upstreamSource: 'manual',
          branch: 'main',
          upstreamBranch: 'main',
          localPath: join(root, 'repo'),
          addedAt: new Date().toISOString()
        }
      ]
    })
    const run = Date.now().toString(36)
    const m = createManualAssignment(ctx, { title: `E2E 作业广场 ${run}`, note: '冒烟测试，马上删掉', courseId: 'live__homework-app-test', schedule: { kind: 'weekly', weekdays: [4], time: '21:00' } })
    const item = await publishToPlaza(ctx, m.id)
    created = item.number
    expect(item).toMatchObject({ course: LABEL, author: user.login, title: m.title })
    expect((await listPlaza(ctx, { force: true })).items.some((i) => i.number === item.number)).toBe(true)
    await commentOnPlaza(ctx, item.number, '冒烟测试的评论')
    const d = await objectOnPlaza(ctx, item.number, { fields: { title: `${m.title}（改）`, note: m.note, schedule: m.schedule }, reason: '冒烟测试的异议' })
    const objection = d.comments.find((c) => c.kind === 'objection')!
    expect(objection.objection?.status).toBe('pending')
    const after = await decideObjection(ctx, item.number, objection.id, true, objection.objection!.fields)
    expect(after.item.title).toBe(`${m.title}（改）`)
    expect(listManualAssignments(ctx).find((x) => x.id === m.id)?.title).toBe(`${m.title}（改）`)
    await closePlazaItem(ctx, item.number)
    created = null
  })
})
