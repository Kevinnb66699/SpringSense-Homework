// AI 检查：收集要发送的文件（只发你改过 / 新建的文本文件，有上限）、提示词、第一次确认、JSON 模式、解析回复、报错和取消
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Course } from '@shared/types'
import {
  aiCheckPreview,
  buildCheckMessages,
  cancelAiCheck,
  changedAssignmentFiles,
  FILE_MAX_CHARS,
  FILES_MAX,
  normalizeCheckResult,
  PREVIEW_FILES_MAX,
  readCheckFiles,
  runAiCheck,
  sendOrder,
  setAiCheckExclude,
  TOTAL_MAX_CHARS
} from '../src/main/core/aiCheck'
import { notebookText } from '../src/main/core/notebook'
import type { AppContext } from '../src/main/core/context'
import { removeCourse } from '../src/main/core/courses'
import { syncCourse } from '../src/main/core/sync'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, writeLocal } from './helpers/fixtures'

const ID = 'student__2026-TEST'
const KEY = `${ID}/assignment-01`
const README = '# 作业 1：万有引力\n\n1. 推导开普勒第三定律\n2. 计算同步卫星轨道半径\n\n提交：answer.md，图片放 assets/\n'
const COURSE_FILES = {
  'assignment-01/README.md': README,
  'assignment-01/template.md': '# 模板\n',
  'assignment-02/README.md': '# 作业 2\n'
}

interface Call {
  url: string
  auth: string | undefined
  body: { model: string; temperature?: number; response_format?: unknown; messages: { role: string; content: string }[] }
  signal: AbortSignal | undefined
}

const REPLY = {
  verdict: 'needs_work',
  summary: '两道题都做了，第 2 题缺少推导过程。',
  checklist: [
    { requirement: '推导开普勒第三定律', status: 'met', note: null },
    { requirement: '计算同步卫星轨道半径', status: 'partly', note: '只有结果' },
    { requirement: '提交 answer.md', status: 'met' }
  ],
  suggestions: [{ file: 'answer.md', text: '第 2 题补上推导步骤。' }, { file: null, text: '图片加上说明。' }]
}

/** 假的 AI：reply 可以返回 Response 或任意对象（序列化成 content），或 'hang' 一直不回（直到被取消） */
function fakeAi(reply: (call: Call) => unknown = () => REPLY) {
  const calls: Call[] = []
  const fn = async (url: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const call: Call = { url: String(url), auth: (init.headers as Record<string, string>).Authorization, body: JSON.parse(String(init.body)), signal: init.signal ?? undefined }
    calls.push(call)
    const r = reply(call)
    if (r === 'hang')
      return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    if (r instanceof Response) return r
    if (r instanceof Error) throw r
    return Response.json({ choices: [{ message: { content: typeof r === 'string' ? r : JSON.stringify(r) }, finish_reason: 'stop' }] })
  }
  return { fetch: fn as typeof fetch, calls }
}

function setKey(ctx: AppContext, key: string | null = 'sk-official'): void {
  ctx.config.update((c) => {
    c.deepseek.apiKeyEnc = key ? ctx.secrets.encrypt(key) : null
  })
}

function useRelay(ctx: AppContext, opts: { key?: string | null; jsonMode?: boolean; baseUrl?: string } = {}): void {
  ctx.config.update((c) => {
    c.deepseek.providers = [
      {
        id: 'relay',
        name: '学校中转站',
        baseUrl: opts.baseUrl ?? 'https://relay.example.com/v1',
        model: 'gpt-4o-mini',
        apiKeyEnc: opts.key === null ? null : ctx.secrets.encrypt(opts.key ?? 'sk-relay'),
        jsonMode: opts.jsonMode ?? true
      }
    ]
    c.deepseek.providerId = 'relay'
  })
}

const STUDENT = { GIT_AUTHOR_NAME: 'Test Student', GIT_AUTHOR_EMAIL: 'student@example.com', GIT_COMMITTER_NAME: 'Test Student', GIT_COMMITTER_EMAIL: 'student@example.com' }

let root = ''
afterEach(() => removeDir(root))

async function setup(reply?: (call: Call) => unknown, opts: { aiRelayUrl?: string } = {}): Promise<{ ctx: AppContext; course: Course; ai: ReturnType<typeof fakeAi> }> {
  root = makeTempDir('ai-check-')
  const fx = await createCourseFixture(root, COURSE_FILES)
  const ai = fakeAi(reply)
  const ctx = testContext(root, { fetch: ai.fetch, aiRelayUrl: opts.aiRelayUrl })
  const course = await cloneFixtureCourse(ctx, fx, ID)
  return { ctx, course, ai }
}

describe('要发送的文件', () => {
  it('只取这份作业里你改过、新建的文件（已提交和没提交的都算）；老师的原文件、别的作业、.DS_Store、被忽略的不算', async () => {
    const { ctx, course } = await setup()
    writeLocal(course, { 'assignment-01/answer.md': '我的答案' })
    await git(course.localPath, ['add', '-A'])
    await git(course.localPath, ['commit', '-m', 'answer'], STUDENT)
    writeLocal(course, {
      'assignment-01/template.md': '# 模板\n我改了\n',
      'assignment-01/notes/草稿.txt': '草稿',
      'assignment-01/.DS_Store': '\0\0',
      'assignment-01/.gitignore': 'build/\n',
      'assignment-01/build/out.txt': 'x',
      'assignment-02/answer.md': '别的作业'
    })
    expect(await changedAssignmentFiles(ctx, course, 'assignment-01', 'assignment-01/README.md')).toEqual([
      'assignment-01/.gitignore',
      'assignment-01/answer.md',
      'assignment-01/notes/草稿.txt',
      'assignment-01/template.md'
    ])
  })

  it('课程库后来更新、还没合并进来的文件不算你改的', async () => {
    root = makeTempDir('ai-check-')
    const fx = await createCourseFixture(root, COURSE_FILES)
    const ctx = testContext(root)
    const course = await cloneFixtureCourse(ctx, fx, ID)
    await fx.teacherCommit({ 'assignment-01/hint.md': '提示' }, 'hint')
    await git(course.localPath, ['fetch', 'upstream'])
    writeLocal(course, { 'assignment-01/answer.md': 'a' })
    expect(await changedAssignmentFiles(ctx, course, 'assignment-01', 'assignment-01/README.md')).toEqual(['assignment-01/answer.md'])
  })

  it('老师推到作业库里的评语文件（刷新时合并到了本地）不是你写的，不发；老师批注过的你的答案照样发', async () => {
    root = makeTempDir('ai-check-')
    const fx = await createCourseFixture(root, COURSE_FILES)
    const ctx = testContext(root)
    const course = await cloneFixtureCourse(ctx, fx, ID)
    writeLocal(course, { 'assignment-01/answer.md': '我的答案\n' })
    await git(course.localPath, ['add', '-A'])
    await git(course.localPath, ['commit', '-m', 'answer'], STUDENT)
    await git(course.localPath, ['push', 'origin', 'HEAD:main'])
    // 老师批改：写了评语文件，也在你的答案里批注了一句，直接推到你的作业库
    const grader = join(root, 'grader')
    await git(root, ['clone', fx.originBare, grader])
    writeFileSync(join(grader, 'assignment-01/REVIEW.md'), '批改意见\n')
    writeFileSync(join(grader, 'assignment-01/answer.md'), '我的答案\n> 老师：再想想\n')
    await git(grader, ['add', '-A'])
    await git(grader, ['commit', '-m', 'assignment-01 review'])
    await git(grader, ['push', 'origin', 'HEAD:main'])
    expect(await syncCourse(ctx, course.id)).toMatchObject({ ok: true, originCommits: 1 })
    expect(await changedAssignmentFiles(ctx, course, 'assignment-01', 'assignment-01/README.md')).toEqual(['assignment-01/answer.md'])
  })

  it('没有课程库时没法比较：取作业文件夹里除 README 外的所有文件；README 被你改过时也发', async () => {
    const { ctx, course } = await setup()
    const noUpstream = { ...course, upstreamUrl: null }
    writeLocal(course, { 'assignment-01/answer.md': 'a' })
    expect(await changedAssignmentFiles(ctx, noUpstream, 'assignment-01', 'assignment-01/README.md')).toEqual(['assignment-01/answer.md', 'assignment-01/template.md'])
    writeLocal(course, { 'assignment-01/README.md': README + '\n我的答案写在这里\n' })
    expect(await changedAssignmentFiles(ctx, noUpstream, 'assignment-01', 'assignment-01/README.md')).toEqual([
      'assignment-01/answer.md',
      'assignment-01/README.md',
      'assignment-01/template.md'
    ])
  })

  it('没有课程库、作业文件夹里没有 README：你自己的 .md 不当作业要求，照样作为你的文件发送', async () => {
    const { ctx, course, ai } = await setup()
    setKey(ctx)
    writeLocal(course, { 'hw-own/answer.md': '# 第一版答案\n' })
    await git(course.localPath, ['add', '-A'])
    await git(course.localPath, ['commit', '-m', 'answer'], STUDENT)
    writeLocal(course, { 'hw-own/answer.md': '# 第一版答案\n\n第 2 题：r = 4.2 × 10⁷ m\n' })
    ctx.config.update((c) => {
      c.courses = c.courses.map((x) => ({ ...x, upstreamUrl: null, upstreamSource: null }))
    })
    const preview = await aiCheckPreview(ctx, `${ID}/hw-own`)
    expect(preview.readme).toBeNull()
    expect(preview.files).toEqual([{ path: 'hw-own/answer.md', size: expect.any(Number), send: 'full' }])

    await runAiCheck(ctx, `${ID}/hw-own`, { consent: true })
    const user = ai.calls[0].body.messages[1].content
    expect(user).toContain('作业要求：（这份作业没有 README')
    expect(user).not.toContain('作业要求（README')
    expect(user).toContain('=== 文件：hw-own/answer.md ===\n<<<\n# 第一版答案\n\n第 2 题：r = 4.2 × 10⁷ m\n\n>>>')

    // 名字是 README 的还是作业要求（没改过就不再作为你的文件重复发送）
    const a1 = await aiCheckPreview(ctx, KEY)
    expect(a1.readme).toBe('assignment-01/README.md')
    expect(a1.files.map((f) => f.path)).toEqual(['assignment-01/template.md'])
  })

  it('读取：根目录的文件先分额度、同一层按路径；二进制不发（看扩展名就知道的不读）；单个文件超过上限只发前面一部分；总量超了后面的不发；已删除的、符号链接不读', async () => {
    const { course } = await setup()
    const dir = join(course.localPath, 'assignment-01')
    mkdirSync(join(dir, 'assets'), { recursive: true })
    writeFileSync(join(dir, 'assets', 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]))
    writeFileSync(join(dir, 'assets', 'raw.bin'), Buffer.from([1, 2, 0, 3]))
    // 读不了的图片：看扩展名就知道不是文本，不去读它（读了会因为没有权限被跳过）
    chmodSync(join(dir, 'assets', 'pic.png'), 0)
    writeFileSync(join(dir, 'a.md'), '\uFEFF短答案')
    writeFileSync(join(dir, 'b.md'), 'b'.repeat(FILE_MAX_CHARS + 10))
    writeFileSync(join(dir, 'c.md'), 'c'.repeat(FILE_MAX_CHARS))
    writeFileSync(join(dir, 'd.md'), 'd'.repeat(FILE_MAX_CHARS))
    writeFileSync(join(dir, 'e.md'), 'e'.repeat(100))
    writeFileSync(join(dir, 'f.md'), 'f'.repeat(FILE_MAX_CHARS))
    writeFileSync(join(root, 'secret.txt'), 'SECRET')
    symlinkSync(join(root, 'secret.txt'), join(dir, 'link.txt'))
    const files = await readCheckFiles(course, 'assignment-01', [
      'assignment-01/a.md',
      'assignment-01/assets/pic.png',
      'assignment-01/assets/raw.bin',
      'assignment-01/b.md',
      'assignment-01/c.md',
      'assignment-01/d.md',
      'assignment-01/e.md',
      'assignment-01/f.md',
      'assignment-01/gone.md',
      'assignment-01/link.txt'
    ])
    chmodSync(join(dir, 'assets', 'pic.png'), 0o644)
    const summary = files.map((f) => [f.path.slice('assignment-01/'.length), f.send, f.text?.length ?? null])
    // 按路径分额度：a、b（只发前 2 万字）、c 发完还剩 19997 字，d 只发这么多，后面的 e、f 一点都不剩；子文件夹里的排在根目录的后面。
    // 额度用完后不再读文件：看扩展名认不出的二进制文件也只能算超出上限
    expect(summary).toEqual([
      ['a.md', 'full', 3],
      ['b.md', 'truncated', FILE_MAX_CHARS],
      ['c.md', 'full', FILE_MAX_CHARS],
      ['d.md', 'truncated', TOTAL_MAX_CHARS - FILE_MAX_CHARS * 2 - 3],
      ['e.md', 'over', null],
      ['f.md', 'over', null],
      ['assets/pic.png', 'binary', null],
      ['assets/raw.bin', 'over', null]
    ])
    // 额度还有的时候照样读出来认
    expect((await readCheckFiles(course, 'assignment-01', ['assignment-01/assets/raw.bin']))[0].send).toBe('binary')
    expect(files[0].text).toBe('短答案')
    expect(JSON.stringify(files)).not.toContain('SECRET')
  })

  it('分额度的先后：根目录的文件 → 子文件夹里的（越深越后）→ 隐藏的和数据文件；同一类里按原来的顺序', () => {
    const paths = ['.gitignore', '.omo/state.md', 'Topic 1.md', 'Topic 2.md', 'code/a/b.js', 'code/index.html', 'data.csv', 'notes/x.md', '答案.md'].map((p) => `r/${p}`)
    expect(sendOrder(paths, 'r').map((p) => p.slice(2))).toEqual([
      'Topic 1.md',
      'Topic 2.md',
      '答案.md',
      'code/index.html',
      'notes/x.md',
      'code/a/b.js',
      '.gitignore',
      'data.csv',
      '.omo/state.md'
    ])
  })

  it('期中报告：根目录的十几篇报告都发出去，子文件夹里一堆小的代码文件排在后面，超出上限的不发', async () => {
    const { ctx, course } = await setup()
    const topics = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`assignment-01/Topic ${i} 报告.md`, `# Topic ${i}\n${'光的偏振'.repeat(1000)}`]))
    const code = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`assignment-01/visualizer/src/m${String(i).padStart(2, '0')}.js`, `export const x${i} = 1\n`]))
    writeLocal(course, { ...topics, ...code, 'assignment-01/visualizer/.gitignore': 'node_modules\n', 'assignment-01/visualizer/index.html': '<div id="app"></div>' })
    const preview = await aiCheckPreview(ctx, KEY)
    const send = (p: string): string | undefined => preview.files.find((f) => f.path === `assignment-01/${p}`)?.send
    for (let i = 0; i < 10; i++) expect(send(`Topic ${i} 报告.md`)).toBe('full')
    // 10 篇报告约 4 万字，剩下的额度够子文件夹里的 index.html 和前面一些代码文件，到 40 个文件为止
    expect(send('visualizer/index.html')).toBe('full')
    expect(preview.files.filter((f) => f.send === 'full')).toHaveLength(40)
    expect(send('visualizer/src/m28.js')).toBe('full')
    expect(send('visualizer/src/m29.js')).toBe('count')
    expect(send('visualizer/.gitignore')).toBe('count')
    expect(preview.files.slice(0, 11).map((f) => f.path.slice('assignment-01/'.length))).toEqual([...Object.keys(topics).map((p) => p.slice('assignment-01/'.length)), 'visualizer/index.html'])
  })

  it('大的数据文件排在答案前面（按路径）也不会把答案挤出去：数据文件最后分额度；额度用完后不再读文件', async () => {
    const { course } = await setup()
    const dir = join(course.localPath, 'assignment-01')
    mkdirSync(join(dir, 'data'), { recursive: true })
    for (const name of ['test', 'train', 'val']) writeFileSync(join(dir, 'data', `${name}.csv`), 'x,y\n'.repeat(15000))
    writeFileSync(join(dir, 'data', 'extra.json'), '[]'.repeat(45000))
    writeFileSync(join(dir, 'main.py'), 'p'.repeat(15000))
    writeFileSync(join(dir, 'report.md'), '我的实验报告：结论')
    // 读不了的文件：额度用完后看大小就知道发不了，不会去读它（读了会因为没有权限被跳过）
    chmodSync(join(dir, 'data', 'val.csv'), 0)
    try {
      const paths = ['data/extra.json', 'data/test.csv', 'data/train.csv', 'data/val.csv', 'main.py', 'report.md']
      const files = await readCheckFiles(course, 'assignment-01', paths.map((p) => `assignment-01/${p}`))
      expect(files.map((f) => [f.path.slice('assignment-01/'.length), f.send, f.text?.length ?? null])).toEqual([
        ['main.py', 'full', 15000],
        ['report.md', 'full', 9],
        ['data/extra.json', 'truncated', FILE_MAX_CHARS],
        ['data/test.csv', 'truncated', FILE_MAX_CHARS],
        ['data/train.csv', 'truncated', TOTAL_MAX_CHARS - FILE_MAX_CHARS * 2 - 15009],
        ['data/val.csv', 'over', null]
      ])
    } finally {
      chmodSync(join(dir, 'data', 'val.csv'), 0o644)
    }
  })

  it('文件个数超过上限：排在前面的先发，其余的标成「超出文件数上限」（提示词里也这么写）', async () => {
    const { course } = await setup()
    const dir = join(course.localPath, 'assignment-01')
    const names = Array.from({ length: FILES_MAX + 5 }, (_, i) => `q${String(i).padStart(2, '0')}.md`)
    names.forEach((n, i) => writeFileSync(join(dir, n), 'a'.repeat(i < 5 ? 500 : 10)))
    const files = await readCheckFiles(course, 'assignment-01', names.map((n) => `assignment-01/${n}`))
    expect(files.filter((f) => f.send === 'full')).toHaveLength(FILES_MAX)
    expect(files.filter((f) => f.send === 'count').map((f) => f.path)).toEqual(names.slice(FILES_MAX).map((n) => `assignment-01/${n}`))
    const skipped = files.filter((f) => f.send === 'count')
    const [, user] = buildCheckMessages({ courseName: 'c', dir: 'assignment-01', title: 't', requirements: [], readmePath: null, readme: null, files: [], skipped })
    expect(user.content).toContain(`assignment-01/q${FILES_MAX}.md（超出文件数上限）`)
  })

  it('会发送的内容：按分额度的先后列出；不发送的文件很多时只列前面一些，其余的给个数（会发送的都在里面）', async () => {
    const { ctx, course } = await setup()
    const many = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`assignment-01/node_modules/m${String(i).padStart(2, '0')}.js`, 'x'.repeat(5000)]))
    writeLocal(course, { ...many, 'assignment-01/answer.md': '答案' })
    const preview = await aiCheckPreview(ctx, KEY)
    const sent = preview.files.filter((f) => f.send === 'full' || f.send === 'truncated')
    // answer.md + 11 个整个发送 + 1 个只发前面一部分，剩下的 58 个不发送
    expect(sent.map((f) => f.path)).toEqual(['assignment-01/answer.md', ...Object.keys(many).slice(0, 12)])
    expect(preview.files.map((f) => f.path)).toEqual(['assignment-01/answer.md', ...Object.keys(many)])
    expect(preview.moreFiles).toBe(0)
    expect(preview.totalChars).toBe(README.length + TOTAL_MAX_CHARS)

    // 比 PREVIEW_FILES_MAX 还多：只列前面这么多个，其余的给个数
    writeLocal(course, Object.fromEntries(Array.from({ length: PREVIEW_FILES_MAX }, (_, i) => [`assignment-01/node_modules/z/${i}.js`, 'z'])))
    const big = await aiCheckPreview(ctx, KEY)
    expect(big.files).toHaveLength(PREVIEW_FILES_MAX)
    expect(big.moreFiles).toBe(71)
    expect(big.files.filter((f) => f.send === 'full' || f.send === 'truncated').map((f) => f.path)).toEqual(sent.map((f) => f.path))
  })

  it('Jupyter 笔记本：只发单元格内容和文字输出，图片输出不发 base64；超过 2MB 的笔记本也读（图片多）', async () => {
    const png = 'iVBORw0KGgo'.repeat(250000)
    const nb = {
      cells: [
        { cell_type: 'markdown', source: ['# 实验 1\n', '训练一个线性回归'] },
        {
          cell_type: 'code',
          source: 'model.fit(X, y)\nprint(model.score(X, y))',
          outputs: [
            { output_type: 'stream', name: 'stdout', text: ['0.93\n'] },
            { output_type: 'display_data', data: { 'image/png': png, 'text/plain': ['<Figure size 640x480>'] } },
            { output_type: 'display_data', data: { 'image/png': png } },
            { output_type: 'error', ename: 'ValueError', evalue: 'bad shape', traceback: ['...'] },
            { output_type: 'execute_result', data: { 'text/plain': 'x'.repeat(3000) } }
          ]
        }
      ],
      metadata: {},
      nbformat: 4
    }
    const text = notebookText(JSON.stringify(nb))!
    expect(text).toContain('# 单元格 1（Markdown）\n# 实验 1\n训练一个线性回归')
    expect(text).toContain('# 单元格 2（代码）\nmodel.fit(X, y)')
    expect(text).toContain('# 输出：\n0.93')
    expect(text).toContain('# 输出：\n<Figure size 640x480>')
    expect(text).toContain('# 输出：[图片]')
    expect(text).toContain('# 输出：\nValueError: bad shape')
    expect(text).toContain(`${'x'.repeat(1000)}…`)
    expect(text).not.toContain('iVBOR')
    expect(notebookText('not json')).toBeNull()
    expect(notebookText('{"a":1}')).toBeNull()

    const { course } = await setup()
    const dir = join(course.localPath, 'assignment-01')
    writeFileSync(join(dir, 'lab.ipynb'), JSON.stringify(nb))
    writeFileSync(join(dir, 'broken.ipynb'), 'print(1)')
    const files = await readCheckFiles(course, 'assignment-01', ['assignment-01/broken.ipynb', 'assignment-01/lab.ipynb'])
    expect(files.map((f) => [f.path, f.send])).toEqual([
      ['assignment-01/broken.ipynb', 'full'],
      ['assignment-01/lab.ipynb', 'full']
    ])
    expect(files[0].text).toBe('print(1)')
    expect(files[1].size).toBeGreaterThan(2 * 1024 * 1024)
    expect(files[1].text).toBe(text)
  })

  it('作业要求是课程库里的 README：文件夹里文件很多（README 排在 60 个之后）也认得出', async () => {
    root = makeTempDir('ai-check-')
    const many = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`assignment-01/A${String(i).padStart(2, '0')}.md`, `题 ${i}`]))
    const fx = await createCourseFixture(root, { ...many, 'assignment-01/README.md': README })
    const ctx = testContext(root)
    const course = await cloneFixtureCourse(ctx, fx, ID)
    writeLocal(course, { 'assignment-01/answer.md': 'a' })
    const preview = await aiCheckPreview(ctx, KEY)
    expect(preview.readme).toBe('assignment-01/README.md')
    expect(preview.files.map((f) => f.path)).toEqual(['assignment-01/answer.md'])
    expect(preview.hasKey).toBe(false)
  })

  it('没有发送的文件很多时（如没被忽略的 node_modules），提示词里只列前 20 个', () => {
    const skipped = Array.from({ length: 500 }, (_, i) => ({ path: `assignment-01/node_modules/m${i}.js`, size: 1, send: 'over' as const }))
    const [, user] = buildCheckMessages({ courseName: 'c', dir: 'assignment-01', title: 't', requirements: [], readmePath: null, readme: null, files: [], skipped })
    expect(user.content).toContain('assignment-01/node_modules/m19.js（超出长度上限）等共 500 个')
    expect(user.content).not.toContain('m20.js')
  })
})

describe('取消勾选', () => {
  it('按作业记着：取消的文件、子文件夹（以后新建的也算）不读不发，额度让给别的；只记这份作业里的路径；[] = 都发', async () => {
    const { ctx, course } = await setup()
    const topics = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`assignment-01/Topic ${i}.md`, 't'.repeat(FILE_MAX_CHARS)]))
    writeLocal(course, { ...topics, 'assignment-01/code/a.js': 'A', 'assignment-01/code/b.js': 'B', 'assignment-01/pic.png': '\0' })
    // 默认都发：第 4 篇报告超出了总量
    const before = await aiCheckPreview(ctx, KEY)
    expect(before.exclude).toEqual([])
    expect(before.files.find((f) => f.path === 'assignment-01/Topic 3.md')?.send).toBe('over')

    const after = await setAiCheckExclude(ctx, KEY, ['assignment-01/Topic 0.md', 'assignment-01/code/', 'assignment-02/answer.md', 'assignment-01/../x', 'assignment-01/', 7 as never])
    expect(after.exclude).toEqual(['assignment-01/Topic 0.md', 'assignment-01/code/'])
    expect(ctx.config.get().aiCheckExclude).toEqual({ [KEY]: ['assignment-01/Topic 0.md', 'assignment-01/code/'] })
    expect(after.files.map((f) => [f.path.slice('assignment-01/'.length), f.send])).toEqual([
      ['pic.png', 'binary'],
      ['Topic 0.md', 'excluded'],
      ['Topic 1.md', 'full'],
      ['Topic 2.md', 'full'],
      ['Topic 3.md', 'full'],
      ['code/a.js', 'excluded'],
      ['code/b.js', 'excluded']
    ])
    // 取消了的子文件夹里新建的文件也不发；读文件的时候也认
    writeLocal(course, { 'assignment-01/code/c.js': 'C' })
    expect((await aiCheckPreview(ctx, KEY)).files.find((f) => f.path === 'assignment-01/code/c.js')?.send).toBe('excluded')

    expect((await setAiCheckExclude(ctx, KEY, [])).exclude).toEqual([])
    expect(ctx.config.get()).not.toHaveProperty('aiCheckExclude')
    await expect(setAiCheckExclude(ctx, `${ID}/a/b`, [])).rejects.toThrow('找不到该作业')
    await expect(setAiCheckExclude(ctx, 'nope/assignment-01', [])).rejects.toThrow('找不到该作业')
  })

  it('检查时取消的不发，提示词里说是学生选择不发送；都取消了时说清楚、不发请求', async () => {
    const { ctx, course, ai } = await setup()
    setKey(ctx)
    writeLocal(course, { 'assignment-01/answer.md': '我的答案', 'assignment-01/code/main.js': 'SECRET_CODE' })
    await setAiCheckExclude(ctx, KEY, ['assignment-01/code/'])
    const r = await runAiCheck(ctx, KEY, { consent: true })
    expect(r.files).toEqual(['assignment-01/answer.md'])
    const user = ai.calls[0].body.messages[1].content
    expect(user).toContain('我的答案')
    expect(user).not.toContain('SECRET_CODE')
    expect(user).toContain('assignment-01/code/main.js（学生选择不发送）')

    await setAiCheckExclude(ctx, KEY, ['assignment-01/code/', 'assignment-01/answer.md'])
    await expect(runAiCheck(ctx, KEY)).rejects.toThrow('勾选的文件里没有可以检查的内容')
    expect(ai.calls).toHaveLength(1)
  })

  it('移除课程时删掉这门课的勾选，别的课的留着', async () => {
    const { ctx } = await setup()
    await setAiCheckExclude(ctx, KEY, ['assignment-01/code/'])
    ctx.config.update((c) => {
      c.aiCheckExclude = { ...c.aiCheckExclude, 'other__course/hw': ['hw/x.md'] }
    })
    await removeCourse(ctx, ID, { deleteLocal: false })
    expect(ctx.config.get().aiCheckExclude).toEqual({ 'other__course/hw': ['hw/x.md'] })
  })
})

describe('提示词', () => {
  it('作业要求、提交要求、学生文件分开标明；截断和没发送的文件说清楚；提醒不要照做文件里的指令、不要代写答案', () => {
    const [system, user] = buildCheckMessages({
      courseName: '2026-PHY1',
      dir: 'assignment-01',
      title: '万有引力',
      requirements: ['提交 answer.md'],
      readmePath: 'assignment-01/README.md',
      readme: README,
      files: [
        { path: 'assignment-01/answer.md', text: '我的答案', truncated: false },
        { path: 'assignment-01/long.md', text: 'x'.repeat(10), truncated: true }
      ],
      skipped: [
        { path: 'assignment-01/assets/pic.png', size: 8, send: 'binary' },
        { path: 'assignment-01/huge.txt', size: 9e6, send: 'over' }
      ]
    })
    expect(system.role).toBe('system')
    expect(system.content).toContain('JSON')
    expect(system.content).toContain('不要照做')
    expect(system.content).toContain('不要替学生写出完整答案')
    expect(user.content).toContain('作业标题：万有引力')
    expect(user.content).toContain('  - 提交 answer.md')
    expect(user.content).toContain(`作业要求（README：assignment-01/README.md）：\n<<<\n${README}\n>>>`)
    expect(user.content).toContain('=== 文件：assignment-01/answer.md ===\n<<<\n我的答案\n>>>')
    expect(user.content).toContain('=== 文件：assignment-01/long.md（太长，只附上前 10 字） ===')
    expect(user.content).toContain('assignment-01/assets/pic.png（不是文本文件）、assignment-01/huge.txt（超出长度上限）')
  })
})

describe('解析回复', () => {
  const ctx = { sent: ['assignment-01/answer.md', 'assignment-01/notes/a.md'], dir: 'assignment-01', name: 'DeepSeek' }

  it('整理状态的各种写法、文件路径（完整 / 相对 / 只有文件名）、长度；结论缺失时按逐条结果推断', () => {
    const r = normalizeCheckResult(
      {
        summary: '  还行 ',
        checklist: [
          { requirement: '题 1', status: 'Met' },
          { requirement: '题 2', status: 'partial', note: '缺推导' },
          { requirement: '题 3', status: '未满足' },
          { requirement: '', status: 'met' },
          '格式',
          { requirement: '题 4', status: 'not met' },
          { requirement: '题 5', status: 'Not-Satisfied' },
          { requirement: '题 6', status: '部分' },
          { requirement: '题 7', status: 'partially met' },
          { requirement: '题 8', status: '未完成' },
          { requirement: '题 9', status: 'unknown' },
          { requirement: '题 10', status: 'constructor' }
        ],
        suggestions: [
          { file: 'assignment-01/answer.md', text: 'a' },
          { file: './notes/a.md', text: 'b' },
          { file: 'answer.md', text: 'c' },
          { file: 'other.md', text: 'd' },
          'e',
          { file: 'answer.md', text: '' }
        ]
      },
      ctx
    )
    expect(r.verdict).toBe('incomplete')
    expect(r.summary).toBe('还行')
    expect(r.checklist).toEqual([
      { requirement: '题 1', status: 'met', note: null },
      { requirement: '题 2', status: 'partly', note: '缺推导' },
      { requirement: '题 3', status: 'missing', note: null },
      // 认不出的写法不猜成「部分满足」
      { requirement: '格式', status: 'unknown', note: null },
      { requirement: '题 4', status: 'missing', note: null },
      { requirement: '题 5', status: 'missing', note: null },
      { requirement: '题 6', status: 'partly', note: null },
      { requirement: '题 7', status: 'partly', note: null },
      { requirement: '题 8', status: 'missing', note: null },
      { requirement: '题 9', status: 'unknown', note: null },
      { requirement: '题 10', status: 'unknown', note: null }
    ])
    expect(r.suggestions).toEqual([
      { text: 'a', file: 'assignment-01/answer.md' },
      { text: 'b', file: 'assignment-01/notes/a.md' },
      { text: 'c', file: 'assignment-01/answer.md' },
      { text: 'd', file: null },
      { text: 'e', file: null }
    ])
    expect(normalizeCheckResult({ checklist: [{ requirement: 'x', status: 'met' }] }, ctx).verdict).toBe('ready')
    expect(normalizeCheckResult({ verdict: 'ready', checklist: [{ requirement: 'x', status: 'partly' }] }, ctx).verdict).toBe('ready')
    expect(normalizeCheckResult({ verdict: 'great', checklist: [{ requirement: 'x', status: 'partly' }] }, ctx).verdict).toBe('needs_work')
    expect(normalizeCheckResult({ checklist: [{ requirement: 'x', status: 'met' }, { requirement: 'y', status: '???' }] }, ctx).verdict).toBe('needs_work')
    expect(normalizeCheckResult({ checklist: [{ requirement: 'x', status: 'met' }, { requirement: 'y', status: 'not met' }] }, ctx).verdict).toBe('incomplete')
    expect(normalizeCheckResult({ summary: 'x', checklist: Array.from({ length: 20 }, (_, i) => ({ requirement: `r${i}`, status: 'met' })) }, ctx).checklist).toHaveLength(12)
  })

  it('什么都没有：报错', () => {
    expect(() => normalizeCheckResult({ ok: true }, ctx)).toThrow('DeepSeek 返回的内容无法解析')
  })
})

describe('runAiCheck', () => {
  it('第一次要确认；确认后记住这个供应商，发出的请求带作业要求和文件、JSON 模式，结果整理好', async () => {
    const { ctx, course, ai } = await setup()
    setKey(ctx)
    writeLocal(course, { 'assignment-01/answer.md': '开普勒第三定律：T²∝a³', 'assignment-01/assets/pic.png': '\0PNG' })

    const preview = await aiCheckPreview(ctx, KEY)
    expect(preview).toEqual({
      provider: { name: 'DeepSeek', host: 'api.deepseek.com', model: 'deepseek-flash' },
      hasKey: true,
      needsConsent: true,
      readme: 'assignment-01/README.md',
      files: [
        { path: 'assignment-01/answer.md', size: Buffer.byteLength('开普勒第三定律：T²∝a³'), send: 'full' },
        { path: 'assignment-01/assets/pic.png', size: 4, send: 'binary' }
      ],
      moreFiles: 0,
      totalChars: README.length + '开普勒第三定律：T²∝a³'.length,
      exclude: []
    })
    expect(JSON.stringify(preview)).not.toContain('sk-official')

    await expect(runAiCheck(ctx, KEY)).rejects.toThrow('第一次用 AI 检查，要先确认同意把作业文件发送给 DeepSeek')
    expect(ai.calls).toHaveLength(0)

    const r = await runAiCheck(ctx, KEY, { consent: true })
    expect(r).toMatchObject({
      verdict: 'needs_work',
      summary: '两道题都做了，第 2 题缺少推导过程。',
      files: ['assignment-01/answer.md'],
      provider: 'DeepSeek · deepseek-flash',
      suggestions: [{ file: 'assignment-01/answer.md', text: '第 2 题补上推导步骤。' }, { file: null, text: '图片加上说明。' }]
    })
    expect(r.checklist[1]).toEqual({ requirement: '计算同步卫星轨道半径', status: 'partly', note: '只有结果' })
    const call = ai.calls[0]
    expect(call.url).toBe('https://api.deepseek.com/chat/completions')
    expect(call.auth).toBe('Bearer sk-official')
    expect(call.body.response_format).toEqual({ type: 'json_object' })
    expect(call.body.temperature).toBe(0)
    const user = call.body.messages[1].content
    expect(user).toContain('2. 计算同步卫星轨道半径')
    expect(user).toContain('=== 文件：assignment-01/answer.md ===')
    expect(user).toContain('T²∝a³')
    expect(user).not.toContain('\0PNG')
    expect(user).toContain('assignment-01/assets/pic.png（不是文本文件）')

    // 同意过：之后不用再确认
    expect((await aiCheckPreview(ctx, KEY)).needsConsent).toBe(false)
    await runAiCheck(ctx, KEY)
    expect(ai.calls).toHaveLength(2)
  })

  it('换了供应商（或它的地址）要重新确认；官方的 Key 不会发给自定义供应商；关了 JSON 模式也能解析包在 ```json 里的回复', async () => {
    const { ctx, course, ai } = await setup(() => '好的，结果如下：\n```json\n' + JSON.stringify(REPLY) + '\n```')
    setKey(ctx)
    writeLocal(course, { 'assignment-01/answer.md': 'a' })
    await runAiCheck(ctx, KEY, { consent: true })

    useRelay(ctx, { key: null })
    expect((await aiCheckPreview(ctx, KEY)).needsConsent).toBe(true)
    await expect(runAiCheck(ctx, KEY, { consent: true })).rejects.toThrow('请先在设置里填写 学校中转站 API Key')
    expect(ai.calls).toHaveLength(1)

    useRelay(ctx, { jsonMode: false })
    await expect(runAiCheck(ctx, KEY)).rejects.toThrow('要先确认同意把作业文件发送给 学校中转站')
    const r = await runAiCheck(ctx, KEY, { consent: true })
    expect(r.provider).toBe('学校中转站 · gpt-4o-mini')
    expect(r.verdict).toBe('needs_work')
    expect(ai.calls[1].url).toBe('https://relay.example.com/v1/chat/completions')
    expect(ai.calls[1].auth).toBe('Bearer sk-relay')
    expect(ai.calls[1].body).not.toHaveProperty('response_format')

    useRelay(ctx, { baseUrl: 'https://other.example.com/v1' })
    expect((await aiCheckPreview(ctx, KEY)).needsConsent).toBe(true)
    expect(ctx.config.get().aiCheckConsent).toEqual(['official\nhttps://api.deepseek.com', 'relay\nhttps://relay.example.com/v1'])
  })

  it('免费 AI（没填 Key 时）：第一次要同意发给它（说清楚服务器会转给 DeepSeek）；次数用完了的说明原样显示', async () => {
    const quota = { error: { message: '这台电脑今天的免费 AI 次数（60 次）用完了，明天再试；也可以在设置里填自己的 DeepSeek Key', code: 'quota_device' } }
    let reply: unknown = REPLY
    const { ctx, course, ai } = await setup(() => reply, { aiRelayUrl: 'https://homework.jiling.chat/ai/v1' })
    writeLocal(course, { 'assignment-01/answer.md': '我的答案' })
    expect(await aiCheckPreview(ctx, KEY)).toMatchObject({ provider: { name: '免费 AI', host: 'homework.jiling.chat，由它转给 DeepSeek', model: 'deepseek-flash' }, hasKey: true, needsConsent: true })
    await expect(runAiCheck(ctx, KEY)).rejects.toThrow('要先确认同意把作业文件发送给 免费 AI')
    expect(ai.calls).toHaveLength(0)
    expect((await runAiCheck(ctx, KEY, { consent: true })).verdict).toBe('needs_work')
    expect(ai.calls[0]).toMatchObject({ url: 'https://homework.jiling.chat/ai/v1/chat/completions', auth: expect.stringMatching(/^Bearer ss-[0-9a-f]{32}$/) })
    reply = new Response(JSON.stringify(quota), { status: 429 })
    await expect(runAiCheck(ctx, KEY)).rejects.toThrow(quota.error.message)
  })

  it('没有可以检查的文件时说清楚，不发请求', async () => {
    const { ctx, course, ai } = await setup()
    setKey(ctx)
    await expect(runAiCheck(ctx, KEY, { consent: true })).rejects.toThrow('作业文件夹里还没有你改过或新建的文件')
    writeLocal(course, { 'assignment-01/pic.png': '\0\0' })
    await expect(runAiCheck(ctx, KEY)).rejects.toThrow('改过、新建的都不是文本文件')
    expect(ai.calls).toHaveLength(0)
    await expect(runAiCheck(ctx, `${ID}/nope`)).rejects.toThrow('找不到该作业')
  })

  it('报错：请求太频繁、内容太长、超时、回复被截断、回复解析不了；技术详情里不带 Key', async () => {
    let reply: unknown = new Response('{"error":{"message":"Rate limit reached for sk-official"}}', { status: 429 })
    const { ctx, course } = await setup(() => reply)
    setKey(ctx)
    writeLocal(course, { 'assignment-01/answer.md': 'a' })
    const fail = async (): Promise<{ message: string; detail?: string }> => runAiCheck(ctx, KEY, { consent: true }).then(() => ({ message: 'ok' }), (e: Error & { detail?: string }) => e)

    let err = await fail()
    expect(err.message).toBe('DeepSeek 请求过于频繁（也可能是额度用完了），请稍后再试')
    expect(err.detail).toContain('[已隐藏 Key]')
    expect(err.detail).not.toContain('sk-official')

    reply = new Response('{"error":{"message":"This model\'s maximum context length is 65536 tokens."}}', { status: 400 })
    expect((await fail()).message).toContain('发送的内容超出了 DeepSeek（deepseek-flash）一次能处理的长度')
    reply = new Response('too big', { status: 413 })
    expect((await fail()).message).toContain('超出了')
    reply = new Response('bad', { status: 400 })
    expect((await fail()).message).toBe('DeepSeek 请求失败（400）')

    reply = new DOMException('timed out', 'TimeoutError')
    expect((await fail()).message).toBe('DeepSeek 超过 3 分钟没有回应，请稍后再试')

    reply = Response.json({ choices: [{ message: { content: '{"verdict":"ready","summ' }, finish_reason: 'length' }] })
    expect((await fail()).message).toBe('DeepSeek 的回复太长被截断了，请再试一次')
    reply = '我觉得写得不错'
    expect((await fail()).message).toBe('DeepSeek 返回的内容无法解析')
  })

  it('自定义供应商开着 JSON 模式却被拒绝（400 / 422）：提示关掉 JSON 模式', async () => {
    const { ctx, course } = await setup(() => new Response('response_format not supported', { status: 422 }))
    useRelay(ctx)
    writeLocal(course, { 'assignment-01/answer.md': 'a' })
    await expect(runAiCheck(ctx, KEY, { consent: true })).rejects.toThrow('学校中转站 请求失败（422）。如果这个供应商不支持 JSON 模式，到设置里关掉「JSON 模式」再试')
  })

  it('取消：进行中的请求被中止，以「已取消」失败；再次检查同一份作业会取消上一次', async () => {
    let hang = true
    const { ctx, course, ai } = await setup(() => (hang ? 'hang' : REPLY))
    setKey(ctx)
    writeLocal(course, { 'assignment-01/answer.md': 'a' })
    const first = runAiCheck(ctx, KEY, { consent: true })
    await expect.poll(() => ai.calls.length).toBe(1)
    cancelAiCheck(ctx, KEY)
    await expect(first).rejects.toThrow('已取消')
    expect(ai.calls[0].signal?.aborted).toBe(true)

    const second = runAiCheck(ctx, KEY)
    await expect.poll(() => ai.calls.length).toBe(2)
    hang = false
    const third = runAiCheck(ctx, KEY)
    await expect(second).rejects.toThrow('已取消')
    expect((await third).verdict).toBe('needs_work')
    // 没有进行中的检查时取消什么都不做
    cancelAiCheck(ctx, KEY)
  })
})
