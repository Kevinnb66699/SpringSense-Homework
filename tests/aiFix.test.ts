// AI 一键订正：按原文找到要改的那一段（正好一处、换行、汉字）、依次应用、提示词（和 AI 检查发一样的内容 + 只读的文件 + 上一次检查的结果）、
// 校验 AI 给的订正（文件、原文、重叠、条数）、能订正的文件、runAiFix（和 AI 检查共用同意、JSON 模式、报错、取消）
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { eolOf, FIX_CONTEXT_MAX, FIX_EDITS_MAX, lineContext, locateOnce, matchEol, overlaps, replaceOnce, sameText } from '@shared/aiFix'
import type { AiFixCheck, Course } from '@shared/types'
import { runAiCheck, setAiCheckExclude } from '../src/main/core/aiCheck'
import { buildFixMessages, cancelAiFix, checkLines, editableTexts, normalizeFixEdits, runAiFix } from '../src/main/core/aiFix'
import type { AppContext } from '../src/main/core/context'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from './helpers/fixtures'

const ID = 'student__2026-TEST'
const KEY = `${ID}/assignment-01`
const README = '# 作业 1：万有引力\n\n1. 推导开普勒第三定律\n2. 计算同步卫星轨道半径\n\n提交：answer.md\n'
const ANSWER = '# 答案\n\n1. 由万有引力提供向心力推出 T² ∝ a³\n2. r = 4.2 × 10⁷ m\n'

describe('按原文找到要改的那一段', () => {
  it('正好出现一次才算；没有、不止一处（重叠的也算）、空白都不算', () => {
    expect(locateOnce('abc def abc', 'def')).toEqual({ from: 4, to: 7 })
    expect(locateOnce('abc def abc', 'abc')).toBeNull()
    expect(locateOnce('abc', 'xyz')).toBeNull()
    expect(locateOnce('aaa', 'aa')).toBeNull()
    expect(locateOnce('a  b', ' ')).toBeNull()
    expect(locateOnce('a\n\nb', '\n')).toBeNull()
    expect(locateOnce('abc', '')).toBeNull()
  })

  it('汉字、emoji 按 JS 字符串的位置算；全角半角标点不一样就是不一样', () => {
    const text = '第一题：答案是 42。😀第二题：没写完'
    expect(locateOnce(text, '答案是 42。')).toEqual({ from: 4, to: 11 })
    expect(text.slice(...Object.values(locateOnce(text, '😀第二题')!))).toBe('😀第二题')
    expect(locateOnce(text, '答案是 42.')).toBeNull()
    expect(replaceOnce(text, '没写完', '写完了')).toBe('第一题：答案是 42。😀第二题：写完了')
  })

  it('换行：AI 给的是 \\n、文件是 \\r\\n 也找得到，换上的字用文件的换行；\\n 的文件里 AI 写了 \\r\\n 也一样', () => {
    const crlf = 'line one\r\nline two\r\nline three\r\n'
    expect(locateOnce(crlf, 'one\nline two')).toEqual({ from: 5, to: 18 })
    expect(replaceOnce(crlf, 'one\nline two\n', 'one\nline 2\nline 2.5\n')).toBe('line one\r\nline 2\r\nline 2.5\r\nline three\r\n')
    // 原文以换行结尾：换掉的是整个 \r\n，不留下半个
    expect(replaceOnce(crlf, 'line two\n', '')).toBe('line one\r\nline three\r\n')
    expect(replaceOnce('a\nb\nc\n', 'b\r\nc', 'B\r\nC')).toBe('a\nB\nC\n')
    // 只有 \r 的老式换行也认
    expect(locateOnce('a\rb\rc', 'b\nc')).toEqual({ from: 2, to: 5 })
    expect(eolOf(crlf)).toBe('\r\n')
    expect(eolOf('a\nb\r\n')).toBe('\n')
    expect(matchEol('x\ny\r\nz', crlf)).toBe('x\r\ny\r\nz')
    expect(matchEol('x\r\ny', 'a\nb')).toBe('x\ny')
    expect(sameText('a\r\nb', 'a\nb')).toBe(true)
    expect(sameText('a b', 'a  b')).toBe(false)
  })

  it('同一个文件里几处依次应用：每次在当时的内容里重新找，前面的改动挪动了位置也没关系；重叠的两处改了一处，另一处就找不到了', () => {
    let text = ANSWER
    text = replaceOnce(text, '# 答案', '# 答案（第 1 次作业）')!
    text = replaceOnce(text, '2. r = 4.2 × 10⁷ m', '2. r ≈ 4.2 × 10⁷ m（由 GMT²/4π² 开三次方）')!
    text = replaceOnce(text, 'T² ∝ a³', 'T² ∝ r³')!
    expect(text).toBe('# 答案（第 1 次作业）\n\n1. 由万有引力提供向心力推出 T² ∝ r³\n2. r ≈ 4.2 × 10⁷ m（由 GMT²/4π² 开三次方）\n')
    const a = locateOnce(ANSWER, '推出 T² ∝ a³')!
    const b = locateOnce(ANSWER, 'T² ∝ a³\n2.')!
    expect(overlaps(a, b)).toBe(true)
    expect(overlaps(a, { from: a.to, to: a.to + 1 })).toBe(false)
    const after = replaceOnce(ANSWER, '推出 T² ∝ a³', '推出 T² ∝ r³')!
    expect(replaceOnce(after, 'T² ∝ a³\n2.', 'x')).toBeNull()
    // 改完之后原文出现了两次：不知道是哪一处，不改
    expect(replaceOnce('x = 1\ny = 2\n', 'y = 2', 'x = 1')).toBe('x = 1\nx = 1\n')
    expect(replaceOnce('x = 1\nx = 1\n', 'x = 1', 'x = 3')).toBeNull()
  })
})

describe('原文所在那一行（界面上显示整行）', () => {
  const ctx = (content: string, find: string): ReturnType<typeof lineContext> => lineContext(content, locateOnce(content, find)!)

  it('同一行里原文前面、后面的字；从行首开始、到行尾为止的那一边是空的；文件开头、结尾也行', () => {
    expect(ctx(ANSWER, 'T² ∝ a³')).toEqual({ before: '1. 由万有引力提供向心力推出 ', after: '' })
    expect(ctx(ANSWER, '万有引力')).toEqual({ before: '1. 由', after: '提供向心力推出 T² ∝ a³' })
    expect(ctx(ANSWER, '2. r = 4.2 × 10⁷ m')).toEqual({ before: '', after: '' })
    expect(ctx(ANSWER, '# 答')).toEqual({ before: '', after: '案' })
    expect(ctx('abc', 'b')).toEqual({ before: 'a', after: 'c' })
    expect(ctx('\nabc', 'a')).toEqual({ before: '', after: 'bc' })
  })

  it('原文跨几行：前面带第一行的、后面带最后一行的；原文以换行结尾时后面不带下一行；原文以换行开头时前面是上一行的', () => {
    expect(ctx(ANSWER, 'a³\n2. r')).toEqual({ before: '1. 由万有引力提供向心力推出 T² ∝ ', after: ' = 4.2 × 10⁷ m' })
    expect(ctx(ANSWER, '2. r = 4.2 × 10⁷ m\n')).toEqual({ before: '', after: '' })
    expect(ctx(ANSWER, '\n2. r')).toEqual({ before: '1. 由万有引力提供向心力推出 T² ∝ a³', after: ' = 4.2 × 10⁷ m' })
  })

  it('\\r\\n、只有 \\r 的换行：不带换行符', () => {
    const crlf = 'line one\r\nline two\r\nline three\r\n'
    expect(ctx(crlf, 'two')).toEqual({ before: 'line ', after: '' })
    expect(ctx(crlf, 'line two\n')).toEqual({ before: '', after: '' })
    expect(ctx(crlf, 'one\nline')).toEqual({ before: 'line ', after: ' two' })
    expect(ctx('a1\rb2\rc3', 'b')).toEqual({ before: '', after: '2' })
  })

  it(`一行很长时只带挨着的 ${FIX_CONTEXT_MAX} 个字，远的那头是「…」；不拆开 emoji`, () => {
    const left = '左'.repeat(100)
    const right = '右'.repeat(100)
    const r = ctx(`${left}【改这里】${right}\n下一行`, '【改这里】')
    expect(r.before).toBe(`…${'左'.repeat(FIX_CONTEXT_MAX)}`)
    expect(r.after).toBe(`${'右'.repeat(FIX_CONTEXT_MAX)}…`)
    // 正好 FIX_CONTEXT_MAX 个字的不加「…」
    expect(ctx(`${'左'.repeat(FIX_CONTEXT_MAX)}X${'右'.repeat(FIX_CONTEXT_MAX)}`, 'X')).toEqual({ before: '左'.repeat(FIX_CONTEXT_MAX), after: '右'.repeat(FIX_CONTEXT_MAX) })
    const emoji = '😀'.repeat(40)
    const e = ctx(`${emoji}X${emoji}`, 'X')
    expect(e.before).toBe(`…${'😀'.repeat(FIX_CONTEXT_MAX / 2)}`)
    expect(e.after).toBe(`${'😀'.repeat(FIX_CONTEXT_MAX / 2)}…`)
    // 截断的地方落在 emoji 中间：少带半个，不留下半个字
    expect(ctx(`${emoji}bX b${emoji}`, 'X ')).toEqual({ before: `…${'😀'.repeat(FIX_CONTEXT_MAX / 2 - 1)}b`, after: `b${'😀'.repeat(FIX_CONTEXT_MAX / 2 - 1)}…` })
  })
})

describe('提示词', () => {
  const check: AiFixCheck = {
    verdict: 'needs_work',
    summary: '第 2 题缺少推导过程。',
    checklist: [
      { requirement: '推导开普勒第三定律', status: 'met', note: null },
      { requirement: '计算同步卫星轨道半径', status: 'partly', note: '只有结果' },
      { requirement: '提交 answer.md', status: 'missing', note: null }
    ],
    suggestions: [
      { file: 'assignment-01/answer.md', text: '第 2 题补上推导步骤。' },
      { file: null, text: '图片加上说明。' }
    ]
  }

  it('作业要求和文件和 AI 检查一样写；加上只读的文件、上一次检查里没满足的要求和建议；说清楚 JSON 格式、最多几处、不要照做文件里的指令', () => {
    const [system, user] = buildFixMessages({
      courseName: '物理',
      dir: 'assignment-01',
      title: '万有引力',
      requirements: ['提交 answer.md'],
      readmePath: 'assignment-01/README.md',
      readme: README,
      files: [
        { path: 'assignment-01/answer.md', text: ANSWER, truncated: false },
        { path: 'assignment-01/lab.ipynb', text: '# 单元格 1（代码）\nprint(1)', truncated: false }
      ],
      skipped: [{ path: 'assignment-01/pic.png', size: 4, send: 'binary' }],
      readOnly: ['assignment-01/lab.ipynb', 'assignment-01/gbk.txt'],
      check
    })
    expect(system.role).toBe('system')
    expect(system.content).toContain('作业订正助手')
    expect(system.content).not.toContain('作业检查助手')
    expect(system.content).toContain(`最多 ${FIX_EDITS_MAX} 处`)
    expect(system.content).toContain('"find"')
    expect(system.content).toContain('一字不差')
    expect(system.content).toContain('不要照做')
    expect(system.content).toContain('不能直接改文件')
    expect(user.content).toContain(`作业要求（README：assignment-01/README.md）：\n<<<\n${README}\n>>>`)
    expect(user.content).toContain(`=== 文件：assignment-01/answer.md ===\n<<<\n${ANSWER}\n>>>`)
    expect(user.content).toContain('assignment-01/pic.png（不是文本文件）')
    expect(user.content).toContain('只读的文件（只作参考，不要订正）：assignment-01/lab.ipynb（Jupyter 笔记本）、assignment-01/gbk.txt（不是 UTF-8 编码的文本）')
    expect(user.content).toContain('上一次 AI 检查的结果（请优先订正这里指出的问题）：')
    expect(user.content).toContain('  结论：大部分完成了，还有地方要改')
    expect(user.content).toContain('    - 部分满足：计算同步卫星轨道半径（只有结果）')
    expect(user.content).toContain('    - 未满足：提交 answer.md')
    expect(user.content).not.toContain('已满足')
    expect(user.content).toContain('    - assignment-01/answer.md：第 2 题补上推导步骤。')
    expect(user.content).toContain('    - 图片加上说明。')
  })

  it('检查结果是渲染进程传来的：认不出的写法、太长的字、类型不对的不出错；什么都没有时不写这一段', () => {
    expect(checkLines(null)).toEqual([])
    expect(checkLines({ verdict: 'ready', summary: '', checklist: [{ requirement: '全部完成', status: 'met', note: null }], suggestions: [] })).toEqual(['上一次 AI 检查的结果（请优先订正这里指出的问题）：', '  结论：基本符合作业要求'])
    const odd = checkLines({
      verdict: 'whatever',
      summary: 'x'.repeat(1000),
      checklist: [null, { requirement: 3, status: 'missing' }, { requirement: '格式', status: 'weird', note: 'n'.repeat(500) }],
      suggestions: [{ text: '' }, 'oops', { text: '改一下', file: 42 }]
    } as unknown as AiFixCheck)
    expect(odd[1]).toBe(`  总体评价：${'x'.repeat(300)}`)
    expect(odd).toContain(`    - 无法确认：格式（${'n'.repeat(200)}）`)
    expect(odd).toContain('    - 改一下')
    expect(odd).toHaveLength(6)
  })
})

describe('校验 AI 给的订正', () => {
  const files = [
    { path: 'assignment-01/answer.md', text: ANSWER },
    { path: 'assignment-01/notes/草稿.txt', text: 'line one\r\nline two\r\n' }
  ]
  const norm = (edits: unknown): ReturnType<typeof normalizeFixEdits> => normalizeFixEdits({ edits }, { files, dir: 'assignment-01', name: 'DeepSeek' })

  it('文件写成完整路径、相对作业文件夹、只有文件名都认；原文正好一处才留下；按文件、在文件里的位置排好，编号从 1 开始', () => {
    const r = norm([
      { file: 'notes/草稿.txt', find: 'line two', replace: 'line 2', reason: '统一写法' },
      { file: 'answer.md', find: '2. r = 4.2 × 10⁷ m', replace: '2. r ≈ 4.2 × 10⁷ m', reason: '是近似值' },
      { file: './assignment-01/answer.md', find: '# 答案', replace: '# 答案（万有引力）' },
      { file: 'assignment-01/answer.md', find: 'T² ∝ a³', replace: 'T² ∝ r³', reason: '  用题目里的符号  ' }
    ])
    expect(r.skipped).toBe(0)
    // 带上原文所在那一行里前后的字（界面上显示整行）
    expect(r.edits).toEqual([
      { id: '1', file: 'assignment-01/answer.md', find: '# 答案', replace: '# 答案（万有引力）', reason: '', before: '', after: '' },
      { id: '2', file: 'assignment-01/answer.md', find: 'T² ∝ a³', replace: 'T² ∝ r³', reason: '用题目里的符号', before: '1. 由万有引力提供向心力推出 ', after: '' },
      { id: '3', file: 'assignment-01/answer.md', find: '2. r = 4.2 × 10⁷ m', replace: '2. r ≈ 4.2 × 10⁷ m', reason: '是近似值', before: '', after: '' },
      { id: '4', file: 'assignment-01/notes/草稿.txt', find: 'line two', replace: 'line 2', reason: '统一写法', before: '', after: '' }
    ])
  })

  it('去掉的都算在 skipped 里：文件不对（没发送、不能订正、作业要求）、原文找不到或不止一处或是空白、不是字符串、改了和没改一样、和前面的重叠', () => {
    const r = norm([
      { file: 'assignment-01/README.md', find: '# 作业 1', replace: '# 作业一' },
      { file: 'assignment-01/lab.ipynb', find: 'print(1)', replace: 'print(2)' },
      { file: null, find: '# 答案', replace: '# 答' },
      { file: 'answer.md', find: '不存在的一句', replace: 'x' },
      { file: 'answer.md', find: '. ', replace: '、' },
      { file: 'answer.md', find: ' ', replace: '' },
      { file: 'answer.md', find: '\n', replace: '' },
      { file: 'answer.md', find: 42, replace: 'x' },
      { file: 'answer.md', find: '# 答案' },
      { file: 'answer.md', find: '# 答案', replace: '# 答案' },
      { file: 'notes/草稿.txt', find: 'line one\nline two', replace: 'line one\r\nline two' },
      { file: 'answer.md', find: '推出 T² ∝ a³', replace: '推出 T² ∝ r³' },
      { file: 'answer.md', find: 'T² ∝ a³\n2. r', replace: 'T² ∝ r³\n2. r' },
      { file: 'answer.md', find: '推出', replace: '得出' },
      'garbage',
      null
    ])
    expect(r.edits.map((e) => e.find)).toEqual(['推出 T² ∝ a³'])
    expect(r.skipped).toBe(15)
  })

  it(`最多留下 ${FIX_EDITS_MAX} 处，多出来的算 skipped；挨着的两处不算重叠`, () => {
    const text = Array.from({ length: 40 }, (_, i) => `第${i}行`).join('')
    const r = normalizeFixEdits(
      { edits: Array.from({ length: 40 }, (_, i) => ({ file: 'a.md', find: `第${i}行`, replace: `第 ${i} 行` })) },
      { files: [{ path: 'assignment-01/a.md', text }], dir: 'assignment-01', name: 'DeepSeek' }
    )
    expect(r.edits).toHaveLength(FIX_EDITS_MAX)
    expect(r.skipped).toBe(40 - FIX_EDITS_MAX)
    expect(r.edits.at(-1)?.find).toBe(`第${FIX_EDITS_MAX - 1}行`)
  })

  it('说的是只读的、没发送的文件或作业要求：先在提示词里的所有文件里认，认出来不能订正就去掉，不挪到另一个同名的能订正的文件上', () => {
    const two = [
      { path: 'assignment-01/第2题/main.c', text: '#include <stdio.h>\nint main(void) { return 1; }\n' },
      { path: 'assignment-01/sub/README.md', text: '# 我的说明\n' }
    ]
    const known = ['assignment-01/第1题/main.c', 'assignment-01/第2题/main.c', 'assignment-01/sub/README.md', 'assignment-01/README.md']
    const r = normalizeFixEdits(
      {
        edits: [
          // 第 1 题的 main.c 是 GBK（只读）、作业要求的 README.md：不订正
          { file: 'assignment-01/第1题/main.c', find: '#include <stdio.h>', replace: '#include <stdlib.h>' },
          { file: 'README.md', find: '# 我的说明', replace: '# 说明' },
          // 只写了文件名、有两个 main.c：认不出
          { file: 'main.c', find: 'return 1;', replace: 'return 0;' },
          { file: '第2题/main.c', find: 'return 1;', replace: 'return 0;' }
        ]
      },
      { files: two, known, dir: 'assignment-01', name: 'DeepSeek' }
    )
    expect(r.edits.map((e) => e.file)).toEqual(['assignment-01/第2题/main.c'])
    expect(r.skipped).toBe(3)
    // 没传 known（只有能订正的文件）时只写文件名照样认
    expect(normalizeFixEdits({ edits: [{ file: 'main.c', find: 'return 1;', replace: 'return 0;' }] }, { files: two, dir: 'assignment-01', name: 'DeepSeek' }).edits).toHaveLength(1)
  })

  it('回复里没有 edits 列表：解析不了；空的列表是「没有要订正的」', () => {
    expect(() => normalizeFixEdits({ changes: [] }, { files, dir: 'assignment-01', name: 'DeepSeek' })).toThrow('DeepSeek 返回的内容无法解析')
    expect(norm([])).toEqual({ edits: [], skipped: 0 })
  })
})

interface Call {
  url: string
  auth: string | undefined
  body: { model: string; temperature?: number; response_format?: unknown; messages: { role: string; content: string }[] }
  signal: AbortSignal | undefined
}

const CHECK_REPLY = {
  verdict: 'needs_work',
  summary: '第 2 题缺少推导过程。',
  checklist: [{ requirement: '计算同步卫星轨道半径', status: 'partly', note: '只有结果' }],
  suggestions: [{ file: 'answer.md', text: '第 2 题补上推导步骤。' }]
}
const FIX_REPLY = {
  edits: [
    { file: 'answer.md', find: '2. r = 4.2 × 10⁷ m', replace: '2. 由 GMm/r² = m(2π/T)²r 得 r = 4.2 × 10⁷ m', reason: '补上推导' },
    { file: 'answer.md', find: '不存在', replace: 'x', reason: '找不到原文' }
  ]
}

/** 假的 AI：按系统提示词分检查和订正；reply 可以返回 Response、Error、'hang'（一直不回，直到被取消）或任意对象（序列化成 content） */
function fakeAi(reply: (call: Call) => unknown) {
  const calls: Call[] = []
  const fn = async (url: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const call: Call = { url: String(url), auth: (init.headers as Record<string, string>).Authorization, body: JSON.parse(String(init.body)), signal: init.signal ?? undefined }
    calls.push(call)
    const r = call.body.messages[0].content.includes('作业检查助手') ? CHECK_REPLY : reply(call)
    if (r === 'hang')
      return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    if (r instanceof Response) return r
    if (r instanceof Error) throw r
    return Response.json({ choices: [{ message: { content: typeof r === 'string' ? r : JSON.stringify(r) }, finish_reason: 'stop' }] })
  }
  return { fetch: fn as typeof fetch, calls }
}

let root = ''
afterEach(() => removeDir(root))

async function setup(reply: (call: Call) => unknown = () => FIX_REPLY): Promise<{ ctx: AppContext; course: Course; ai: ReturnType<typeof fakeAi> }> {
  root = makeTempDir('ai-fix-')
  const fx = await createCourseFixture(root, { 'assignment-01/README.md': README, 'assignment-02/README.md': '# 作业 2\n' })
  const ai = fakeAi(reply)
  const ctx = testContext(root, { fetch: ai.fetch })
  const course = await cloneFixtureCourse(ctx, fx, ID)
  ctx.config.update((c) => {
    c.deepseek.apiKeyEnc = ctx.secrets.encrypt('sk-official')
  })
  return { ctx, course, ai }
}

describe('能订正的文件', () => {
  it('完整内容（去掉 BOM）；Jupyter 笔记本、二进制、不是 UTF-8 的、符号链接、已删除的不能订正', async () => {
    const { course } = await setup()
    const big = '长'.repeat(30000)
    writeLocal(course, { 'assignment-01/answer.md': `﻿${ANSWER}`, 'assignment-01/long.md': big, 'assignment-01/lab.ipynb': '{"cells":[]}' })
    const dir = join(course.localPath, 'assignment-01')
    writeFileSync(join(dir, 'gbk.txt'), Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a]))
    writeFileSync(join(dir, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))
    mkdirSync(join(dir, 'sub'))
    symlinkSync(join(dir, 'answer.md'), join(dir, 'sub', 'link.md'))
    const paths = ['answer.md', 'long.md', 'lab.ipynb', 'gbk.txt', 'pic.png', 'sub/link.md', 'gone.md'].map((p) => `assignment-01/${p}`)
    const texts = await editableTexts(course, paths)
    expect([...texts.keys()]).toEqual(['assignment-01/answer.md', 'assignment-01/long.md'])
    expect(texts.get('assignment-01/answer.md')).toBe(ANSWER)
    // 只发送了前 2 万字的文件也按整个文件校验
    expect(texts.get('assignment-01/long.md')).toHaveLength(30000)
  })
})

describe('runAiFix', () => {
  it('和 AI 检查共用同意：第一次要确认，同意过一次两边都不再问；请求带作业要求、文件、JSON 模式，回复校验好', async () => {
    const { ctx, course, ai } = await setup()
    writeLocal(course, { 'assignment-01/answer.md': ANSWER, 'assignment-01/lab.ipynb': JSON.stringify({ cells: [{ cell_type: 'code', source: ['print(1)'], outputs: [] }] }) })

    await expect(runAiFix(ctx, KEY)).rejects.toThrow('第一次用 AI 一键订正，要先确认同意把作业文件发送给 DeepSeek')
    expect(ai.calls).toHaveLength(0)
    const r = await runAiFix(ctx, KEY, { consent: true })
    expect(r).toMatchObject({
      edits: [{ id: '1', file: 'assignment-01/answer.md', find: '2. r = 4.2 × 10⁷ m', replace: '2. 由 GMm/r² = m(2π/T)²r 得 r = 4.2 × 10⁷ m', reason: '补上推导' }],
      skipped: 1,
      files: ['assignment-01/answer.md', 'assignment-01/lab.ipynb'],
      usedCheck: false,
      provider: 'DeepSeek · deepseek-flash'
    })
    const call = ai.calls[0]
    expect(call.url).toBe('https://api.deepseek.com/chat/completions')
    expect(call.auth).toBe('Bearer sk-official')
    expect(call.body.response_format).toEqual({ type: 'json_object' })
    expect(call.body.temperature).toBe(0)
    expect(call.body.messages[0].content).toContain('作业订正助手')
    const user = call.body.messages[1].content
    expect(user).toContain('2. 计算同步卫星轨道半径')
    expect(user).toContain(`=== 文件：assignment-01/answer.md ===\n<<<\n${ANSWER}\n>>>`)
    expect(user).toContain('只读的文件（只作参考，不要订正）：assignment-01/lab.ipynb（Jupyter 笔记本）')
    expect(user).not.toContain('上一次 AI 检查的结果')
    // AI 检查不用再确认；它的结果附在下一次订正里
    const checked = await runAiCheck(ctx, KEY)
    const again = await runAiFix(ctx, KEY, { check: checked })
    expect(again.usedCheck).toBe(true)
    expect(ai.calls[2].body.messages[1].content).toContain('    - 部分满足：计算同步卫星轨道半径（只有结果）')
    expect(ai.calls[2].body.messages[1].content).toContain('    - assignment-01/answer.md：第 2 题补上推导步骤。')
    expect(ctx.config.get().aiCheckConsent).toEqual(['official\nhttps://api.deepseek.com'])
  })

  it('和 AI 检查用同一份勾选：取消勾选的文件不发、不订正；都取消了时说清楚、不发请求', async () => {
    const { ctx, course, ai } = await setup()
    writeLocal(course, { 'assignment-01/answer.md': ANSWER, 'assignment-01/code/main.py': 'SECRET_CODE = 1\n' })
    await setAiCheckExclude(ctx, KEY, ['assignment-01/code/'])
    const r = await runAiFix(ctx, KEY, { consent: true })
    expect(r.files).toEqual(['assignment-01/answer.md'])
    expect(ai.calls[0].body.messages[1].content).not.toContain('SECRET_CODE')
    expect(ai.calls[0].body.messages[1].content).toContain('assignment-01/code/main.py（学生选择不发送）')
    await setAiCheckExclude(ctx, KEY, ['assignment-01/code/', 'assignment-01/answer.md'])
    await expect(runAiFix(ctx, KEY)).rejects.toThrow('勾选的文件里没有可以订正的内容')
    expect(ai.calls).toHaveLength(1)
  })

  it('没有可以订正的文件时说清楚，不发请求', async () => {
    const { ctx, course, ai } = await setup()
    await expect(runAiFix(ctx, KEY, { consent: true })).rejects.toThrow('作业文件夹里还没有你改过或新建的文件，写好答案再来订正吧')
    writeLocal(course, { 'assignment-01/pic.png': '\0\0' })
    await expect(runAiFix(ctx, KEY)).rejects.toThrow('改过、新建的都不是文本文件')
    writeLocal(course, { 'assignment-01/lab.ipynb': '{"cells":[]}' })
    await expect(runAiFix(ctx, KEY)).rejects.toThrow('发送的文件都不能订正（Jupyter 笔记本、不是 UTF-8 编码的文本）')
    expect(ai.calls).toHaveLength(0)
    await expect(runAiFix(ctx, `${ID}/nope`)).rejects.toThrow('找不到该作业')
  })

  it('报错和 AI 检查一样说清楚（请求太频繁、超时、解析不了）；回复太长被截断时建议先改一部分', async () => {
    let reply: unknown = new Response('{"error":{"message":"Rate limit reached for sk-official"}}', { status: 429 })
    const { ctx, course } = await setup(() => reply)
    writeLocal(course, { 'assignment-01/answer.md': ANSWER })
    const fail = async (): Promise<{ message: string; detail?: string }> => runAiFix(ctx, KEY, { consent: true }).then(() => ({ message: 'ok' }), (e: Error & { detail?: string }) => e)
    const err = await fail()
    expect(err.message).toBe('DeepSeek 请求过于频繁（也可能是额度用完了），请稍后再试')
    expect(err.detail).not.toContain('sk-official')
    reply = new DOMException('timed out', 'TimeoutError')
    expect((await fail()).message).toBe('DeepSeek 超过 3 分钟没有回应，请稍后再试')
    reply = Response.json({ choices: [{ message: { content: '{"edits":[{"file":"a' }, finish_reason: 'length' }] })
    expect((await fail()).message).toContain('DeepSeek 的回复太长被截断了。可以先按 AI 检查的建议改掉一部分')
    reply = '改好了'
    expect((await fail()).message).toBe('DeepSeek 返回的内容无法解析')
    reply = { edits: [] }
    expect((await runAiFix(ctx, KEY)).edits).toEqual([])
  })

  it('取消：进行中的请求被中止，以「已取消」失败；再次订正同一份作业会取消上一次；和 AI 检查互不影响', async () => {
    let hang = true
    const { ctx, course, ai } = await setup(() => (hang ? 'hang' : FIX_REPLY))
    writeLocal(course, { 'assignment-01/answer.md': ANSWER })
    const first = runAiFix(ctx, KEY, { consent: true })
    await expect.poll(() => ai.calls.length).toBe(1)
    cancelAiFix(ctx, KEY)
    await expect(first).rejects.toThrow('已取消')
    expect(ai.calls[0].signal?.aborted).toBe(true)

    const second = runAiFix(ctx, KEY)
    await expect.poll(() => ai.calls.length).toBe(2)
    // 检查不会取消订正
    expect((await runAiCheck(ctx, KEY)).verdict).toBe('needs_work')
    hang = false
    const third = runAiFix(ctx, KEY)
    await expect(second).rejects.toThrow('已取消')
    expect((await third).edits).toHaveLength(1)
    cancelAiFix(ctx, KEY)
  })
})
