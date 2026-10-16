// 作业看板：扫描课程库的顶层文件夹，结合提交记录、未提交改动、AI/规则提取结果和手动设置生成 AssignmentInfo
import { topDirOf } from '@shared/fileUrl'
import type { AssignmentInfo, AssignmentOverride, Course, SubmissionStatus } from '@shared/types'
import { getDeepseekKey, type AppContext } from './context'
import { extractByRules } from './deadlineRules'
import { GitError, UserError } from './errors'
import { cachedExtraction, extractAssignment, type ExtractInput, type Extracted } from './extractor'
import { isRepo, revParse, statusEntries } from './repo'

const README_NAME = /^readme(\.(md|markdown|txt))?$/i
const README_MAX_CHARS = 12000
const FILES_MAX = 60
const LOG_HEADER = /^[0-9a-f]{40,64}\t(\S+)$/
const BATCH_HEADER = /^[0-9a-f]{40,64} (\w+) (\d+)$/

export interface ScannedAssignment {
  info: AssignmentInfo
  /** 交给 extractAssignment 的输入（refresh / 重新提取用） */
  input: ExtractInput
}

const failures = new WeakMap<AppContext, Map<string, string>>()

/** 本次运行中 AI 提取失败的作业：key → 错误信息。refresh 开始提取前清空（即下次 refresh 重试）。 */
export function extractionFailures(ctx: AppContext): Map<string, string> {
  let m = failures.get(ctx)
  if (!m) failures.set(ctx, (m = new Map()))
  return m
}

interface CommitTimes {
  first: string
  last: string
}

/** 一次 git log 取完：每个顶层目录被哪些提交改过 → 最早 / 最晚的提交时间 */
async function commitTimesByDir(ctx: AppContext, cwd: string, revs: string[]): Promise<Map<string, CommitTimes>> {
  const out = await ctx.git.runOk(['log', '--no-merges', '--format=%x00%H%x09%cI', '--name-only', '-z', ...revs, '--'], { cwd })
  const result = new Map<string, CommitTimes>()
  let time: string | null = null
  for (const raw of out.split('\0')) {
    const token = raw.startsWith('\n') ? raw.slice(1) : raw
    if (!token) continue
    const header = LOG_HEADER.exec(token)
    if (header) {
      time = header[1]
      continue
    }
    if (!time) continue
    const dir = topDirOf(token)
    const cur = result.get(dir)
    if (!cur) result.set(dir, { first: time, last: time })
    else {
      if (Date.parse(time) < Date.parse(cur.first)) cur.first = time
      if (Date.parse(time) > Date.parse(cur.last)) cur.last = time
    }
  }
  return result
}

/** `git cat-file --batch` 一次读出多个 `<ref>:<path>` 的内容；读不到的为 null */
async function readBlobs(ctx: AppContext, cwd: string, specs: (string | null)[]): Promise<(string | null)[]> {
  const wanted = specs.filter((s): s is string => !!s && !s.includes('\n'))
  if (!wanted.length) return specs.map(() => null)
  const args = ['cat-file', '--batch']
  const r = await ctx.git.runBuffer(args, { cwd, stdin: wanted.join('\n') + '\n' })
  if (r.exitCode !== 0) throw new GitError(args, r.exitCode, r.stderr)
  const contents = new Map<string, string>()
  const buf = r.stdout
  let pos = 0
  for (const spec of wanted) {
    const nl = buf.indexOf(0x0a, pos)
    if (nl < 0) break
    const header = BATCH_HEADER.exec(buf.toString('utf8', pos, nl))
    pos = nl + 1
    if (!header) continue // missing / ambiguous
    const size = Number(header[2])
    if (header[1] === 'blob') contents.set(spec, buf.toString('utf8', pos, pos + size))
    pos += size + 1
  }
  return specs.map((s) => (s && contents.get(s)) ?? null)
}

/** 作业目录顶层的 README，没有则取第一个 .md */
function pickReadme(dir: string, files: string[]): string | null {
  const top = files.filter((f) => !f.slice(dir.length + 1).includes('/'))
  return top.find((f) => README_NAME.test(f.slice(dir.length + 1))) ?? top.find((f) => /\.md$/i.test(f)) ?? null
}

function submissionStatus(unpushed: boolean, submitted: boolean, changedFiles: number): SubmissionStatus {
  if (unpushed) return 'unpushed'
  if (submitted) return changedFiles > 0 ? 'modified_after_submit' : 'submitted'
  return changedFiles > 0 ? 'editing' : 'not_submitted'
}

/**
 * 扫描一门课的作业（课程库里的顶层文件夹）。git 查询按课程批量执行，与文件夹数量无关。
 * onlyDir：只返回这个文件夹（单个作业查询时用）。
 */
export async function scanCourse(ctx: AppContext, course: Course, onlyDir?: string): Promise<ScannedAssignment[]> {
  const cwd = course.localPath
  if (!isRepo(cwd)) return []
  const upstreamRef = `upstream/${course.upstreamBranch}`
  const originRef = `origin/${course.branch}`
  const [upstreamSha, originSha] = await Promise.all([revParse(ctx, cwd, upstreamRef), revParse(ctx, cwd, originRef)])
  const ref = upstreamSha ? upstreamRef : 'HEAD'

  // 课程库版本的文件树；仓库还没有任何提交（如正在 clone）时为空
  const tree = await ctx.git.run(['ls-tree', '-r', '--name-only', '-z', ref], { cwd })
  if (tree.exitCode !== 0) return []
  const filesByDir = new Map<string, string[]>()
  for (const path of tree.stdout.split('\0')) {
    const slash = path.indexOf('/')
    if (slash <= 0) continue
    const dir = path.slice(0, slash)
    if (dir.startsWith('.') || (onlyDir !== undefined && dir !== onlyDir)) continue
    const list = filesByDir.get(dir)
    if (list) list.push(path)
    else filesByDir.set(dir, [path])
  }
  const dirs = [...filesByDir.keys()]
  if (!dirs.length) return []

  const [published, submitted, unpushed, status, readmes] = await Promise.all([
    commitTimesByDir(ctx, cwd, [ref]),
    // 作业库里有、课程库里没有的提交 = 学生提交过的
    originSha ? commitTimesByDir(ctx, cwd, [originRef, '--not', ref]) : new Map<string, CommitTimes>(),
    // 本地有、作业库和课程库都没有的提交 = 未推送（排除课程库，否则合并进来但未推送的老师提交也会算进去）
    commitTimesByDir(ctx, cwd, ['HEAD', '--not', ...(originSha ? [originRef] : []), ref]),
    statusEntries(ctx, cwd),
    readBlobs(
      ctx,
      cwd,
      dirs.map((dir) => {
        const readme = pickReadme(dir, filesByDir.get(dir) ?? [])
        return readme && `${ref}:${readme}`
      })
    )
  ])
  const changed = new Map<string, number>()
  for (const e of status) changed.set(topDirOf(e.path), (changed.get(topDirOf(e.path)) ?? 0) + 1)

  const now = ctx.now()
  const hasKey = !!getDeepseekKey(ctx)
  const overrides = ctx.config.get().overrides
  const failed = extractionFailures(ctx)

  return dirs.map((dir, i) => {
    const key = `${course.id}/${dir}`
    const pub = published.get(dir)
    const input: ExtractInput = {
      courseName: course.name,
      dir,
      readme: readmes[i]?.replace(/^﻿/, '').slice(0, README_MAX_CHARS) ?? null,
      files: (filesByDir.get(dir) ?? []).slice(0, FILES_MAX),
      publishedAt: pub?.first ?? null,
      now: now.toISOString()
    }

    let ex: Extracted
    let extraction: AssignmentInfo['extraction']
    let extractionError: string | undefined
    const cached = cachedExtraction(ctx, input)
    if (cached) {
      ex = cached
      extraction = 'done'
    } else {
      ex = extractByRules(input)
      extractionError = hasKey ? failed.get(key) : undefined
      extraction = !hasKey ? 'skipped' : extractionError ? 'failed' : 'pending'
    }

    const ov: AssignmentOverride = overrides[key] ?? {}
    const manual = ov.deadline !== undefined
    const deadline = manual ? (ov.deadline ?? null) : ex.deadline
    const archived = ov.archived ?? false
    const sub = submitted.get(dir)
    const changedFiles = changed.get(dir) ?? 0
    const info: AssignmentInfo = {
      key,
      courseId: course.id,
      courseName: course.name,
      dir,
      title: ov.title || ex.title,
      summary: ex.summary,
      requirements: ex.requirements,
      deadline,
      deadlineText: ex.deadlineText,
      deadlineSource: manual ? 'manual' : deadline ? ex.source : null,
      isAssignment: ex.isAssignment,
      hidden: ov.hidden ?? !ex.isAssignment,
      archived,
      publishedAt: pub?.first ?? null,
      updatedAt: pub?.last ?? null,
      status: submissionStatus(unpushed.has(dir), !!sub, changedFiles),
      lastSubmittedAt: sub?.last ?? null,
      changedFiles,
      category: archived || (deadline !== null && Date.parse(deadline) < now.getTime()) ? 'history' : 'ongoing',
      extraction
    }
    if (extractionError) info.extractionError = extractionError
    return { info, input }
  })
}

export async function scanCourseAssignments(ctx: AppContext, course: Course): Promise<AssignmentInfo[]> {
  return (await scanCourse(ctx, course)).map((s) => s.info)
}

/** ongoing 按截止时间升序（无截止时间排最后），history 按截止时间降序 */
function compareAssignments(a: AssignmentInfo, b: AssignmentInfo): number {
  if (a.category !== b.category) return a.category === 'ongoing' ? -1 : 1
  const ta = a.deadline ? Date.parse(a.deadline) : null
  const tb = b.deadline ? Date.parse(b.deadline) : null
  if (ta !== tb) {
    if (ta === null) return 1
    if (tb === null) return -1
    return a.category === 'ongoing' ? ta - tb : tb - ta
  }
  return a.key.localeCompare(b.key, 'zh-CN', { numeric: true })
}

export async function listAssignments(ctx: AppContext): Promise<AssignmentInfo[]> {
  const perCourse = await Promise.all(
    ctx.config.get().courses.map((course) =>
      // 一门课扫描失败（仓库损坏等）不影响其它课程的作业显示；课程状态里会另外体现错误
      scanCourseAssignments(ctx, course).catch((err: unknown) => {
        console.error(`[assignments] 扫描 ${course.id} 失败:`, err)
        return []
      })
    )
  )
  return perCourse.flat().sort(compareAssignments)
}

async function findScanned(ctx: AppContext, key: string): Promise<ScannedAssignment | null> {
  const slash = key.indexOf('/')
  if (slash <= 0) return null
  const dir = key.slice(slash + 1)
  if (!dir || dir.includes('/')) return null
  const course = ctx.config.course(key.slice(0, slash))
  if (!course) return null
  const [found] = await scanCourse(ctx, course, dir)
  return found ?? null
}

/** key = `${courseId}/${dir}` */
export async function getAssignment(ctx: AppContext, key: string): Promise<AssignmentInfo | null> {
  return (await findScanned(ctx, key))?.info ?? null
}

/** 整体替换该作业的手动设置；{} 表示删除 */
export async function setAssignmentOverride(ctx: AppContext, key: string, override: AssignmentOverride): Promise<AssignmentInfo> {
  if (!(await findScanned(ctx, key))) throw new UserError('找不到该作业')
  const clean: AssignmentOverride = {}
  if (override.title !== undefined) clean.title = override.title
  if (override.deadline !== undefined) {
    if (override.deadline !== null && Number.isNaN(Date.parse(override.deadline))) throw new UserError('截止时间格式不正确')
    clean.deadline = override.deadline
  }
  if (override.hidden !== undefined) clean.hidden = override.hidden
  if (override.archived !== undefined) clean.archived = override.archived
  ctx.config.update((c) => {
    if (Object.keys(clean).length) c.overrides[key] = clean
    else delete c.overrides[key]
  })
  ctx.emit({ type: 'assignments-changed' })
  const info = await getAssignment(ctx, key)
  if (!info) throw new UserError('找不到该作业')
  return info
}

/** 跳过缓存重新调用 DeepSeek 提取 */
export async function reextractAssignment(ctx: AppContext, key: string): Promise<AssignmentInfo> {
  const found = await findScanned(ctx, key)
  if (!found) throw new UserError('找不到该作业')
  await extractAssignment(ctx, found.input, { force: true })
  extractionFailures(ctx).delete(key)
  ctx.emit({ type: 'assignments-changed' })
  return (await getAssignment(ctx, key)) ?? found.info
}
