// 作业广场（#40）：隐藏块的读写和严格校验、异议的解析和应用、谁能处理（发布的人 / 管理员）、读 GitHub（ETag、404 还没开放、次数用完了、连不上）、
// 发布、拉取（不拉第二份）、评论、异议 → 通过 → 拉取的那份跟着改（完成记录照旧）、拒绝、删除、不是发布的人也不是管理员时不能处理。
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cycleKey, MANUAL_NOTE_MAX, MANUAL_TITLE_MAX, manualCards, nextDeadline, type ManualSchedule } from '@shared/manualAssignments'
import {
  canDeleteComment,
  canModerate,
  changedFields,
  manualSchedule,
  parseDecision,
  parseItemBlock,
  parseObjection,
  PLAZA_REPO,
  plazaCourseKey,
  plazaDecisionBody,
  plazaIssueTitle,
  plazaItemBody,
  plazaItemFromIssue,
  plazaObjectionBody,
  plazaPublishNote,
  plazaSchedule,
  plazaScheduleText,
  plazaThread,
  plazaWriteHint,
  readPlazaFields,
  rebaseFields,
  reopensObjection,
  stripHiddenBlocks,
  trustedDecider,
  validPlazaRepo,
  withdrawsObjection,
  type PlazaBlock,
  PLAZA_SUBJECT_MAX,
  plazaSubject,
  validPlazaKey
} from '@shared/plaza'
import { createManualAssignment, listManualAssignments, setManualDone, updateManualAssignment } from '../src/main/core/manualAssignments'
import {
  closePlazaItem,
  commentOnPlaza,
  decideObjection,
  deletePlazaComment,
  editPlazaItem,
  followPlazaAfterRefresh,
  listPlaza,
  objectOnPlaza,
  plazaDetail,
  plazaRepo,
  publishToPlaza,
  pullFromPlaza
} from '../src/main/core/plaza'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const WEEKLY: ManualSchedule = { kind: 'weekly', weekdays: [4], time: '21:00' }
const BLOCK: PlazaBlock = { course: '2026-CSF', title: '第 3 章习题', note: '做 1–10 题\n交到作业库', schedule: WEEKLY, updatedAt: '2026-11-01T08:00:00.000Z' }

describe('隐藏块：读写和校验', () => {
  it('正文：给网页看的说明 + 隐藏块，读回来一样；标题前面带课程', () => {
    const body = plazaItemBody(BLOCK)
    expect(body).toContain('**科目**：2026-CSF')
    expect(body).toContain('**截止**：每周四 21:00')
    expect(body).toMatch(/```text\n做 1–10 题\n交到作业库\n```/)
    expect(parseItemBlock(body)).toEqual(BLOCK)
    expect(plazaIssueTitle(BLOCK)).toBe('[2026-CSF] 第 3 章习题')
    // 一次性的按北京时间写
    expect(plazaItemBody({ ...BLOCK, schedule: { kind: 'once', deadline: '2026-11-10T13:00:00.000Z' } })).toContain('2026年11月10日 21:00（北京时间）')
  })

  it('内容里有「-->」、反引号、@、HTML：不会提前结束注释、不会跑出代码块，读回来原样', () => {
    const tricky: PlazaBlock = { ...BLOCK, title: 'a --> b <!-- c', note: '```js\n<script>alert(1)</script>\n``` @someone & -->' }
    const body = plazaItemBody(tricky)
    expect(parseItemBlock(body)).toEqual(tricky)
    // 隐藏块里没有原样的 < > &
    const hidden = body.split('\n').at(-1)!
    expect(hidden.slice(4, -4)).not.toMatch(/[<>&]/)
    // 说明的代码块用了比里面更长的围栏
    expect(body).toContain('````text\n```js')
    expect(stripHiddenBlocks(body)).not.toContain('springsense-plaza')
  })

  it('自己填的科目名：去掉两头空白，1–20 个字；方括号、尖括号、斜杠、换行不行', () => {
    expect(plazaSubject(' 语文 ')).toBe('语文')
    expect(plazaSubject('高等 数学')).toBe('高等 数学')
    expect(plazaSubject('语'.repeat(PLAZA_SUBJECT_MAX))).toBe('语'.repeat(PLAZA_SUBJECT_MAX))
    for (const bad of ['', '   ', '语'.repeat(PLAZA_SUBJECT_MAX + 1), '[语文]', '<b>', '语文/英语', 'a\\b', '语\n文', 3, null]) expect(plazaSubject(bad), String(bad)).toBeNull()
    expect(validPlazaKey('2026-CSF')).toBe(true)
    expect(validPlazaKey('语文')).toBe(true)
    expect(validPlazaKey(' 语文')).toBe(false)
  })

  it('严格校验：类型、长度、循环规则不对的整条不要', () => {
    // 别人手写的隐藏块（不经过 plazaItemBody）
    const block = (patch: Record<string, unknown>): string => `说明\n<!-- springsense-plaza v1 ${JSON.stringify({ ...BLOCK, ...patch })} -->`
    expect(parseItemBlock(block({ title: '' }))).toBeNull()
    expect(parseItemBlock(block({ title: 'x'.repeat(MANUAL_TITLE_MAX + 1) }))).toBeNull()
    expect(parseItemBlock(block({ title: 'x'.repeat(MANUAL_TITLE_MAX) }))).not.toBeNull()
    expect(parseItemBlock(block({ title: '两行\n标题' }))).toBeNull()
    expect(parseItemBlock(block({ note: 'x'.repeat(MANUAL_NOTE_MAX + 1) }))).toBeNull()
    expect(parseItemBlock(block({ note: 3 }))).toBeNull()
    expect(parseItemBlock(block({ course: '../x y' }))).toBeNull()
    // 没有课程库的科目：自己填的科目名
    expect(parseItemBlock(block({ course: '语文' }))?.course).toBe('语文')
    expect(parseItemBlock(block({ course: '[语文]' }))).toBeNull()
    expect(parseItemBlock(block({ course: '语'.repeat(PLAZA_SUBJECT_MAX + 1) }))).toBeNull()
    expect(parseItemBlock(block({ course: ' 语文' }))).toBeNull()
    expect(parseItemBlock(block({ updatedAt: 'yesterday' }))).toBeNull()
    expect(parseItemBlock(block({ schedule: { kind: 'weekly', weekdays: [], time: '21:00' } }))).toBeNull()
    expect(parseItemBlock(block({ schedule: { kind: 'weekly', weekdays: [7], time: '21:00' } }))).toBeNull()
    expect(parseItemBlock(block({ schedule: { kind: 'weekly', weekdays: [1, 1], time: '21:00' } }))).toBeNull()
    expect(parseItemBlock(block({ schedule: { kind: 'weekly', weekdays: [1], time: '25:00' } }))).toBeNull()
    expect(parseItemBlock(block({ schedule: { kind: 'once', deadline: '2026-11-10' } }))).toBeNull()
    expect(parseItemBlock(block({ schedule: { kind: 'monthly', day: 1 } }))).toBeNull()
    // 不认识的字段不带着走；星期几排好
    expect(parseItemBlock(block({ schedule: { kind: 'weekly', weekdays: [5, 2], time: '08:00', extra: 1 }, evil: '<b>' }))).toEqual({
      ...BLOCK,
      schedule: { kind: 'weekly', weekdays: [2, 5], time: '08:00' }
    })
    // 不是 JSON、太长、不是 v1、没有
    expect(parseItemBlock('<!-- springsense-plaza v1 {nope} -->')).toBeNull()
    expect(parseItemBlock(`<!-- springsense-plaza v1 {"x":"${'a'.repeat(30000)}"} -->`)).toBeNull()
    expect(parseItemBlock(plazaItemBody(BLOCK).replace('springsense-plaza v1', 'springsense-plaza v2'))).toBeNull()
    expect(parseItemBlock('随便写的 issue')).toBeNull()
    expect(parseItemBlock(null)).toBeNull()
    // 有几个时用最后一个（发布的人在 GitHub 上改过正文）
    expect(parseItemBlock(`${plazaItemBody({ ...BLOCK, title: '旧的' })}\n${plazaItemBody(BLOCK)}`)?.title).toBe(BLOCK.title)
  })

  it('课程代号：课程库的仓库名（大家都一样）；没有课程库时用自己作业库的名字', () => {
    expect(plazaCourseKey({ upstreamUrl: 'https://github.com/SpringSense-Innovation-Institute/2026-CSF.git', repo: 'my-csf' })).toBe('2026-CSF')
    expect(plazaCourseKey({ upstreamUrl: 'git@github.com:teacher/2026-AIL.git', repo: 'x' })).toBe('2026-AIL')
    expect(plazaCourseKey({ upstreamUrl: null, repo: '2026-PHY1' })).toBe('2026-PHY1')
    expect(plazaCourseKey({ upstreamUrl: '/tmp/local/upstream.git', repo: '2026-TEST' })).toBe('2026-TEST')
    expect(validPlazaRepo('Kevinnb66699/SpringSense-Homework-Plaza')).toBe(true)
    expect(validPlazaRepo('../x')).toBe(false)
    expect(validPlazaRepo('a/b/c')).toBe(false)
  })

  it('GitHub 的 issue → 作业：PR、没有隐藏块、用户名不对的不要；地址自己拼', () => {
    const issue = { number: 7, state: 'open', user: { login: 'alice' }, created_at: '2026-11-01T08:00:00Z', comments: 2, body: plazaItemBody(BLOCK), html_url: 'javascript:alert(1)' }
    expect(plazaItemFromIssue(issue, PLAZA_REPO)).toEqual({ ...BLOCK, number: 7, url: `https://github.com/${PLAZA_REPO}/issues/7`, author: 'alice', createdAt: '2026-11-01T08:00:00.000Z', comments: 2, state: 'open' })
    expect(plazaItemFromIssue({ ...issue, pull_request: {} }, PLAZA_REPO)).toBeNull()
    expect(plazaItemFromIssue({ ...issue, body: 'hi' }, PLAZA_REPO)).toBeNull()
    expect(plazaItemFromIssue({ ...issue, user: { login: '<img>' } }, PLAZA_REPO)).toBeNull()
    expect(plazaItemFromIssue({ ...issue, number: -1 }, PLAZA_REPO)).toBeNull()
  })
})

describe('异议和处理结果', () => {
  const fields = { title: '第 3 章习题（改）', note: BLOCK.note, schedule: { kind: 'weekly', weekdays: [5], time: '21:00' } as ManualSchedule }

  it('异议：读回提议的内容、理由和基于哪一版；网页上逐项写原来 / 改为', () => {
    const body = plazaObjectionBody(BLOCK, fields, '老师说改到周五')
    expect(body).toContain('建议修改名称、截止时间')
    expect(body).toContain('原来：每周四 21:00')
    expect(body).toContain('改为：每周五 21:00')
    expect(parseObjection(body)).toEqual({ fields, reason: '老师说改到周五', base: BLOCK.updatedAt })
    expect(changedFields(BLOCK, fields)).toEqual(['title', 'schedule'])
    expect(changedFields(BLOCK, { ...BLOCK })).toEqual([])
    // 理由不能空、不能太长
    expect(parseObjection(plazaObjectionBody(BLOCK, fields, ' '))).toBeNull()
    expect(parseObjection(plazaObjectionBody(BLOCK, fields, 'x'.repeat(1001)))).toBeNull()
    expect(parseObjection(plazaItemBody(BLOCK))).toBeNull()
  })

  it('处理结果只认发布的人和仓库的所有者、协作者；讨论里异议带上状态', () => {
    expect(parseDecision(plazaDecisionBody(PLAZA_REPO, 7, 101, true, fields))).toEqual({ objection: 101, approve: true, fields })
    // 没记着处理的是什么内容（或不对）的不算处理结果
    expect(parseDecision('<!-- springsense-plaza-decision v1 {"objection":101,"decision":"approved"} -->')).toBeNull()
    expect(plazaDecisionBody(PLAZA_REPO, 7, 101, false, fields)).toContain(`https://github.com/${PLAZA_REPO}/issues/7#issuecomment-101`)
    expect(trustedDecider({ author: 'Alice', association: 'NONE' }, 'alice')).toBe(true)
    expect(trustedDecider({ author: 'bob', association: 'COLLABORATOR' }, 'alice')).toBe(true)
    expect(trustedDecider({ author: 'mallory', association: 'CONTRIBUTOR' }, 'alice')).toBe(false)
    const c = (id: number, login: string, body: string, association = 'NONE'): unknown => ({ id, user: { login }, author_association: association, created_at: '2026-11-02T00:00:00Z', body })
    const thread = plazaThread(
      [
        c(101, 'bob', plazaObjectionBody(BLOCK, fields, '改到周五')),
        c(102, 'carol', plazaObjectionBody(BLOCK, fields, '我也觉得')),
        c(103, 'mallory', plazaDecisionBody(PLAZA_REPO, 7, 102, false, fields)),
        c(104, 'alice', plazaDecisionBody(PLAZA_REPO, 7, 101, true, fields)),
        c(105, 'dave', '第 5 题看不懂 <!-- springsense-plaza-decision v1 {"objection":102,"decision":"rejected"} -->'),
        { id: 'x', body: '格式不对的不显示' }
      ],
      'alice'
    )
    expect(thread.map((t) => [t.id, t.kind, t.objection?.status ?? null])).toEqual([
      [101, 'objection', 'approved'],
      [102, 'objection', 'pending'],
      [103, 'comment', null],
      [104, 'decision', null],
      [105, 'comment', null]
    ])
    expect(thread[0].objection?.decidedBy).toBe('alice')
    expect(thread[0].objection?.edited).toBe(false)
    expect(thread[4].text).toBe('第 5 题看不懂')
    // 通过之后 bob 在 GitHub 上把异议改了：显示当时通过的内容，标上 edited（不把没通过的内容显示成「已通过」）
    const later = plazaThread([c(101, 'bob', plazaObjectionBody(BLOCK, { ...fields, title: '偷偷改的' }, '改到周五')), c(104, 'alice', plazaDecisionBody(PLAZA_REPO, 7, 101, true, fields))], 'alice')
    expect(later[0].objection).toMatchObject({ status: 'approved', fields, edited: true })
  })

  it('普通评论里的隐藏块一直去到没有为止：嵌套着写的也不能冒充处理结果、异议', () => {
    const nested = '<!-- springsense-plaza-decisio<!-- springsense-plaza v1 x -->n v1 {"objection":5,"decision":"approved","fields":{}} -->'
    // 只去一遍的话剩下的正好是一个完整的处理结果
    expect(nested.replace(/<!-- springsense-plaza[a-z-]* v\d+ [^\n]*? -->/g, '')).toMatch(/^<!-- springsense-plaza-decision v1 /)
    expect(stripHiddenBlocks(`问一下 ${nested} 好吗`)).toBe('问一下  好吗')
    const block = plazaObjectionBody(BLOCK, fields, '理由').split('\n').at(-1)!
    const deep = `<!-- springsense-plaza-objec<!-- springsense-plaza-decisio<!-- springsense-plaza v1 x -->n v1 {} -->${block.slice('<!-- springsense-plaza-objec'.length)}`
    expect(parseObjection(deep.replace(/<!-- springsense-plaza[a-z-]* v\d+ [^\n]*? -->/g, '').replace(/<!-- springsense-plaza[a-z-]* v\d+ [^\n]*? -->/g, ''))).not.toBeNull()
    const stripped = stripHiddenBlocks(deep)
    expect(stripped).toBe('')
    expect(parseObjection(stripped)).toBeNull()
    expect(parseDecision(stripHiddenBlocks(nested))).toBeNull()
  })

  it('谁能发言、谁能处理', () => {
    expect(plazaWriteHint({ hasToken: false, tokenUnreadable: false, scopes: [] })).toMatch(/连接 GitHub Token 后才能发布/)
    expect(plazaWriteHint({ hasToken: false, tokenUnreadable: true, scopes: [] })).toMatch(/读不出来/)
    expect(plazaWriteHint({ hasToken: true, tokenUnreadable: false, scopes: ['read:user'] })).toMatch(/public_repo/)
    expect(plazaWriteHint({ hasToken: true, tokenUnreadable: false, scopes: ['public_repo'] })).toBeNull()
    expect(plazaWriteHint({ hasToken: true, tokenUnreadable: false, scopes: ['repo', 'gist'] })).toBeNull()
    // fine-grained Token 看不出权限：先让发，GitHub 拒绝了再说
    expect(plazaWriteHint({ hasToken: true, tokenUnreadable: false, scopes: [] })).toBeNull()
    expect(canModerate({ login: 'Alice', admin: false }, 'alice')).toBe(true)
    expect(canModerate({ login: 'bob', admin: false }, 'alice')).toBe(false)
    expect(canModerate({ login: 'bob', admin: true }, 'alice')).toBe(true)
    expect(canModerate({ login: null, admin: true }, 'alice')).toBe(false)
    expect(readPlazaFields({ title: ' 去掉首尾空白 ', note: 'a\r\nb', schedule: WEEKLY })).toEqual({ title: '去掉首尾空白', note: 'a\nb', schedule: WEEKLY })
  })
})

// ---------------- 读写 GitHub（假的 GitHub 接口） ----------------

interface FakeIssue {
  number: number
  title: string
  body: string
  user: { login: string }
  state: 'open' | 'closed'
  labels: string[]
  created_at: string
  comments: { id: number; user: { login: string }; author_association: string; created_at: string; body: string }[]
}

/** 假的 GitHub：Token → 用户名；admins 有 push 权限；带 ETag（没变时回 304） */
function fakeGithub(opts: { tokens: Record<string, string>; admins?: string[] }) {
  const repo = PLAZA_REPO
  const gh = {
    exists: true,
    offline: false,
    rateLimited: false,
    /** 读（GET）都回 502：写照常 */
    failGet: false,
    /** 下一次发布：GitHub 收到了、建好了，回复没传回来（超时） */
    lostReply: false,
    /** 下一次发布：建好了，回复读不出来 */
    badBody: false,
    /** 删掉的评论读接口还读得到（GitHub 的读接口晚几秒跟上） */
    lagDeletes: false,
    /** 删除评论回 403（GitHub 不让删） */
    denyDelete: false,
    /** 删掉一条评论之后读（GET）都回 502（删掉了，接着重新读的时候连不上） */
    failGetAfterDelete: false,
    /** lagDeletes 时删掉了、读接口还读得到的评论 */
    ghosts: [] as { issue: number; comment: FakeIssue['comments'][number] }[],
    issues: [] as FakeIssue[],
    calls: [] as { method: string; path: string; auth: string | null; ifNoneMatch: string | null; status: number; body?: unknown }[],
    nextId: 1000
  }
  const etag = (data: unknown): string => `"${Buffer.from(JSON.stringify(data)).toString('base64').slice(-24)}${JSON.stringify(data).length}"`
  const view = (i: FakeIssue): unknown => ({ number: i.number, title: i.title, body: i.body, user: i.user, state: i.state, labels: i.labels, created_at: i.created_at, comments: i.comments.length })
  const fetchFn = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input))
    const method = init.method ?? 'GET'
    const headers = (init.headers ?? {}) as Record<string, string>
    const token = headers.Authorization?.replace(/^Bearer /, '') ?? null
    const login = token ? opts.tokens[token] : null
    const call = { method, path: url.pathname + url.search, auth: login ?? (token ? 'bad' : null), ifNoneMatch: headers['If-None-Match'] ?? null, status: 0, body: init.body ? JSON.parse(String(init.body)) : undefined }
    gh.calls.push(call)
    const send = (status: number, data?: unknown, extra: Record<string, string> = {}): Response => {
      call.status = status
      if (status === 200 && method === 'GET') {
        const tag = etag(data)
        if (call.ifNoneMatch === tag) return send(304)
        extra = { ...extra, etag: tag }
      }
      return new Response(status === 304 ? null : JSON.stringify(data ?? {}), { status, headers: { 'content-type': 'application/json', ...extra } })
    }
    if (gh.offline) throw new TypeError('fetch failed')
    if (gh.failGet && method === 'GET') return send(502, { message: 'Bad Gateway' })
    if (gh.rateLimited) return send(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1793000000' })
    if (token && !login) return send(401, { message: 'Bad credentials' })
    const p = url.pathname
    if (!gh.exists && p.startsWith(`/repos/${repo}`)) return send(404, { message: 'Not Found' })
    if (p === `/repos/${repo}` && method === 'GET') return send(200, { full_name: repo, ...(login ? { permissions: { push: (opts.admins ?? []).includes(login) } } : {}) })
    if (p === `/repos/${repo}/issues` && method === 'GET') {
      const page = Number(url.searchParams.get('page'))
      const open = gh.issues.filter((i) => i.state === 'open').reverse()
      return send(200, open.slice((page - 1) * 100, page * 100).map(view))
    }
    if (p === `/repos/${repo}/issues` && method === 'POST') {
      if (!login) return send(401, {})
      const b = JSON.parse(String(init.body)) as { title: string; body: string; labels: string[] }
      const issue: FakeIssue = { number: gh.issues.length + 1, title: b.title, body: b.body, user: { login }, state: 'open', labels: (opts.admins ?? []).includes(login) ? b.labels : [], created_at: new Date().toISOString(), comments: [] }
      gh.issues.push(issue)
      if (gh.lostReply) {
        gh.lostReply = false
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      if (gh.badBody) {
        gh.badBody = false
        call.status = 201
        return new Response('{"number":', { status: 201, headers: { 'content-type': 'application/json' } })
      }
      return send(201, view(issue))
    }
    // 删除评论：发表的人或管理员；成功回 204（没有内容）
    const del = /^\/repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/.exec(p)
    if (del && method === 'DELETE') {
      if (!login) return send(401, {})
      const owner = gh.issues.find((i) => i.comments.some((c) => c.id === Number(del[1])))
      const c = owner?.comments.find((x) => x.id === Number(del[1]))
      if (!owner || !c) return send(404, { message: 'Not Found' })
      if (gh.denyDelete || (c.user.login !== login && !(opts.admins ?? []).includes(login))) return send(403, { message: 'Must have admin rights to Repository.' })
      owner.comments = owner.comments.filter((x) => x !== c)
      if (gh.lagDeletes) gh.ghosts.push({ issue: owner.number, comment: c })
      if (gh.failGetAfterDelete) gh.failGet = true
      call.status = 204
      return new Response(null, { status: 204 })
    }
    const m = /^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)(\/comments)?$/.exec(p)
    const issue = m ? gh.issues.find((i) => i.number === Number(m[1])) : undefined
    if (m && !issue) return send(404, { message: 'Not Found' })
    if (issue && !m![2] && method === 'GET') return send(200, view(issue))
    if (issue && !m![2] && method === 'PATCH') {
      if (!login || (login !== issue.user.login && !(opts.admins ?? []).includes(login))) return send(403, { message: 'Must have admin rights' })
      Object.assign(issue, JSON.parse(String(init.body)))
      return send(200, view(issue))
    }
    if (issue && m![2] && method === 'GET') {
      const ghosts = gh.ghosts.filter((g) => g.issue === issue.number).map((g) => g.comment)
      return send(200, Number(url.searchParams.get('page')) === 1 ? [...issue.comments, ...ghosts].sort((a, b) => a.id - b.id) : [])
    }
    if (issue && m![2] && method === 'POST') {
      if (!login) return send(401, {})
      const assoc = login === 'Kevinnb66699' ? 'OWNER' : (opts.admins ?? []).includes(login) ? 'COLLABORATOR' : 'NONE'
      const c = { id: gh.nextId++, user: { login }, author_association: assoc, created_at: new Date().toISOString(), body: (JSON.parse(String(init.body)) as { body: string }).body }
      issue.comments.push(c)
      return send(201, c)
    }
    return send(404, { message: 'Not Found' })
  }
  /** 别人发布的一条 */
  const seed = (login: string, block: PlazaBlock): FakeIssue => {
    const issue: FakeIssue = { number: gh.issues.length + 1, title: plazaIssueTitle(block), body: plazaItemBody(block), user: { login }, state: 'open', labels: [], created_at: '2026-11-01T08:00:00Z', comments: [] }
    gh.issues.push(issue)
    return issue
  }
  return { gh, fetch: fetchFn as typeof fetch, seed }
}

describe('作业广场：读写 GitHub', () => {
  let root = ''
  afterEach(() => removeDir(root))

  /** 一门课（课程代号 2026-TEST）；token：连着哪个账号（null = 没有 Token） */
  async function setup(login: string | null, opts: { admins?: string[]; scopes?: string[]; now?: () => Date } = {}): Promise<{ ctx: TestContext; fake: ReturnType<typeof fakeGithub> }> {
    root = makeTempDir('plaza-')
    const fake = fakeGithub({ tokens: { 'tok-alice': 'alice', 'tok-bob': 'bob', 'tok-admin': 'Kevinnb66699' }, admins: opts.admins ?? ['Kevinnb66699'] })
    const ctx = testContext(root, { fetch: fake.fetch, githubApiBase: 'https://api.test', now: opts.now })
    await cloneFixtureCourse(ctx, await createCourseFixture(root))
    switchUser(ctx, login, opts.scopes)
    return { ctx, fake }
  }
  function switchUser(ctx: TestContext, login: string | null, scopes = ['public_repo']): void {
    const token = login === 'Kevinnb66699' ? 'tok-admin' : login ? `tok-${login}` : null
    ctx.config.update((c) => {
      c.github = { tokenEnc: token ? ctx.secrets.encrypt(token) : null, tokenSource: token ? 'manual' : null, login, scopes: token ? scopes : [] }
    })
  }

  it('仓库是默认的那个；SPRINGSENSE_PLAZA_REPO 能换（不合法的不认）', () => {
    expect(plazaRepo({})).toBe(PLAZA_REPO)
    expect(plazaRepo({ SPRINGSENSE_PLAZA_REPO: 'Kevinnb66699/homework-app-test' })).toBe('Kevinnb66699/homework-app-test')
    expect(plazaRepo({ SPRINGSENSE_PLAZA_REPO: '../../x' })).toBe(PLAZA_REPO)
  })

  it('没有 Token 也能看：带 ETag 再读（没 Token 时 304 也算次数）；仓库不存在 = 还没开放；连不上时用之前读到的', async () => {
    const { ctx, fake } = await setup(null)
    fake.gh.exists = false
    expect((await listPlaza(ctx)).state).toBe('closed')
    fake.gh.exists = true
    fake.seed('alice', BLOCK)
    fake.seed('alice', { ...BLOCK, course: '2026-AIL', title: '别的课' })
    // 格式不对的 issue 不显示
    fake.gh.issues.push({ ...fake.gh.issues[0], number: 3, body: '随便问个问题', comments: [] })
    const list = await listPlaza(ctx, { force: true })
    expect(list.state).toBe('ok')
    expect(list.items.map((i) => i.title)).toEqual(['别的课', BLOCK.title])
    expect(list.viewer).toEqual({ login: null, canWrite: false, writeHint: expect.stringMatching(/连接 GitHub Token/), admin: false })
    expect(fake.gh.calls.every((c) => c.auth === null)).toBe(true)
    // 30 秒内不再问；force 时带 If-None-Match，没变回 304
    const before = fake.gh.calls.length
    await listPlaza(ctx)
    expect(fake.gh.calls.length).toBe(before)
    expect((await listPlaza(ctx, { force: true })).items).toHaveLength(2)
    expect(fake.gh.calls.at(-1)).toMatchObject({ status: 304 })
    expect(fake.gh.calls.at(-1)!.ifNoneMatch).toBeTruthy()
    // 点开一条：列表刚读过，只多读一次讨论；force（「刷新广场」）时列表刚一起读过也用列表里的，列表是一会儿之前读的就单独读这一条
    let n = fake.gh.calls.length
    expect((await plazaDetail(ctx, 2)).item.title).toBe('别的课')
    expect(fake.gh.calls.slice(n).map((c) => c.path)).toEqual([`/repos/${PLAZA_REPO}/issues/2/comments?per_page=100&page=1`])
    n = fake.gh.calls.length
    await plazaDetail(ctx, 2, { force: true })
    expect(fake.gh.calls.slice(n).map((c) => c.path)).toEqual([`/repos/${PLAZA_REPO}/issues/2/comments?per_page=100&page=1`])
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3000)
    try {
      n = fake.gh.calls.length
      await plazaDetail(ctx, 2, { force: true })
      expect(fake.gh.calls.slice(n).map((c) => c.path)).toEqual([`/repos/${PLAZA_REPO}/issues/2`, `/repos/${PLAZA_REPO}/issues/2/comments?per_page=100&page=1`])
    } finally {
      later.mockRestore()
    }
    // 连不上：显示之前的，说原因
    fake.gh.offline = true
    const stale = await listPlaza(ctx, { force: true })
    expect(stale.items).toHaveLength(2)
    expect(stale.stale).toBe('无法连接 GitHub，请检查网络后重试')
    // 次数用完了：说什么时候恢复、连 Token 能多很多
    fake.gh.offline = false
    fake.gh.rateLimited = true
    expect((await listPlaza(ctx, { force: true })).stale).toMatch(/^GitHub 接口的请求次数用完了，约 \d\d:\d\d 恢复（没连接 GitHub Token 时每小时只有 60 次/)
  })

  it('还没读到过时出错直接报错；没 Token 不能发布、评论，拉取可以', async () => {
    const { ctx, fake } = await setup(null)
    fake.gh.offline = true
    await expect(listPlaza(ctx)).rejects.toThrow('无法连接 GitHub')
    fake.gh.offline = false
    fake.seed('alice', BLOCK)
    await expect(commentOnPlaza(ctx, 1, '你好')).rejects.toThrow(/连接 GitHub Token 后才能发布/)
    const m = await pullFromPlaza(ctx, 1)
    expect(m).toMatchObject({ title: BLOCK.title, note: BLOCK.note, schedule: WEEKLY, courseId: null, plaza: { repo: PLAZA_REPO, number: 1, updatedAt: BLOCK.updatedAt } })
    expect(fake.gh.calls.some((c) => c.method !== 'GET')).toBe(false)
  })

  it('发布（属于某门课，或者填科目名）：标题带科目、正文能读回来；本地这份和它连着，算已拉取', async () => {
    const { ctx, fake } = await setup('bob')
    const mine = createManualAssignment(ctx, { title: '自己的作业', note: '', courseId: null, schedule: WEEKLY })
    // 不属于任何课：要填科目名（填得不对也不行）
    await expect(publishToPlaza(ctx, mine.id)).rejects.toThrow(/选一门课，或者填一个科目名/)
    await expect(publishToPlaza(ctx, mine.id, { subject: '[语文]' })).rejects.toThrow(/选一门课，或者填一个科目名/)
    expect(fake.gh.calls.some((c) => c.method === 'POST')).toBe(false)
    const m = createManualAssignment(ctx, { title: '课本 P23', note: '1-5 题', courseId: 'student__2026-TEST', schedule: { kind: 'once', deadline: '2026-11-20T13:00:00.000Z' } })
    const item = await publishToPlaza(ctx, m.id)
    const post = fake.gh.calls.find((c) => c.method === 'POST')!
    expect(post.body).toMatchObject({ title: '[2026-TEST] 课本 P23', labels: ['2026-TEST'] })
    expect(item).toMatchObject({ number: 1, author: 'bob', course: '2026-TEST', title: '课本 P23', note: '1-5 题' })
    expect(listManualAssignments(ctx).find((x) => x.id === m.id)?.plaza).toEqual({ repo: PLAZA_REPO, number: 1, updatedAt: item.updatedAt })
    await expect(publishToPlaza(ctx, m.id)).rejects.toThrow('这个作业已经在作业广场上了')
    await expect(pullFromPlaza(ctx, 1)).rejects.toThrow('已经拉取到看板上了')
    expect((await listPlaza(ctx)).items.map((i) => i.number)).toEqual([1])
    // 从作业广场删掉：自己这份不再连着（完成记录照旧），改好后能重新发布
    await closePlazaItem(ctx, 1)
    expect(listManualAssignments(ctx).find((x) => x.id === m.id)).toMatchObject({ title: '课本 P23' })
    expect(listManualAssignments(ctx).find((x) => x.id === m.id)?.plaza).toBeUndefined()
    const again = await publishToPlaza(ctx, m.id)
    expect(again.number).toBe(2)
    expect(listManualAssignments(ctx).find((x) => x.id === m.id)?.plaza).toMatchObject({ number: 2 })
    expect((await listPlaza(ctx)).items.map((i) => i.number)).toEqual([2])
    // 没有课程库的科目：填的科目名就是科目，本地这份还是不属于任何课；别人拉取后也不属于任何课
    const chinese = await publishToPlaza(ctx, mine.id, { subject: ' 语文 ' })
    expect(fake.gh.calls.filter((c) => c.method === 'POST').at(-1)!.body).toMatchObject({ title: '[语文] 自己的作业', labels: ['语文'] })
    expect(chinese).toMatchObject({ course: '语文', title: '自己的作业' })
    expect(listManualAssignments(ctx).find((x) => x.id === mine.id)).toMatchObject({ courseId: null, plaza: { number: chinese.number } })
    // Token 没有 public_repo 权限：发之前就说
    switchUser(ctx, 'bob', ['read:user'])
    const m2 = createManualAssignment(ctx, { title: '又一个', note: '', courseId: 'student__2026-TEST', schedule: WEEKLY })
    await expect(publishToPlaza(ctx, m2.id)).rejects.toThrow(/public_repo/)
  })

  it('刚发布的：GitHub 的列表还没有它时照样在最前面（之前没读过列表也一样）；读到了不重复；一直没出现的一分钟后不再显示', async () => {
    const { ctx, fake } = await setup('bob')
    fake.seed('alice', { ...BLOCK, course: '2026-TEST' })
    const m = createManualAssignment(ctx, { title: '课本 P23', note: '', courseId: 'student__2026-TEST', schedule: WEEKLY })
    const item = await publishToPlaza(ctx, m.id)
    // 读接口还没跟上：列表里还没有刚发的
    const at = fake.gh.issues.findIndex((i) => i.number === item.number)
    const [hidden] = fake.gh.issues.splice(at, 1)
    expect((await listPlaza(ctx, { force: true })).items.map((i) => i.number)).toEqual([2, 1])
    // 跟上了：只有一条
    fake.gh.issues.splice(at, 0, hidden)
    expect((await listPlaza(ctx, { force: true })).items.map((i) => i.number)).toEqual([2, 1])
    // 再发一条，一直没出现在列表里：一分钟后按读到的
    const m2 = createManualAssignment(ctx, { title: '又一个', note: '', courseId: 'student__2026-TEST', schedule: WEEKLY })
    const item2 = await publishToPlaza(ctx, m2.id)
    fake.gh.issues.splice(fake.gh.issues.findIndex((i) => i.number === item2.number), 1)
    expect((await listPlaza(ctx, { force: true })).items.map((i) => i.number)).toEqual([3, 2, 1])
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    try {
      expect((await listPlaza(ctx, { force: true })).items.map((i) => i.number)).toEqual([2, 1])
    } finally {
      spy.mockRestore()
    }
  })

  it('拉取自己填的科目（如 语文）的作业：不属于任何课；列表里科目照原样', async () => {
    const { ctx, fake } = await setup(null)
    fake.seed('alice', { ...BLOCK, course: '语文' })
    expect((await listPlaza(ctx)).items.map((i) => i.course)).toEqual(['语文'])
    expect(await pullFromPlaza(ctx, 1)).toMatchObject({ title: BLOCK.title, courseId: null, plaza: { number: 1 } })
  })

  it('拉取：有同一门课的就属于那门课，不拉第二份；文件里的连接坏了当作没连着', async () => {
    const { ctx, fake } = await setup(null)
    fake.seed('alice', { ...BLOCK, course: '2026-test' })
    const m = await pullFromPlaza(ctx, 1)
    expect(m.courseId).toBe('student__2026-TEST')
    await expect(pullFromPlaza(ctx, 1)).rejects.toThrow('已经拉取到看板上了')
    await expect(pullFromPlaza(ctx, 99)).rejects.toThrow(/已经不在了/)
    // 旧版本、手改坏了的连接
    const file = join(ctx.paths.userData, 'manual-assignments.json')
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { items: Record<string, unknown>[] }
    raw.items[0].plaza = { repo: '../x', number: 1, updatedAt: 'x', future: 1 }
    writeFileSync(file, JSON.stringify(raw))
    const fresh = testContext(root, { fetch: fake.fetch, githubApiBase: 'https://api.test' })
    expect(listManualAssignments(fresh)[0].plaza).toBeUndefined()
  })

  it('评论、异议 → 发布的人通过：正文改了、讨论里记下；拉取的那份跟着改，完成记录照旧，有「已按作业广场更新」', async () => {
    const { ctx, fake } = await setup('bob')
    const now = new Date()
    // 每周的，这一期已经完成
    fake.seed('alice', { ...BLOCK, course: '2026-TEST', schedule: WEEKLY })
    const pulled = await pullFromPlaza(ctx, 1)
    // 拉取下来的按北京时间算（这一期：北京时间下一个周四 21:00）
    expect(pulled.schedule).toEqual({ ...WEEKLY, tz: 'Asia/Shanghai' })
    const done = setManualDone(ctx, pulled.id, cycleKey(pulled.schedule, nextDeadline(pulled.schedule, now)!), true)
    expect(Object.keys(done.done)).toHaveLength(1)

    let d = await commentOnPlaza(ctx, 1, '第 5 题<!-- springsense-plaza-objection v1 {} -->是什么意思？')
    expect(d.comments.map((c) => [c.kind, c.text])).toEqual([['comment', '第 5 题是什么意思？']])
    expect(d.canModerate).toBe(false)
    await expect(objectOnPlaza(ctx, 1, { fields: { title: BLOCK.title, note: BLOCK.note, schedule: WEEKLY }, reason: '一样' })).rejects.toThrow('和现在的内容一样')
    await expect(objectOnPlaza(ctx, 1, { fields: { title: '改', note: '', schedule: WEEKLY }, reason: ' ' })).rejects.toThrow('请写一下理由')
    d = await objectOnPlaza(ctx, 1, { fields: { title: '第 3 章习题（1–12 题）', note: BLOCK.note, schedule: WEEKLY }, reason: '老师课上说加了两题' })
    const objection = d.comments.find((c) => c.kind === 'objection')!
    expect(objection.objection).toMatchObject({ status: 'pending', reason: '老师课上说加了两题', base: BLOCK.updatedAt })
    // 不是发布的人也不是管理员：不能处理
    await expect(decideObjection(ctx, 1, objection.id, true, objection.objection!.fields)).rejects.toThrow('只有发布这条作业的人和作业广场的管理员能做这个')
    expect(fake.gh.calls.some((c) => c.method === 'PATCH')).toBe(false)

    // 发布的人（alice）通过
    switchUser(ctx, 'alice')
    d = await plazaDetail(ctx, 1, { force: true })
    expect(d.canModerate).toBe(true)
    d = await decideObjection(ctx, 1, objection.id, true, objection.objection!.fields)
    expect(d.item.title).toBe('第 3 章习题（1–12 题）')
    expect(parseItemBlock(fake.gh.issues[0].body)?.title).toBe('第 3 章习题（1–12 题）')
    expect(fake.gh.issues[0].title).toBe('[2026-TEST] 第 3 章习题（1–12 题）')
    expect(d.comments.find((c) => c.id === objection.id)?.objection).toMatchObject({ status: 'approved', decidedBy: 'alice' })
    expect(d.comments.at(-1)?.kind).toBe('decision')
    await expect(decideObjection(ctx, 1, objection.id, false, objection.objection!.fields)).rejects.toThrow('这条异议已经处理过了')
    const local = listManualAssignments(ctx).find((m) => m.id === pulled.id)!
    expect(local.title).toBe('第 3 章习题（1–12 题）')
    expect(local.done).toEqual(done.done)
    expect(local.plaza).toMatchObject({ number: 1, updatedAt: d.item.updatedAt, changedAt: expect.any(String) })
    expect(ctx.events.some((e) => e.type === 'manual-assignments-changed')).toBe(true)
  })

  it('别的电脑上通过的：下次读作业广场时跟着改（刷新之后也读一次）；内容一样时不提示', async () => {
    const { ctx, fake } = await setup(null)
    fake.seed('alice', { ...BLOCK, course: '2026-TEST' })
    const pulled = await pullFromPlaza(ctx, 1)
    // alice 在她的电脑上改了截止时间
    const changed: PlazaBlock = { ...BLOCK, course: '2026-TEST', schedule: { kind: 'weekly', weekdays: [5], time: '22:00' }, updatedAt: '2026-11-03T08:00:00.000Z' }
    fake.gh.issues[0].body = plazaItemBody(changed)
    await followPlazaAfterRefresh(ctx)
    let local = listManualAssignments(ctx).find((m) => m.id === pulled.id)!
    expect(local.schedule).toEqual({ ...changed.schedule, tz: 'Asia/Shanghai' })
    expect(local.plaza).toMatchObject({ updatedAt: changed.updatedAt, changedAt: expect.any(String) })
    // 自己在看板上改过的：那边再改时照样跟着改
    updateManualAssignment(ctx, pulled.id, { title: '我自己起的名字', note: '', courseId: local.courseId, schedule: local.schedule })
    // 内容其实一样（只是又存了一次）：只记下版本，不提示
    const changedAt = local.plaza!.changedAt
    fake.gh.issues[0].body = plazaItemBody({ ...changed, title: '我自己起的名字', note: '', updatedAt: '2026-11-04T08:00:00.000Z' })
    await listPlaza(ctx, { force: true })
    local = listManualAssignments(ctx).find((m) => m.id === pulled.id)!
    expect(local.plaza).toMatchObject({ updatedAt: '2026-11-04T08:00:00.000Z', changedAt })
    // 没有连着的作业时刷新后不读作业广场
    const otherRoot = makeTempDir('plaza-other-')
    try {
      const fake2 = fakeGithub({ tokens: {} })
      await followPlazaAfterRefresh(testContext(otherRoot, { fetch: fake2.fetch, githubApiBase: 'https://api.test' }))
      expect(fake2.gh.calls).toHaveLength(0)
    } finally {
      removeDir(otherRoot)
    }
  })

  it('管理员：处理别人的异议（拒绝）、修改、删除；删掉后不在列表里，拉取的那份还在', async () => {
    const { ctx, fake } = await setup('bob')
    fake.seed('alice', { ...BLOCK, course: '2026-TEST' })
    const pulled = await pullFromPlaza(ctx, 1)
    const d0 = await objectOnPlaza(ctx, 1, { fields: { ...BLOCK, title: '乱改的' }, reason: '我想改' })
    const objection = d0.comments.find((c) => c.kind === 'objection')!

    switchUser(ctx, 'Kevinnb66699')
    const list = await listPlaza(ctx, { force: true })
    expect(list.viewer).toMatchObject({ login: 'Kevinnb66699', admin: true, canWrite: true })
    let d = await decideObjection(ctx, 1, objection.id, false, objection.objection!.fields)
    expect(d.comments.find((c) => c.id === objection.id)?.objection?.status).toBe('rejected')
    expect(d.item.title).toBe(BLOCK.title)
    expect(fake.gh.calls.some((c) => c.method === 'PATCH')).toBe(false)
    d = await editPlazaItem(ctx, 1, { title: BLOCK.title, note: '管理员补充：交 PDF', schedule: WEEKLY })
    expect(d.item.note).toBe('管理员补充：交 PDF')
    expect(listManualAssignments(ctx).find((m) => m.id === pulled.id)?.note).toBe('管理员补充：交 PDF')
    await expect(editPlazaItem(ctx, 1, { title: BLOCK.title, note: '管理员补充：交 PDF', schedule: WEEKLY })).rejects.toThrow('没有改动')
    await closePlazaItem(ctx, 1)
    expect(fake.gh.issues[0].state).toBe('closed')
    expect(fake.gh.calls.at(-1)?.body).toEqual({ state: 'closed', state_reason: 'not_planned' })
    expect((await listPlaza(ctx, { force: true })).items).toEqual([])
    // 看板上的那份还在，只是不再连着
    expect(listManualAssignments(ctx).find((m) => m.id === pulled.id)).toBeTruthy()
    expect(listManualAssignments(ctx).find((m) => m.id === pulled.id)?.plaza).toBeUndefined()
    // 不是管理员：GitHub 也不让改（应用里先拦下）
    fake.seed('alice', { ...BLOCK, course: '2026-TEST' })
    switchUser(ctx, 'bob')
    await expect(closePlazaItem(ctx, 2)).rejects.toThrow('只有发布这条作业的人和作业广场的管理员能做这个')
    expect(fake.gh.issues[1].state).toBe('open')
  })

  it('提出的人改了异议：处理之前改的（和点的时候看到的不一样）不处理；处理之后改的显示当时处理的内容', async () => {
    const { ctx, fake } = await setup('bob')
    const item = { ...BLOCK, course: '2026-TEST' }
    fake.seed('alice', item)
    let d = await objectOnPlaza(ctx, 1, { fields: { ...item, schedule: { kind: 'weekly', weekdays: [5], time: '21:00' } }, reason: '老师说改到周五' })
    const objection = d.comments.find((c) => c.kind === 'objection')!
    const seen = objection.objection!.fields
    // alice 看到了「周四 → 周五」；bob 这时在 GitHub 上把评论改成了别的
    switchUser(ctx, 'alice')
    await plazaDetail(ctx, 1, { force: true })
    const comment = fake.gh.issues[0].comments[0]
    comment.body = plazaObjectionBody(item, { ...item, title: '乱改的', note: '乱写的' }, '老师说改到周五')
    const before = fake.gh.calls.length
    await expect(decideObjection(ctx, 1, objection.id, true, seen)).rejects.toThrow('这条异议刚被提出的人改过')
    expect(fake.gh.calls.slice(before).every((c) => c.method === 'GET')).toBe(true)
    expect(parseItemBlock(fake.gh.issues[0].body)?.title).toBe(item.title)
    // 重新看了（现在的内容）再拒绝：处理结果里记着拒绝的是什么
    d = await plazaDetail(ctx, 1)
    const now = d.comments.find((c) => c.id === objection.id)!.objection!.fields
    expect(now.title).toBe('乱改的')
    d = await decideObjection(ctx, 1, objection.id, false, now)
    expect(d.comments.find((c) => c.id === objection.id)?.objection).toMatchObject({ status: 'rejected', edited: false })
    // 处理之后 bob 又改回「周四 → 周五」：讨论里显示的还是当时拒绝的内容
    comment.body = plazaObjectionBody(item, seen, '老师说改到周五')
    d = await plazaDetail(ctx, 1, { force: true })
    expect(d.comments.find((c) => c.id === objection.id)?.objection).toMatchObject({ status: 'rejected', edited: true, fields: now })
  })

  it('刚改过：读接口没跟上时用写上去的；别人之后又改了（哪怕他电脑上的时间更早）就用读到的，拉取的那份跟着改', async () => {
    // alice 的电脑快 5 分钟
    const { ctx, fake } = await setup('alice', { now: () => new Date(Date.now() + 5 * 60_000) })
    const item = { ...BLOCK, course: '2026-TEST' }
    fake.seed('alice', item)
    const pulled = await pullFromPlaza(ctx, 1)
    await editPlazaItem(ctx, 1, { ...item, note: 'alice 改的' })
    // 读接口还没跟上（读到的还是改之前的）：用写上去的
    const written = fake.gh.issues[0].body
    fake.gh.issues[0].body = plazaItemBody(item)
    expect((await listPlaza(ctx, { force: true })).items[0].note).toBe('alice 改的')
    // 管理员（钟准）之后又改了：他的时间比 alice 写的早，照样用他的
    const admin = { ...item, note: '管理员改的', updatedAt: new Date().toISOString() }
    expect(Date.parse(admin.updatedAt)).toBeLessThan(Date.parse(parseItemBlock(written)!.updatedAt))
    fake.gh.issues[0].body = plazaItemBody(admin)
    expect((await listPlaza(ctx, { force: true })).items[0].note).toBe('管理员改的')
    expect(listManualAssignments(ctx).find((m) => m.id === pulled.id)?.note).toBe('管理员改的')
    expect((await plazaDetail(ctx, 1, { force: true })).item.note).toBe('管理员改的')
    // 又改了一次、读接口一直没跟上：过了一分钟就用读到的
    await editPlazaItem(ctx, 1, { ...item, note: 'alice 又改的' })
    fake.gh.issues[0].body = plazaItemBody(admin)
    expect((await listPlaza(ctx, { force: true })).items[0].note).toBe('alice 又改的')
    const later = Date.now() + 61_000
    const spy = vi.spyOn(Date, 'now').mockReturnValue(later)
    try {
      expect((await listPlaza(ctx, { force: true })).items[0].note).toBe('管理员改的')
    } finally {
      spy.mockRestore()
    }
  })

  it('Token 失效：读的时候不带 Token 再读，发布、评论时说要重新设置', async () => {
    const { ctx, fake } = await setup(null)
    ctx.config.update((c) => {
      c.github = { tokenEnc: ctx.secrets.encrypt('tok-expired'), tokenSource: 'manual', login: 'bob', scopes: ['repo'] }
    })
    fake.seed('alice', BLOCK)
    const list = await listPlaza(ctx)
    expect(list.items).toHaveLength(1)
    expect(list.viewer).toMatchObject({ login: null, canWrite: false, writeHint: 'GitHub Token 无效或已过期，请在设置中重新设置' })
    await expect(commentOnPlaza(ctx, 1, 'hi')).rejects.toThrow('GitHub Token 无效或已过期')
  })

  it('没 Token 时省着读（304 也算次数）：5 分钟内读过的直接用；打开页面、「刷新」时列表和这一条一起读，这一条用列表里的；有 Token 时 30 秒', async () => {
    const { ctx, fake } = await setup(null)
    fake.seed('alice', BLOCK)
    const paths = (from: number): string[] => fake.gh.calls.slice(from).map((c) => c.path)
    const list = `/repos/${PLAZA_REPO}/issues?state=open&per_page=100&page=1`
    const comments = `/repos/${PLAZA_REPO}/issues/1/comments?per_page=100&page=1`
    // 带着 ?item=1 打开页面：列表和这一条一起读，这一条不单独读
    let n = fake.gh.calls.length
    await Promise.all([listPlaza(ctx), plazaDetail(ctx, 1)])
    expect(paths(n)).toEqual([list, comments])
    // 「刷新」：一样
    n = fake.gh.calls.length
    await Promise.all([listPlaza(ctx, { force: true }), plazaDetail(ctx, 1, { force: true })])
    expect(paths(n)).toEqual([list, comments])
    const t0 = Date.now()
    const spy = vi.spyOn(Date, 'now')
    try {
      // 过了一分钟：没 Token 时还不再读；刷新之后（看板上有连着的作业）也不读
      spy.mockReturnValue(t0 + 60_000)
      n = fake.gh.calls.length
      await listPlaza(ctx)
      await plazaDetail(ctx, 1)
      await pullFromPlaza(ctx, 1)
      await followPlazaAfterRefresh(ctx)
      expect(paths(n)).toEqual([])
      // 过了 5 分钟：再读；点开一条还是只多读一次讨论
      spy.mockReturnValue(t0 + 5 * 60_000 + 1)
      await listPlaza(ctx)
      await plazaDetail(ctx, 1)
      expect(paths(n)).toEqual([list, comments])
      // 有 Token：30 秒就重新读，刷新之后每次都读（304 不算次数）
      switchUser(ctx, 'bob')
      spy.mockReturnValue(t0 + 5 * 60_000 + 31_000)
      n = fake.gh.calls.length
      await listPlaza(ctx)
      expect(paths(n)).toContain(list)
      n = fake.gh.calls.length
      await followPlazaAfterRefresh(ctx)
      expect(paths(n)).toContain(list)
    } finally {
      spy.mockRestore()
    }
  })

  it('处理异议、修改、提出异议之前要读到最新的：读不到就报错，不按之前读到的处理；只是看的时候照样显示之前读到的', async () => {
    const { ctx, fake } = await setup('bob')
    const item = { ...BLOCK, course: '2026-TEST' }
    fake.seed('alice', item)
    const d = await objectOnPlaza(ctx, 1, { fields: { ...item, title: '改个名' }, reason: '老师说的' })
    const objection = d.comments.find((c) => c.kind === 'objection')!
    // alice 早就打开过这一条（详情记着：待处理）；之后管理员在别的电脑上拒绝了这条异议
    switchUser(ctx, 'alice')
    await plazaDetail(ctx, 1, { force: true })
    fake.gh.issues[0].comments.push({
      id: 999,
      user: { login: 'Kevinnb66699' },
      author_association: 'OWNER',
      created_at: '2026-11-03T00:00:00Z',
      body: plazaDecisionBody(PLAZA_REPO, 1, objection.id, false, objection.objection!.fields)
    })
    // 这时读接口出错了：不按记着的通过、不改作业、不提异议
    fake.gh.failGet = true
    const before = fake.gh.calls.length
    await expect(decideObjection(ctx, 1, objection.id, true, objection.objection!.fields)).rejects.toThrow('GitHub 暂时出错了（502）')
    await expect(editPlazaItem(ctx, 1, { ...item, note: '改说明' })).rejects.toThrow('GitHub 暂时出错了（502）')
    await expect(objectOnPlaza(ctx, 1, { fields: { ...item, note: '改说明' }, reason: '理由' })).rejects.toThrow('GitHub 暂时出错了（502）')
    expect(fake.gh.calls.slice(before).filter((c) => c.method !== 'GET')).toEqual([])
    expect(parseItemBlock(fake.gh.issues[0].body)?.title).toBe(item.title)
    expect((await plazaDetail(ctx, 1, { force: true })).stale).toMatch(/502/)
  })

  it('提出异议时这条又改过：只提自己改了的那几项，别人刚改的不改回去', async () => {
    expect(rebaseFields({ ...BLOCK, note: '新的' }, BLOCK, { ...BLOCK, title: '改名' })).toEqual({ title: '改名', note: '新的', schedule: BLOCK.schedule })
    const { ctx, fake } = await setup('bob')
    const item = { ...BLOCK, course: '2026-TEST' }
    fake.seed('alice', item)
    const seen = (await plazaDetail(ctx, 1)).item
    // bob 打开「提出异议」（表单按 seen 填好），改名称、写理由的时候 alice 改了说明
    fake.gh.issues[0].body = plazaItemBody({ ...item, note: 'alice 刚改的说明', updatedAt: '2026-11-05T08:00:00.000Z' })
    const d = await objectOnPlaza(ctx, 1, { fields: { title: '改个名', note: seen.note, schedule: seen.schedule }, reason: '老师说的', seen })
    const o = d.comments.find((c) => c.kind === 'objection')!.objection!
    expect(o.fields).toEqual({ title: '改个名', note: 'alice 刚改的说明', schedule: item.schedule })
    expect(o.base).toBe('2026-11-05T08:00:00.000Z')
    expect(fake.gh.issues[0].comments[0].body).toContain('建议修改名称\n')
    // 自己改的那一项 alice 已经改成一样的了：没有要改的
    await expect(objectOnPlaza(ctx, 1, { fields: { title: seen.title, note: 'alice 刚改的说明', schedule: seen.schedule }, reason: '一样', seen })).rejects.toThrow('和现在的内容一样')
    await expect(objectOnPlaza(ctx, 1, { fields: { ...item, title: '再改' }, reason: '理由', seen: { title: '' } as never })).rejects.toThrow('格式不对')
  })

  it('发布时没收到回复（超时、读不出来）：再点一次发布先找上次发上去的，连上它，不发第二条', async () => {
    const { ctx, fake } = await setup('bob')
    const linked = (id: string): unknown => listManualAssignments(ctx).find((x) => x.id === id)?.plaza
    const m = createManualAssignment(ctx, { title: '课本 P23', note: '', courseId: 'student__2026-TEST', schedule: WEEKLY })
    fake.gh.lostReply = true
    await expect(publishToPlaza(ctx, m.id)).rejects.toThrow('无法连接 GitHub')
    expect(fake.gh.issues).toHaveLength(1)
    expect(linked(m.id)).toBeUndefined()
    expect((await publishToPlaza(ctx, m.id)).number).toBe(1)
    expect(fake.gh.calls.filter((c) => c.method === 'POST')).toHaveLength(1)
    expect(linked(m.id)).toMatchObject({ number: 1 })
    // 回复读不出来：说已经发布了；再点一次也是连上那一条
    const m2 = createManualAssignment(ctx, { title: '实验报告', note: '', courseId: 'student__2026-TEST', schedule: WEEKLY })
    fake.gh.badBody = true
    await expect(publishToPlaza(ctx, m2.id)).rejects.toThrow('已经发布了，但 GitHub 返回的内容读不出来')
    expect((await publishToPlaza(ctx, m2.id)).number).toBe(2)
    expect(fake.gh.issues).toHaveLength(2)
    expect(linked(m2.id)).toMatchObject({ number: 2 })
    // 上次真的没发上去：照常发
    const m3 = createManualAssignment(ctx, { title: '第三个', note: '', courseId: 'student__2026-TEST', schedule: WEEKLY })
    fake.gh.offline = true
    await expect(publishToPlaza(ctx, m3.id)).rejects.toThrow('无法连接 GitHub')
    fake.gh.offline = false
    expect((await publishToPlaza(ctx, m3.id)).number).toBe(3)
    expect(fake.gh.issues).toHaveLength(3)
  })

  it('自己发布的在别处被删掉了（管理员删的、别的电脑上删的）：打开它时看板上的那份不再连着，能重新发布；拉取的那份还连着', async () => {
    const { ctx, fake } = await setup('bob')
    const m = createManualAssignment(ctx, { title: '课本 P23', note: '', courseId: 'student__2026-TEST', schedule: WEEKLY })
    await publishToPlaza(ctx, m.id)
    fake.seed('alice', { ...BLOCK, course: '2026-TEST' })
    const pulled = await pullFromPlaza(ctx, 2)
    fake.gh.issues[0].state = 'closed'
    fake.gh.issues[1].state = 'closed'
    expect((await plazaDetail(ctx, 1, { force: true })).item.state).toBe('closed')
    expect(listManualAssignments(ctx).find((x) => x.id === m.id)?.plaza).toBeUndefined()
    expect((await plazaDetail(ctx, 2, { force: true })).item.state).toBe('closed')
    expect(listManualAssignments(ctx).find((x) => x.id === pulled.id)?.plaza).toMatchObject({ number: 2 })
    expect((await publishToPlaza(ctx, m.id)).number).toBe(3)
  })

  it('跟着作业广场改一次性作业的截止时间：完成了的照样完成（改到已经过了的时间、截止之后又延期都是）', async () => {
    let clock = Date.parse('2026-11-05T12:00:00.000Z')
    const { ctx, fake } = await setup(null, { now: () => new Date(clock) })
    const fri = '2026-11-06T13:00:00.000Z'
    const item = { ...BLOCK, course: '2026-TEST', schedule: { kind: 'once', deadline: fri } as ManualSchedule }
    fake.seed('alice', item)
    const pulled = await pullFromPlaza(ctx, 1)
    // 周四就做完了（提前完成）
    const doneAt = setManualDone(ctx, pulled.id, fri, true).done[fri]
    // 异议通过了：其实是周三截止的（已经过了）
    const wed = '2026-11-04T13:00:00.000Z'
    fake.gh.issues[0].body = plazaItemBody({ ...item, schedule: { kind: 'once', deadline: wed }, updatedAt: '2026-11-05T13:00:00.000Z' })
    await listPlaza(ctx, { force: true })
    let local = listManualAssignments(ctx).find((x) => x.id === pulled.id)!
    expect(local.done).toEqual({ [wed]: doneAt })
    expect(manualCards(local, new Date(clock))[0]).toMatchObject({ state: 'done', deadline: wed })
    // 截止时间过了以后又延期到下周：还是完成的
    clock = Date.parse('2026-11-07T12:00:00.000Z')
    const next = '2026-11-13T13:00:00.000Z'
    fake.gh.issues[0].body = plazaItemBody({ ...item, schedule: { kind: 'once', deadline: next }, updatedAt: '2026-11-07T13:00:00.000Z' })
    await listPlaza(ctx, { force: true })
    local = listManualAssignments(ctx).find((x) => x.id === pulled.id)!
    expect(local.done).toEqual({ [next]: doneAt })
    expect(manualCards(local, new Date(clock))[0]).toMatchObject({ state: 'done', deadline: next })
  })

  // ---------------- #44：作业广场上每周的时间是北京时间 ----------------

  it('#44 在洛杉矶：拉取每周的作业按北京时间截止；发布时换成北京时间（星期几跟着变），看板上的这份同一个时刻截止、不提示「已按作业广场更新」', async () => {
    await inZone('America/Los_Angeles', async () => {
      // 2026-11-10 周二 12:00（洛杉矶，冬令时 UTC-8）
      const now = new Date('2026-11-10T20:00:00.000Z')
      const { ctx, fake } = await setup('bob', { now: () => now })
      fake.seed('alice', { ...BLOCK, course: '2026-TEST', schedule: WEEKLY })
      const pulled = await pullFromPlaza(ctx, 1)
      expect(pulled.schedule).toEqual({ ...WEEKLY, tz: 'Asia/Shanghai' })
      // 北京周四 21:00 = 洛杉矶周四 05:00
      expect(manualCards(pulled, now)[0].deadline).toBe('2026-11-12T13:00:00.000Z')

      // 自己添加的（洛杉矶周四 21:00）发布：作业广场上是北京周五 13:00
      const m = createManualAssignment(ctx, { title: '实验报告', note: '', courseId: 'student__2026-TEST', schedule: WEEKLY })
      const due = manualCards(m, now)[0].deadline
      expect(due).toBe('2026-11-13T05:00:00.000Z')
      expect(plazaPublishNote(m.schedule, now)).toBe('作业广场按北京时间：每周五 13:00（就是这台电脑上的每周四 21:00）。发布后你看板上的这份也按北京时间算，截止的时刻不变。')
      const item = await publishToPlaza(ctx, m.id)
      expect(item.schedule).toEqual({ kind: 'weekly', weekdays: [5], time: '13:00' })
      expect(parseItemBlock(fake.gh.issues[1].body)?.schedule).toEqual({ kind: 'weekly', weekdays: [5], time: '13:00' })
      expect(fake.gh.issues[1].body).toContain('**截止**：每周五 13:00（北京时间）')
      let local = listManualAssignments(ctx).find((x) => x.id === m.id)!
      expect(local.schedule).toEqual({ kind: 'weekly', weekdays: [5], time: '13:00', tz: 'Asia/Shanghai' })
      expect(local.since).toBe(m.since)
      expect(manualCards(local, now)[0].deadline).toBe(due)
      // 再读作业广场：对得上，什么都不改
      await listPlaza(ctx, { force: true })
      local = listManualAssignments(ctx).find((x) => x.id === m.id)!
      expect(local.schedule).toEqual({ kind: 'weekly', weekdays: [5], time: '13:00', tz: 'Asia/Shanghai' })
      expect(local.plaza?.changedAt).toBeUndefined()

      // 发布的人改了时间（北京周六、周日 09:00）：拉取的那份按北京时间跟着改
      const changed: PlazaBlock = { ...BLOCK, course: '2026-TEST', schedule: { kind: 'weekly', weekdays: [0, 6], time: '09:00' }, updatedAt: '2026-11-10T21:00:00.000Z' }
      fake.gh.issues[0].body = plazaItemBody(changed)
      await listPlaza(ctx, { force: true })
      const followed = listManualAssignments(ctx).find((x) => x.id === pulled.id)!
      expect(followed.schedule).toEqual({ kind: 'weekly', weekdays: [0, 6], time: '09:00', tz: 'Asia/Shanghai' })
      // 北京周六 09:00 = 洛杉矶周五 17:00
      expect(manualCards(followed, now)[0].deadline).toBe('2026-11-14T01:00:00.000Z')
    })
  })

  it('#44 在北京发布：星期几和时间不变（和以前一样）', async () => {
    await inZone('Asia/Shanghai', async () => {
      const now = new Date('2026-11-10T04:00:00.000Z')
      const { ctx } = await setup('bob', { now: () => now })
      const m = createManualAssignment(ctx, { title: '周练', note: '', courseId: 'student__2026-TEST', schedule: WEEKLY })
      expect(plazaPublishNote(m.schedule, now)).toBeNull()
      expect((await publishToPlaza(ctx, m.id)).schedule).toEqual(WEEKLY)
      expect(listManualAssignments(ctx).find((x) => x.id === m.id)?.schedule).toEqual({ ...WEEKLY, tz: 'Asia/Shanghai' })
    })
  })

  it('#44 这一版之前拉取的副本（每周的按本机时间存着）：读作业广场时改成按北京时间算，完成记录照旧；自己改过时间的不动', async () => {
    await inZone('America/Los_Angeles', async () => {
      const now = new Date('2026-11-10T20:00:00.000Z')
      const { ctx, fake } = await setup(null, { now: () => now })
      fake.seed('alice', { ...BLOCK, course: '2026-TEST', schedule: WEEKLY })
      fake.seed('alice', { ...BLOCK, title: '第 4 章习题', course: '2026-TEST', schedule: WEEKLY })
      const link = (number: number) => ({ repo: PLAZA_REPO, number, updatedAt: BLOCK.updatedAt })
      const same = createManualAssignment(ctx, { title: BLOCK.title, note: BLOCK.note, courseId: 'student__2026-TEST', schedule: WEEKLY }, link(1))
      const edited = createManualAssignment(ctx, { title: '第 4 章习题', note: BLOCK.note, courseId: 'student__2026-TEST', schedule: { kind: 'weekly', weekdays: [5], time: '22:00' } }, link(2))
      const done = { '2026-11-05T21:00': '2026-11-05T20:00:00.000Z' }
      const file = join(ctx.paths.userData, 'manual-assignments.json')
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { items: { id: string; done: Record<string, string> }[] }
      raw.items.find((i) => i.id === same.id)!.done = done
      writeFileSync(file, JSON.stringify(raw))
      const fresh = testContext(root, { fetch: fake.fetch, githubApiBase: 'https://api.test', now: () => now })
      await listPlaza(fresh)
      const a = listManualAssignments(fresh).find((x) => x.id === same.id)!
      expect(a.schedule).toEqual({ ...WEEKLY, tz: 'Asia/Shanghai' })
      expect(a.done).toEqual(done)
      expect(a.plaza?.changedAt).toBeUndefined()
      expect(manualCards(a, now)[0].deadline).toBe('2026-11-12T13:00:00.000Z')
      expect(listManualAssignments(fresh).find((x) => x.id === edited.id)?.schedule).toEqual({ kind: 'weekly', weekdays: [5], time: '22:00' })
    })
  })

  it('#44 北京时间的写法：GitHub 上的正文、看板和作业广场之间换来换去', () => {
    expect(plazaScheduleText(WEEKLY)).toBe('每周四 21:00（北京时间）')
    expect(plazaScheduleText({ kind: 'once', deadline: '2026-11-20T13:00:00.000Z' })).toBe('2026年11月20日 21:00（北京时间）')
    expect(manualSchedule(WEEKLY)).toEqual({ ...WEEKLY, tz: 'Asia/Shanghai' })
    expect(plazaSchedule({ ...WEEKLY, tz: 'Asia/Shanghai' }, new Date())).toEqual(WEEKLY)
    // 隐藏块里的每周作业不带 tz（读的时候不认）
    expect(readPlazaFields({ title: 'x', note: '', schedule: { ...WEEKLY, tz: 'America/Los_Angeles' } })?.schedule).toEqual(WEEKLY)
  })

  // ---------------- #47：删除讨论里的评论 ----------------

  it('#47 谁能删：自己发的评论、自己还没处理的异议（撤回）；处理过的异议、处理结果只有管理员；没 Token 都不能', () => {
    const me = { login: 'Bob', admin: false, canWrite: true }
    const comment = { author: 'bob', kind: 'comment' as const }
    const objection = (status: 'pending' | 'approved' | 'rejected') => ({ author: 'bob', kind: 'objection' as const, objection: { status } as never })
    expect(canDeleteComment(me, comment)).toBe(true)
    expect(canDeleteComment(me, { ...comment, author: 'alice' })).toBe(false)
    expect(canDeleteComment(me, objection('pending'))).toBe(true)
    expect(withdrawsObjection(me, objection('pending'))).toBe(true)
    expect(canDeleteComment(me, objection('approved'))).toBe(false)
    expect(canDeleteComment(me, { author: 'bob', kind: 'decision' })).toBe(false)
    expect(canDeleteComment({ ...me, admin: true }, { author: 'alice', kind: 'decision' })).toBe(true)
    expect(withdrawsObjection({ login: 'admin' }, objection('pending'))).toBe(false)
    expect(canDeleteComment({ login: null, admin: false, canWrite: false }, comment)).toBe(false)
    expect(canDeleteComment({ ...me, canWrite: false }, comment)).toBe(false)
  })

  it('#47 删掉处理结果的提示：那条异议还在、没有别的处理结果时才说它会变回待处理', () => {
    const objection = { id: 1, kind: 'objection' as const }
    const decision = (id: number, target = 1) => ({ id, kind: 'decision' as const, decision: { objection: target, approve: true } })
    expect(reopensObjection([objection, decision(2)], decision(2))).toBe(true)
    // 异议已经删掉了（讨论里写「一条已删掉的异议」）
    expect(reopensObjection([decision(2)], decision(2))).toBe(false)
    // 还有别的处理结果（先拒绝、后来又通过）
    expect(reopensObjection([objection, decision(2), decision(3)], decision(3))).toBe(false)
    expect(reopensObjection([objection, decision(2), decision(3)], decision(2))).toBe(false)
    // 处理别的异议的不算
    expect(reopensObjection([objection, decision(2), decision(3, 9)], decision(2))).toBe(true)
    expect(reopensObjection([objection], objection)).toBe(false)
  })

  it('#47 删除：自己的评论、撤回自己的异议；别人的不能（不发请求）；处理过的只有管理员能删，删掉处理结果后异议变回待处理', async () => {
    const { ctx, fake } = await setup('bob')
    fake.seed('alice', { ...BLOCK, course: '2026-TEST' })
    let d = await commentOnPlaza(ctx, 1, '第 5 题是什么意思？')
    const mine = d.comments[0]
    switchUser(ctx, 'alice')
    d = await commentOnPlaza(ctx, 1, '看课本 P45')
    const hers = d.comments.at(-1)!
    switchUser(ctx, 'bob')
    await expect(deletePlazaComment(ctx, 1, hers.id)).rejects.toThrow('只能删除自己发的评论')
    expect(fake.gh.calls.some((c) => c.method === 'DELETE')).toBe(false)
    d = await deletePlazaComment(ctx, 1, mine.id)
    expect(d.comments.map((c) => c.id)).toEqual([hers.id])
    expect(d.item.comments).toBe(1)
    expect(fake.gh.issues[0].comments.map((c) => c.id)).toEqual([hers.id])
    expect(fake.gh.calls.find((c) => c.method === 'DELETE')).toMatchObject({ path: `/repos/${PLAZA_REPO}/issues/comments/${mine.id}`, auth: 'bob', status: 204 })
    // 已经不在了（别处删掉了）：也算删掉了
    await expect(deletePlazaComment(ctx, 1, mine.id)).resolves.toMatchObject({ comments: [{ id: hers.id }] })
    await expect(deletePlazaComment(ctx, 1, -1)).rejects.toThrow('找不到这条评论')

    // 撤回自己还没处理的异议
    const fields = { title: '第 3 章习题（1–12 题）', note: BLOCK.note, schedule: WEEKLY }
    d = await objectOnPlaza(ctx, 1, { fields, reason: '加了两题' })
    const first = d.comments.find((c) => c.kind === 'objection')!
    d = await deletePlazaComment(ctx, 1, first.id)
    expect(d.comments.some((c) => c.kind === 'objection')).toBe(false)

    // 处理过的：提出的人、发布的人（不是管理员）都不能删
    d = await objectOnPlaza(ctx, 1, { fields, reason: '真的加了两题' })
    const second = d.comments.find((c) => c.kind === 'objection')!
    switchUser(ctx, 'alice')
    d = await decideObjection(ctx, 1, second.id, false, second.objection!.fields)
    const decision = d.comments.find((c) => c.kind === 'decision')!
    await expect(deletePlazaComment(ctx, 1, decision.id)).rejects.toThrow('处理结果只有作业广场的管理员能删除')
    switchUser(ctx, 'bob')
    await expect(deletePlazaComment(ctx, 1, second.id)).rejects.toThrow('这条异议已经处理过了，只有作业广场的管理员能删除')
    expect(fake.gh.calls.filter((c) => c.method === 'DELETE')).toHaveLength(2)

    // 管理员：删掉处理结果，那条异议变回待处理；别人的评论也能删
    switchUser(ctx, 'Kevinnb66699')
    d = await deletePlazaComment(ctx, 1, decision.id)
    expect(d.comments.find((c) => c.id === second.id)?.objection?.status).toBe('pending')
    d = await deletePlazaComment(ctx, 1, hers.id)
    expect(d.comments.map((c) => c.id)).toEqual([second.id])
    // 处理过的异议：管理员删掉后处理结果留着
    d = await decideObjection(ctx, 1, second.id, false, second.objection!.fields)
    d = await deletePlazaComment(ctx, 1, second.id)
    expect(d.comments.map((c) => c.kind)).toEqual(['decision'])
  })

  it('#47 刚删掉的：GitHub 的读接口还读得到时也不显示（一分钟后按读到的）；GitHub 不让删时说清楚；没 Token 不能删', async () => {
    const { ctx, fake } = await setup('bob')
    fake.seed('alice', { ...BLOCK, course: '2026-TEST' })
    await commentOnPlaza(ctx, 1, '一')
    let d = await commentOnPlaza(ctx, 1, '二')
    fake.gh.lagDeletes = true
    d = await deletePlazaComment(ctx, 1, d.comments[0].id)
    expect(d.comments.map((c) => c.text)).toEqual(['二'])
    expect((await plazaDetail(ctx, 1, { force: true })).comments.map((c) => c.text)).toEqual(['二'])
    expect((await listPlaza(ctx)).items[0].comments).toBe(1)
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    try {
      expect((await plazaDetail(ctx, 1, { force: true })).comments.map((c) => c.text)).toEqual(['一', '二'])
    } finally {
      spy.mockRestore()
    }
    fake.gh.denyDelete = true
    await expect(deletePlazaComment(ctx, 1, d.comments[0].id)).rejects.toThrow('GitHub 不让删除这条：只有发表的人和作业广场的管理员能删除')
    switchUser(ctx, null)
    await expect(deletePlazaComment(ctx, 1, d.comments[0].id)).rejects.toThrow(/连接 GitHub Token/)
  })

  it('#47 删掉了、接着重新读讨论读不到：显示之前读到的，里面也没有删掉的那条（评论数减一；删掉处理结果时异议变回待处理）', async () => {
    const { ctx, fake } = await setup('bob')
    fake.seed('alice', { ...BLOCK, course: '2026-TEST' })
    await commentOnPlaza(ctx, 1, '一')
    let d = await commentOnPlaza(ctx, 1, '二')
    expect((await listPlaza(ctx, { force: true })).items[0].comments).toBe(2)
    fake.gh.failGetAfterDelete = true
    d = await deletePlazaComment(ctx, 1, d.comments[0].id)
    expect(d.stale).toBeTruthy()
    expect(d.comments.map((c) => c.text)).toEqual(['二'])
    expect(d.item.comments).toBe(1)
    expect((await listPlaza(ctx)).items[0].comments).toBe(1)
    expect((await plazaDetail(ctx, 1)).comments.map((c) => c.text)).toEqual(['二'])

    // 管理员删掉处理结果：读不到最新的时，之前读到的里那条异议也变回待处理
    fake.gh.failGet = false
    fake.gh.failGetAfterDelete = false
    d = await objectOnPlaza(ctx, 1, { fields: { title: '第 3 章习题（1–12 题）', note: BLOCK.note, schedule: WEEKLY }, reason: '加了两题' })
    const objection = d.comments.find((c) => c.kind === 'objection')!
    switchUser(ctx, 'alice')
    d = await decideObjection(ctx, 1, objection.id, false, objection.objection!.fields)
    const decision = d.comments.find((c) => c.kind === 'decision')!
    switchUser(ctx, 'Kevinnb66699')
    fake.gh.failGetAfterDelete = true
    d = await deletePlazaComment(ctx, 1, decision.id)
    expect(d.stale).toBeTruthy()
    expect(d.comments.map((c) => c.kind)).toEqual(['comment', 'objection'])
    expect(d.comments.find((c) => c.id === objection.id)?.objection).toMatchObject({ status: 'pending', decidedBy: null })
  })
})

/** 在这个时区里跑（process.env.TZ，跑完换回来） */
async function inZone(tz: string, fn: () => Promise<void>): Promise<void> {
  const prev = process.env.TZ
  process.env.TZ = tz
  try {
    await fn()
  } finally {
    if (prev === undefined) delete process.env.TZ
    else process.env.TZ = prev
  }
}

describe('列表里离开的行', () => {
  type Row = { item: number; leaving: boolean }
  const rows = (ns: number[], leaving: number[] = []): Row[] => ns.map((item) => ({ item, leaving: leaving.includes(item) }))
  const k = (n: number): number => n

  it('不在新列表里的留在原来的位置、标上 leaving；还在离开的接着离开；又回来的不算离开', async () => {
    // 动态导入（路径不是字面量：渲染层文件不属于 tsconfig.node.json 的类型检查范围）
    const R = '../src/renderer/src/'
    const { withLeaving } = (await import(R + 'lib/leavingRows')) as { withLeaving(prev: Row[], next: number[], key: (n: number) => number): Row[] }
    expect(withLeaving(rows([5, 4, 3, 2]), [5, 3], k)).toEqual(rows([5, 4, 3, 2], [4, 2]))
    expect(withLeaving(rows([5, 4]), [6, 4], k)).toEqual(rows([5, 6, 4], [5]))
    expect(withLeaving(rows([5, 4, 3], [4]), [5], k)).toEqual(rows([5, 4, 3], [4, 3]))
    expect(withLeaving(rows([5, 4], [4]), [5, 4], k)).toEqual(rows([5, 4]))
    expect(withLeaving([], [2, 1], k)).toEqual(rows([2, 1]))
  })
})
