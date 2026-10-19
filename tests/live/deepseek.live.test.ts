// 真实调用 DeepSeek，检查对真实课程 README 的提取效果（默认跳过）。
// 运行：LIVE_COURSES_JSON=<课程数据 JSON> npx vitest run tests/live
//   - DEEPSEEK_API_KEY 从环境变量或项目根目录 .env.local 读取（不会打印）
//   - 课程数据 JSON 由本地脚本从课程库只读抓取，不放进仓库：
//     [{ course, dir, readme, files, publishedAt, readmeUpdatedAt }]
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { extractAssignment, type ExtractInput } from '../../src/main/core/extractor'
import { makeTempDir, removeDir, testContext } from '../helpers/fixtures'

function readKey(): string | undefined {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY
  const env = join(__dirname, '..', '..', '.env.local')
  if (!existsSync(env)) return undefined
  return /^DEEPSEEK_API_KEY=(.+)$/m.exec(readFileSync(env, 'utf8'))?.[1]?.trim()
}

interface LiveCourse {
  course: string
  dir: string
  readme: string | null
  files: string[]
  publishedAt: string | null
  readmeUpdatedAt: string | null
}

const key = readKey()
const dataPath = process.env.LIVE_COURSES_JSON
const enabled = !!key && !!dataPath && existsSync(dataPath)

/** 已知正确答案（北京时间） */
const EXPECT: Record<string, { deadline?: string | null; isAssignment?: boolean }> = {
  '2026-Math1/Assignment-1': { deadline: '2026-09-29T21:00:00+08:00', isAssignment: true },
  '2026-PHY1/assignment-03': { deadline: '2026-10-11T21:00:00+08:00', isAssignment: true },
  '2026-AIM/assignment-1': { deadline: '2026-10-16', isAssignment: true },
  '2026-AIM/CODE': { isAssignment: false }
}

describe.runIf(enabled)('DeepSeek live extraction on real course READMEs', () => {
  let root: string, ctx: ReturnType<typeof testContext>, data: LiveCourse[]
  beforeAll(() => {
    root = makeTempDir('ds-live-')
    ctx = testContext(root)
    ctx.config.update((c) => {
      c.deepseek.apiKeyEnc = ctx.secrets.encrypt(key!)
    })
    data = JSON.parse(readFileSync(dataPath!, 'utf8')) as LiveCourse[]
  })
  afterAll(() => { if (root) removeDir(root) })

  it('extracts every folder, with known deadlines exactly right', { timeout: 300_000 }, async () => {
    const rows: string[] = []
    const failures: string[] = []
    const results = await Promise.all(
      data.map(async (c) => {
        const input: ExtractInput = {
          courseName: c.course,
          dir: c.dir,
          readme: c.readme,
          files: c.files,
          publishedAt: c.publishedAt,
          // 课程数据由本地脚本抓取时取的是 README 最后修改时间
          deadlineWrittenAt: c.readmeUpdatedAt,
          now: '2026-10-16T10:00:00+08:00'
        }
        return { c, r: await extractAssignment(ctx, input, { force: true }) }
      })
    )
    for (const { c, r } of results) {
      const id = `${c.course}/${c.dir}`
      rows.push(`${id.padEnd(26)} ${r.isAssignment ? '作业' : '非作业'}  ${String(r.deadline).padEnd(26)} ${r.title}  | ${r.summary ?? ''} | 要求: ${r.requirements.join('；')}`)
      const exp = EXPECT[id]
      if (exp?.isAssignment !== undefined && r.isAssignment !== exp.isAssignment) failures.push(`${id} isAssignment=${r.isAssignment}`)
      if (exp?.deadline !== undefined) {
        const ok = exp.deadline === null ? r.deadline === null : !!r.deadline && (r.deadline === exp.deadline || r.deadline.startsWith(exp.deadline))
        if (!ok) failures.push(`${id} deadline=${r.deadline}, expected ${exp.deadline}`)
      }
      // 没有 README 的文件夹不能凭空编出截止时间
      if (!c.readme && r.deadline) failures.push(`${id} has no README but got deadline ${r.deadline}`)
    }
    console.log('\n' + rows.join('\n'))
    expect(failures).toEqual([])
  })
})
