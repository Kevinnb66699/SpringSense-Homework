// 作业看板：扫描课程库的顶层文件夹，结合提交记录、未提交改动、AI/规则提取结果和手动设置生成 AssignmentInfo
import { ruleDeadline } from '@shared/courseDeadline'
import { topDirOf } from '@shared/fileUrl'
import { cycles, type ManualAssignment } from '@shared/manualAssignments'
import type { AssignmentInfo, AssignmentOverride, AssignmentTime, Course, SubmissionStatus } from '@shared/types'
import { activeAiProvider, aiFingerprint, RELAY_ID } from './aiProvider'
import { setEstimateMinutes, timeRecord } from './assignmentTime'
import { getDeepseekKey, requireCourse, type AppContext } from './context'
import { courseDeadlineRule } from './courseDeadlines'
import { deadlineLine, extractByRules, looksLikeAssignmentDir } from './deadlineRules'
import { GitError, UserError } from './errors'
import { attachedFiles, cachedEstimate, estimateAssignment, type AttachedFile, type Estimate, type EstimateInput } from './estimate'
import { cachedExtraction, extractAssignment, type ExtractInput, type Extracted } from './extractor'
import { manualFolders } from './manualAssignments'
import { isOsJunk } from './localFolder'
import { isRepo, ownEntries, resolvedMerges, revParse, statusEntries } from './repo'

export const README_NAME = /^readme(\.(md|markdown|txt))?$/i
export const README_MAX_CHARS = 12000
const FILES_MAX = 60
const LOG_HEADER = /^[0-9a-f]{40,64}\t(\S+)\t(.*)$/
/** `git ls-tree -z` 的一条：<mode> <type> <sha>\t<path> */
const TREE_ENTRY = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]+)$/
const BATCH_HEADER = /^([0-9a-f]{40,64}) (\w+) (\d+)$/
const EXTRACT_CONCURRENCY = 3
const ESTIMATE_CONCURRENCY = 2
const GIT_LOG_CONCURRENCY = 4
const EMIT_INTERVAL_MS = 500
/** 手动作业的文件夹没有老师写的作业说明：标题、截止时间不提取，也不在这里改 */
const MANUAL_EDIT_ON_BOARD = '这是你自己添加的作业，名称和截止时间请在看板上「编辑」它'

export interface ScannedAssignment {
  info: AssignmentInfo
  /** 交给 extractAssignment、estimateAssignment 的输入（refresh / 重新提取用） */
  input: EstimateInput
  /** 课程库版本里作业的 README 路径（input.readme 读的就是它；input.files 有数量上限，不一定包含它）；没有为 null */
  readmePath: string | null
  /** 作业说明读自课程库（老师的）；false = 没有课程库，读的是你自己的仓库 */
  fromCourseRepo: boolean
}

/** 免费 AI 只拿来读课程库里老师写的作业说明（见 scanCourse）：发请求前再看一次，期间换成了免费 AI 的也不发 */
const relayBlocked = (ctx: AppContext, s: ScannedAssignment): boolean => !s.fromCourseRepo && activeAiProvider(ctx).id === RELAY_ID

type FailureStore = WeakMap<AppContext, { provider: string; errors: Map<string, string> }>
const extractFailed: FailureStore = new WeakMap()
const estimateFailed: FailureStore = new WeakMap()

function failuresOf(ctx: AppContext, store: FailureStore): Map<string, string> {
  const provider = aiFingerprint(ctx)
  let f = store.get(ctx)
  if (!f || f.provider !== provider) store.set(ctx, (f = { provider, errors: new Map() }))
  return f.errors
}

/**
 * AI 提取失败的作业：key → 错误信息（列表里显示为 failed，不会自动反复重试）。
 * refresh 开始提取前清空（即下次 refresh 重试）；换了 AI 供应商、Key、模型、接口地址或 JSON 模式后自动作废。
 */
export function extractionFailures(ctx: AppContext): Map<string, string> {
  return failuresOf(ctx, extractFailed)
}

/** AI 预计用时失败的作业（规则同 extractionFailures：显示为 failed，下次 refresh 重试） */
export function estimateFailures(ctx: AppContext): Map<string, string> {
  return failuresOf(ctx, estimateFailed)
}

interface CommitTimes {
  first: string
  last: string
}

interface LogTimes {
  /** 顶层目录 → 改过它的提交中最早 / 最晚的提交时间 */
  dirs: Map<string, CommitTimes>
  /** opts.files 中的文件 → 最近一次修改它的提交时间 */
  files: Map<string, string>
}

/** 一次 `git log --no-merges` 取完各顶层目录（及指定文件）的提交时间；author：只看该邮箱作者的提交 */
async function commitTimes(ctx: AppContext, cwd: string, revs: string[], opts: { author?: string; files?: Set<string> } = {}): Promise<LogTimes> {
  const out = await ctx.git.runOk(['log', '--no-merges', '--format=%x00%H%x09%cI%x09%ae', '--name-only', '-z', ...revs, '--'], { cwd })
  const result: LogTimes = { dirs: new Map(), files: new Map() }
  const author = opts.author?.toLowerCase()
  let time: string | null = null
  for (const raw of out.split('\0')) {
    const token = raw.startsWith('\n') ? raw.slice(1) : raw
    if (!token) continue
    const header = LOG_HEADER.exec(token)
    if (header) {
      time = author === undefined || header[2].toLowerCase() === author ? header[1] : null
      continue
    }
    if (!time) continue
    const dir = topDirOf(token)
    const cur = result.dirs.get(dir)
    if (!cur) result.dirs.set(dir, { first: time, last: time })
    else {
      if (Date.parse(time) < Date.parse(cur.first)) cur.first = time
      if (Date.parse(time) > Date.parse(cur.last)) cur.last = time
    }
    if (opts.files?.has(token)) {
      const prev = result.files.get(token)
      if (!prev || Date.parse(time) > Date.parse(prev)) result.files.set(token, time)
    }
  }
  return result
}

/** target 相对 base 有改动的顶层目录。三点 diff：从两者的共同祖先算起，课程库后来的更新尚未进入 target 时不算 */
async function changedDirs(ctx: AppContext, cwd: string, base: string, target: string): Promise<Set<string>> {
  let r = await ctx.git.run(['diff', '--name-only', '--no-renames', '-z', `${base}...${target}`, '--'], { cwd })
  // 两边没有共同历史（手动填的课程库不是作业库的来源）时退回直接比较
  if (r.exitCode !== 0) r = await ctx.git.run(['diff', '--name-only', '--no-renames', '-z', base, target, '--'], { cwd })
  if (r.exitCode !== 0) throw new GitError(['diff', base, target], r.exitCode, r.stderr)
  return new Set(r.stdout.split('\0').filter(Boolean).map(topDirOf))
}

/** 学生提交时用的邮箱：与 identityArgs 一致，设置里的身份优先，否则 git 配置 */
async function studentEmail(ctx: AppContext, cwd: string): Promise<string | null> {
  const { name, email } = ctx.config.get().identity
  if (name && email) return email
  const r = await ctx.git.run(['config', '--get', 'user.email'], { cwd })
  return r.exitCode === 0 ? r.stdout.trim() || null : null
}

interface Blob {
  sha: string
  text: string
}

/** `git cat-file --batch` 一次读出多个 `<ref>:<path>` 的内容；读不到的为 null */
async function readBlobs(ctx: AppContext, cwd: string, specs: (string | null)[]): Promise<(Blob | null)[]> {
  const wanted = specs.filter((s): s is string => !!s && !s.includes('\n'))
  if (!wanted.length) return specs.map(() => null)
  const args = ['cat-file', '--batch']
  const r = await ctx.git.runBuffer(args, { cwd, stdin: wanted.join('\n') + '\n' })
  if (r.exitCode !== 0) throw new GitError(args, r.exitCode, r.stderr)
  const contents = new Map<string, Blob>()
  const buf = r.stdout
  let pos = 0
  for (const spec of wanted) {
    const nl = buf.indexOf(0x0a, pos)
    if (nl < 0) break
    const header = BATCH_HEADER.exec(buf.toString('utf8', pos, nl))
    pos = nl + 1
    if (!header) continue // missing / ambiguous
    const size = Number(header[3])
    if (header[2] === 'blob') contents.set(spec, { sha: header[1], text: buf.toString('utf8', pos, pos + size) })
    pos += size + 1
  }
  return specs.map((s) => (s ? contents.get(s) : undefined) ?? null)
}

const writtenAtCache = new WeakMap<AppContext, Map<string, string | null>>()

/**
 * README 里写截止时间的那一行（deadlineLine）以现在的文字首次出现在课程库的提交时间：`git log -S<这一行>` 里最早的提交。
 * 老师之后改 README 别处不影响它，改了这一行本身才会变。按（README blob、这一行）缓存在内存里，刷新列表不重复跑 git log。
 * README 里没有这样的行、或查询失败为 null。
 */
async function deadlineWrittenAt(ctx: AppContext, cwd: string, ref: string, path: string, blobSha: string, readme: string): Promise<string | null> {
  const line = deadlineLine(readme)
  if (!line) return null
  let cache = writtenAtCache.get(ctx)
  if (!cache) writtenAtCache.set(ctx, (cache = new Map()))
  const key = [cwd, path, blobSha, line].join('\0')
  const cached = cache.get(key)
  if (cached !== undefined) return cached
  const r = await ctx.git.run(['log', '--format=%cI', `-S${line}`, ref, '--', path], { cwd })
  if (r.exitCode !== 0) return null
  let oldest: string | null = null
  for (const t of r.stdout.split('\n')) if (t && (oldest === null || Date.parse(t) < Date.parse(oldest))) oldest = t
  cache.set(key, oldest)
  return oldest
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
 * 预计用时和实际用时；wantsEstimate：还没有 AI 的预计时，要不要在后台估计。
 * 还没按现在附上的文件估过的（正在等、没配置 AI、历史作业不再估），先显示上一次估的（或者以前只看 README 估的）
 */
function assignmentTime(ctx: AppContext, key: string, input: EstimateInput, wantsEstimate: boolean, failed: Map<string, string>): AssignmentTime {
  const est = cachedEstimate(ctx, input)
  const shown = est ?? cachedEstimate(ctx, { ...input, attached: [] })
  const rec = timeRecord(ctx, key)
  return {
    aiMinutes: shown?.minutes ?? null,
    aiBasis: shown?.basis ?? null,
    ai: est ? 'done' : !wantsEstimate ? 'skipped' : failed.has(key) ? 'failed' : 'pending',
    manualMinutes: rec.estimateMinutes ?? null,
    spentMs: rec.spentMs ?? 0
  }
}

/** 手动作业的文件夹：标题、说明、截止时间（这一期的）来自手动作业；没有老师写的作业说明，不提取、不找 AI 估计用时 */
function manualScanned(
  ctx: AppContext,
  course: Course,
  dir: string,
  m: ManualAssignment,
  sub: Pick<AssignmentInfo, 'status' | 'lastSubmittedAt' | 'changedFiles'>,
  now: Date,
  estimateFailed: Map<string, string>
): ScannedAssignment {
  const key = `${course.id}/${dir}`
  const input: ExtractInput = { courseName: course.name, dir, readme: null, files: [], publishedAt: null, deadlineWrittenAt: null, now: now.toISOString() }
  // 这一期：最后一期就是还没截止的那期（一次性的只有一期）
  const deadline = cycles(m, now).at(-1)?.toISOString() ?? null
  const info: AssignmentInfo = {
    key,
    courseId: course.id,
    courseName: course.name,
    dir,
    title: m.title,
    summary: m.note || null,
    requirements: [],
    deadline,
    deadlineText: null,
    deadlineSource: deadline ? 'manual' : null,
    isAssignment: true,
    hidden: false,
    archived: false,
    publishedAt: null,
    updatedAt: null,
    ...sub,
    category: sub.status === 'submitted' ? 'history' : 'ongoing',
    extraction: 'skipped',
    override: {},
    time: assignmentTime(ctx, key, input, false, estimateFailed),
    manualId: m.id
  }
  return { info, input, readmePath: null, fromCourseRepo: false }
}

/**
 * 扫描一门课的作业（课程库里的顶层文件夹）。git 查询按课程批量执行，与文件夹数量无关。
 * onlyDir：只返回这个文件夹（单个作业查询时用）。
 *
 * 已提交 = 作业库（origin）里该文件夹与课程库有差异（安全撤回后差异消失，回到未提交）；提交时间取最近一次改动它的学生提交。
 * 没有课程库（未配置 upstream）时无从比较：作业库里作者邮箱等于提交身份邮箱的提交算学生的提交（撤回无法识别）。
 *
 * 手动添加的作业建在作业库里的文件夹（manualFolders）不是课程里的作业：manualOnly 时只扫描它们（提交状态的算法同上），
 * 不传 onlyDir 时不在课程的作业里；onlyDir 是这样的文件夹时返回它。课程库里也有同名文件夹的是老师的作业，不算
 */
export async function scanCourse(ctx: AppContext, course: Course, onlyDir?: string, manualOnly = false): Promise<ScannedAssignment[]> {
  const cwd = course.localPath
  if (!isRepo(cwd)) return []
  const upstreamRef = `upstream/${course.upstreamBranch}`
  const originRef = `origin/${course.branch}`
  // 没有课程库时不看 upstream/（你自己的仓库清空课程库链接后，upstream 远端还留着，见 updateCourse）
  const [upstreamSha, originSha] = await Promise.all([course.upstreamUrl ? revParse(ctx, cwd, upstreamRef) : Promise.resolve(null), revParse(ctx, cwd, originRef)])
  const ref = upstreamSha ? upstreamRef : 'HEAD'

  // 课程库版本的文件树；仓库还没有任何提交（如正在 clone）时为空
  const tree = await ctx.git.run(['ls-tree', '-r', '-z', ref], { cwd })
  if (tree.exitCode !== 0) return []
  const filesByDir = new Map<string, string[]>()
  // 普通文件的 git 对象（符号链接、子模块不算）
  const blobs = new Map<string, string>()
  for (const entry of tree.stdout.split('\0')) {
    const [, mode, sha, path] = TREE_ENTRY.exec(entry) ?? []
    if (!path) continue
    const slash = path.indexOf('/')
    if (slash <= 0) continue
    const dir = path.slice(0, slash)
    if (dir.startsWith('.') || (onlyDir !== undefined && dir !== onlyDir)) continue
    const list = filesByDir.get(dir)
    if (list) list.push(path)
    else filesByDir.set(dir, [path])
    if (mode.startsWith('100')) blobs.set(path, sha)
  }
  // 手动作业的文件夹：没有课程库时作业库（HEAD）里有它们也不算课程里的作业
  const manualByDir = new Map<string, ManualAssignment>()
  for (const [dir, m] of manualFolders(ctx, course.id)) {
    if ((onlyDir !== undefined && dir !== onlyDir) || (upstreamSha && filesByDir.has(dir))) continue
    filesByDir.delete(dir)
    manualByDir.set(dir, m)
  }
  const dirs = onlyDir !== undefined ? [...filesByDir.keys(), ...manualByDir.keys()] : manualOnly ? [...manualByDir.keys()] : [...filesByDir.keys()]
  if (!dirs.length) return []
  const readmePaths = dirs.map((dir) => pickReadme(dir, filesByDir.get(dir) ?? []))
  const email = upstreamSha ? null : await studentEmail(ctx, cwd)
  // 本地有、作业库和课程库都没有的提交 = 未推送（排除课程库，否则合并进来但未推送的老师提交也会算进去）
  const pushedRefs = [...(originSha ? [originRef] : []), ...(upstreamSha ? [upstreamRef] : [])]

  const [published, submittedDirs, studentCommits, unpushed, merges, status, readmes] = await Promise.all([
    commitTimes(ctx, cwd, [ref], { files: new Set(readmePaths.filter((p): p is string => !!p)) }),
    originSha && upstreamSha ? changedDirs(ctx, cwd, upstreamRef, originRef) : null,
    // 作业库里有、课程库里没有的提交 = 学生的提交；没有课程库时按作者邮箱认
    originSha && upstreamSha
      ? commitTimes(ctx, cwd, [originRef, '--not', upstreamRef])
      : originSha && email
        ? commitTimes(ctx, cwd, [originRef], { author: email })
        : null,
    commitTimes(ctx, cwd, pushedRefs.length ? ['HEAD', '--not', ...pushedRefs] : ['HEAD']),
    // 解决冲突时写的内容在合并提交里，还没推送的话这个作业也算没推送
    originSha ? resolvedMerges(ctx, cwd, ['HEAD', '--not', ...pushedRefs]) : [],
    statusEntries(ctx, cwd),
    readBlobs(
      ctx,
      cwd,
      readmePaths.map((readme) => readme && `${ref}:${readme}`)
    )
  ])
  const unpushedDirs = new Set([...unpushed.dirs.keys(), ...merges.flatMap((m) => m.files.map(topDirOf))])
  // 合并进行中：合并带进来的条目不算学生的改动；.DS_Store 这类系统放的文件也不算
  const changed = new Map<string, number>()
  for (const e of ownEntries(cwd, status).filter((x) => !isOsJunk(x))) changed.set(topDirOf(e.path), (changed.get(topDirOf(e.path)) ?? 0) + 1)

  const readmeTexts = readmes.map((b) => b?.text.replace(/^\uFEFF/, '').slice(0, README_MAX_CHARS) ?? null)
  const writtenAt: (string | null)[] = dirs.map(() => null)
  await runLimited(
    dirs.map((_, i) => i),
    GIT_LOG_CONCURRENCY,
    async (i) => {
      const path = readmePaths[i]
      const sha = readmes[i]?.sha
      const text = readmeTexts[i]
      if (path && sha && text) writtenAt[i] = await deadlineWrittenAt(ctx, cwd, ref, path, sha, text)
    }
  )

  const now = ctx.now()
  // 免费 AI 只拿来读课程库里老师写的作业说明：没有课程库时读的是你自己的仓库（「作业说明」可能就是你的答案），不自动发出去
  const hasKey = !!getDeepseekKey(ctx) && (!!upstreamSha || activeAiProvider(ctx).id !== RELAY_ID)
  const { overrides } = ctx.config.get()
  const rule = courseDeadlineRule(ctx, course.id)
  const failed = extractionFailures(ctx)
  const estimateFailed = estimateFailures(ctx)

  return dirs.map((dir, i) => {
    const key = `${course.id}/${dir}`
    const sub = studentCommits?.dirs.get(dir)
    const submitted = submittedDirs ? submittedDirs.has(dir) : !!sub
    const changedFiles = changed.get(dir) ?? 0
    const status = submissionStatus(unpushedDirs.has(dir), submitted, changedFiles)
    const lastSubmittedAt = submitted ? (sub?.last ?? null) : null
    const m = manualByDir.get(dir)
    if (m) return manualScanned(ctx, course, dir, m, { status, lastSubmittedAt, changedFiles }, now, estimateFailed)
    const pub = published.dirs.get(dir)
    const readmePath = readmePaths[i]
    const files = filesByDir.get(dir) ?? []
    const input: EstimateInput = {
      courseName: course.name,
      dir,
      readme: readmeTexts[i],
      files: files.slice(0, FILES_MAX),
      // 没有课程库时这些是你自己的文件：不发
      attached: upstreamSha ? attachedFiles(files.flatMap((path) => { const sha = blobs.get(path); return sha ? [{ path, sha }] : [] }), readmePath ?? null) : [],
      publishedAt: pub?.first ?? null,
      // 找不到截止时间那一行时退回 README 最后修改时间
      deadlineWrittenAt: writtenAt[i] ?? (readmePath && published.files.get(readmePath)) ?? null,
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
    const archived = ov.archived ?? false
    const hidden = ov.hidden ?? !(ex.isAssignment || looksLikeAssignmentDir(dir))
    // 手动设置的（包括「没有截止时间」）优先，然后是 README 里找到的（AI / 规则）；都没有的、没隐藏的才按这门课的默认截止时间算（要有发布时间）。
    // 没有课程库时不按默认：那时的「发布时间」是你自己第一次提交这个文件夹的时间，不是老师发布的。
    // AI 还在提取时也先按默认的显示（和规则找到的一样，AI 找到了再换掉；提取中的不提醒，见 reminders.ts 的 needsReminder）
    const byCourse = !manual && !ex.deadline && !hidden && upstreamSha && rule && pub ? ruleDeadline(rule, pub.first) : null
    const deadline = manual ? (ov.deadline ?? null) : (ex.deadline ?? byCourse)
    const category = archived || status === 'submitted' ? 'history' : 'ongoing'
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
      deadlineSource: manual ? 'manual' : ex.deadline ? ex.source : byCourse ? 'course' : null,
      ...(byCourse && rule ? { defaultRule: rule } : {}),
      isAssignment: ex.isAssignment || looksLikeAssignmentDir(dir),
      hidden,
      archived,
      publishedAt: pub?.first ?? null,
      updatedAt: pub?.last ?? null,
      status,
      lastSubmittedAt,
      changedFiles,
      category,
      extraction,
      override: { ...ov },
      // 已隐藏的、历史作业不再找 AI 估计（缓存里有就照样显示）
      time: assignmentTime(ctx, key, input, hasKey && !hidden && category === 'ongoing', estimateFailed)
    }
    if (extractionError) info.extractionError = extractionError
    return { info, input, readmePath: readmePath ?? null, fromCourseRepo: !!upstreamSha }
  })
}

export async function scanCourseAssignments(ctx: AppContext, course: Course): Promise<AssignmentInfo[]> {
  return (await scanCourse(ctx, course)).map((s) => s.info)
}

/** ongoing 按截止时间升序（无截止时间排最后），history 按截止时间降序 */
export function compareAssignments(a: AssignmentInfo, b: AssignmentInfo): number {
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

/** 有尚未提取的作业时在后台开始提取，有等待 AI 预计用时的在后台开始估计（都不等待），完成后通过 assignments-changed 通知刷新 */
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
  const list = perCourse.flat().sort(compareAssignments)
  if (list.some((a) => a.extraction === 'pending')) scheduleExtraction(ctx).catch((err: unknown) => console.error('[assignments] AI 提取失败:', err))
  if (list.some(waitsForEstimate)) scheduleEstimates(ctx).catch((err: unknown) => console.error('[assignments] AI 预计用时失败:', err))
  return list
}

/** 等 AI 预计用时、并且已经提取完（提取可能判断出这不是作业而隐藏它，先不估） */
function waitsForEstimate(a: AssignmentInfo): boolean {
  return a.time.ai === 'pending' && a.extraction !== 'pending'
}

interface BackgroundJob {
  promise: Promise<void>
  /** 运行期间又被调用：本轮结束后再扫描一轮，捡起期间新出现的作业 */
  again: boolean
}

const extractionJobs = new WeakMap<AppContext, BackgroundJob>()
const estimateJobs = new WeakMap<AppContext, BackgroundJob>()

/** 同一时间只有一个任务，运行中再调用返回同一个 Promise（本轮结束后再跑一轮） */
function runJob(ctx: AppContext, jobs: WeakMap<AppContext, BackgroundJob>, once: (ctx: AppContext) => Promise<void>): Promise<void> {
  const running = jobs.get(ctx)
  if (running) {
    running.again = true
    return running.promise
  }
  const job: BackgroundJob = { promise: Promise.resolve(), again: true }
  jobs.set(ctx, job)
  job.promise = (async () => {
    try {
      while (job.again) {
        job.again = false
        await once(ctx)
      }
    } finally {
      jobs.delete(ctx)
    }
  })()
  return job.promise
}

/**
 * 后台提取所有 extraction === 'pending' 的作业（含隐藏的），并发 3，每完成一个 emit assignments-changed（节流）。
 * 同一时间只有一个任务，运行中再调用返回同一个 Promise。
 * 失败记入 extractionFailures（显示为 failed，不再是 pending），所以不会被列表刷新反复触发；下次 refresh / 重新提取时重试。
 */
export function scheduleExtraction(ctx: AppContext): Promise<void> {
  return runJob(ctx, extractionJobs, (c) =>
    processPending(c, (s) => s.info.extraction === 'pending', EXTRACT_CONCURRENCY, extractionFailures(c), (s) =>
      relayBlocked(c, s) ? Promise.resolve() : extractAssignment(c, s.input)
    )
  )
}

function estimate(ctx: AppContext, s: ScannedAssignment, force = false): Promise<Estimate> {
  const cwd = requireCourse(ctx, s.info.courseId).localPath
  const read = async (files: AttachedFile[]): Promise<(string | null)[]> => (await readBlobs(ctx, cwd, files.map((f) => f.sha))).map((b) => b?.text ?? null)
  return estimateAssignment(ctx, s.input, { force, read })
}

/**
 * 后台为等待中的作业（进行中、没隐藏、已经提取完）估计用时，并发 2；规则同 scheduleExtraction，失败记入 estimateFailures。
 * 后台提取还在进行时先等它结束：不和提取抢供应商的并发和请求额度（提取失败在卡片上更显眼）
 */
export function scheduleEstimates(ctx: AppContext): Promise<void> {
  return runJob(ctx, estimateJobs, async (c) => {
    await extractionJobs.get(c)?.promise.catch(() => {})
    await processPending(c, (s) => waitsForEstimate(s.info), ESTIMATE_CONCURRENCY, estimateFailures(c), (s) =>
      relayBlocked(c, s) ? Promise.resolve() : estimate(c, s)
    )
  })
}

async function processPending(
  ctx: AppContext,
  wanted: (s: ScannedAssignment) => boolean,
  limit: number,
  failed: Map<string, string>,
  work: (s: ScannedAssignment) => Promise<unknown>
): Promise<void> {
  const pending: ScannedAssignment[] = []
  for (const course of ctx.config.get().courses) {
    try {
      pending.push(...(await scanCourse(ctx, course)).filter(wanted))
    } catch (err) {
      console.error(`[assignments] 扫描 ${course.id} 失败:`, err)
    }
  }
  const notify = throttle(() => ctx.emit({ type: 'assignments-changed' }), EMIT_INTERVAL_MS)
  await runLimited(pending, limit, async (s) => {
    try {
      await work(s)
    } catch (err) {
      failed.set(s.info.key, err instanceof Error ? err.message : String(err))
    }
    notify.call()
  })
  notify.flush()
}

async function runLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++])
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

/** 最多每 ms 毫秒执行一次，期间的调用合并到末尾执行；flush 立即执行尚未执行的那次 */
function throttle(fn: () => void, ms: number): { call(): void; flush(): void } {
  let last = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const fire = (): void => {
    timer = null
    last = Date.now()
    fn()
  }
  return {
    call() {
      if (timer) return
      const wait = last + ms - Date.now()
      if (wait <= 0) fire()
      else timer = setTimeout(fire, wait)
    },
    flush() {
      if (!timer) return
      clearTimeout(timer)
      fire()
    }
  }
}

/**
 * 手动作业建在作业库里的文件夹的提交状态（看板上手动作业的卡片显示）：不在 listAssignments 里，同一个文件夹不会又是一张课程作业的卡片。
 * 一门课扫描失败不影响别的课
 */
export async function listManualFolders(ctx: AppContext): Promise<AssignmentInfo[]> {
  const perCourse = await Promise.all(
    ctx.config.get().courses.map(async (course) => {
      if (!manualFolders(ctx, course.id).size) return []
      try {
        return (await scanCourse(ctx, course, undefined, true)).map((s) => s.info)
      } catch (err) {
        console.error(`[assignments] 扫描 ${course.id} 的手动作业文件夹失败:`, err)
        return []
      }
    })
  )
  return perCourse.flat()
}

/** key = `${courseId}/${dir}`：扫描这一个作业（也可以是手动作业的文件夹，info.manualId）；找不到返回 null */
export async function findScanned(ctx: AppContext, key: string): Promise<ScannedAssignment | null> {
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
  const found = await findScanned(ctx, key)
  if (!found) throw new UserError('找不到该作业')
  if (found.info.manualId) throw new UserError(MANUAL_EDIT_ON_BOARD)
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

/**
 * 跳过缓存重新调用 AI 提取；没隐藏的作业同时在后台重新估计用时（估计失败不影响提取，记入 estimateFailures）。
 * 分项估计比提取慢得多（实测 3–32 秒，提取一般几秒），不让按钮等它：先显示原来的预计，估完再通知看板
 */
export async function reextractAssignment(ctx: AppContext, key: string): Promise<AssignmentInfo> {
  const found = await findScanned(ctx, key)
  if (!found) throw new UserError('找不到该作业')
  if (found.info.manualId) throw new UserError(MANUAL_EDIT_ON_BOARD)
  if (relayBlocked(ctx, found)) throw new UserError('这门课没有课程库，作业说明读的是你自己的仓库，不会发给免费 AI；在设置里填自己的 DeepSeek Key 后可以重新提取')
  if (!found.info.hidden) {
    estimate(ctx, found, true)
      .then(
        () => estimateFailures(ctx).delete(key),
        (err: unknown) => estimateFailures(ctx).set(key, err instanceof Error ? err.message : String(err))
      )
      .then(() => ctx.emit({ type: 'assignments-changed' }))
  }
  await extractAssignment(ctx, found.input, { force: true })
  extractionFailures(ctx).delete(key)
  ctx.emit({ type: 'assignments-changed' })
  return (await getAssignment(ctx, key)) ?? found.info
}

/** 你自己的预计用时（分钟）；null = 清除，改回 AI 的预计 */
export async function setAssignmentEstimate(ctx: AppContext, key: string, minutes: number | null): Promise<AssignmentInfo> {
  if (!(await findScanned(ctx, key))) throw new UserError('找不到该作业')
  setEstimateMinutes(ctx, key, minutes)
  ctx.emit({ type: 'assignments-changed' })
  const info = await getAssignment(ctx, key)
  if (!info) throw new UserError('找不到该作业')
  return info
}
