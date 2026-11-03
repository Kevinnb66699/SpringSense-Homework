// 老师的评语：老师批改后直接推到学生作业库（origin）里的评语文件（如 assignment-1/REVIEW.md、assignment-02/feedback.md）。
// 它们不经过课程库；同步时先合并作业库，评语就到了本地的文件夹里（定时刷新怕打扰你时先不合并，等手动刷新）。
// 每次获取更新（fetch origin + upstream）之后看看 origin/<分支> 上有没有新的评语（detect），界面上弹出提示、卡片上标「新评语」；
// 内容只从 origin/<分支> 读（git cat-file），这里不合并、不改动本地仓库。
// 看过、提示过哪个版本（文件的 blob）单独存在 userData/feedback.json（写法同备忘录的 memos.json）：热更新退回的旧版本完全不碰这个文件。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import type { Course, TeacherFeedback, TeacherFeedbackContent } from '@shared/types'
import { getBusy, requireCourse, type AppContext } from './context'
import { GitError, UserError } from './errors'
import { isBinary, normalizeRepoPath } from './files'
import { isRepo, revParse } from './repo'

/** 文件名（去掉扩展名，不分大小写）是这些的算评语，可以带个简单的编号：feedback、Feedback-1、REVIEW、review_v2、评语2 */
const NAME_RE = /^(?:feedback|reviews?|评语|反馈|批改|点评)(?:[-_ ]?v?\d+)?$/i
/** 提交说明里提到这些的，改到的文件也算评语（「assignment-1 review」「Add assignment-02 feedback」）；英文的词前面不能是字母（preview 不算） */
const MESSAGE_RE = /(?<![a-z])(?:feedback|review|grading)|评语|评价|反馈|批改|点评|评分/i
/** 按文本显示的上限（和本地文件一样）；更大的到 GitHub 上看 */
const TEXT_MAX = 5 * 1024 * 1024
const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/

/** origin/<分支> 上的一份评语（还没算看过、提示过） */
interface Found {
  path: string
  dir: string
  /** 评语的版本：老师最后一次改它之后的 blob（之后你自己的提交、合并改到它都不算新的版本，看过、提示过都按它记） */
  blob: string
  /** 作业库上现在的 blob（评语窗口显示的内容；可能带着你之后的改动） */
  current: string
  author: string
  date: string
  subject: string
  /** 老师最后一次改了之后你自己又改过这个文件（比如在评语里写了回复又推送了；合并不算）：这个版本你当然看过 */
  byStudent: boolean
}

interface CourseRecord {
  /** 第一次检查这门课的时间：那时已有的评语都算看过、提示过（不弹） */
  since: string
  /** 那时这门课的添加时间：移除后重新添加的课重新从「已有的都算看过」开始 */
  addedAt: string
  /** 上次检查时的课程库和分支（没有课程库为 null 和 ''）：换了、清空了课程库时，新列出来的是课程库里本来就有的东西，记为看过、提示过 */
  upstreamUrl: string | null
  upstreamBranch: string
  /** 仓库内路径 → 看过的版本（blob） */
  seen: Map<string, string>
  /** 仓库内路径 → 提示过的版本 */
  notified: Map<string, string>
  /** 别的字段（以后的版本加的）：原样写回去 */
  extra: Record<string, unknown>
}

interface FeedbackData {
  /** 文件的版本：以后的版本写的（大于 1）照原样写回去，不改小 */
  version: number
  courses: Map<string, CourseRecord>
  /** 文件里别的顶层字段（以后的版本加的）：原样写回去 */
  extra: Record<string, unknown>
}

const fresh = (): FeedbackData => ({ version: 1, courses: new Map(), extra: {} })
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

const stores = new WeakMap<AppContext, FeedbackData>()
/** 每门课上次检查的结果：作业库、课程库的分支和你的身份都没变时直接用 */
const scans = new WeakMap<AppContext, Map<string, { key: string; found: Found[] }>>()
/** 每门课上次告诉界面的评语（路径 + 版本）：变了才发 feedback-changed */
const reported = new WeakMap<AppContext, Map<string, string>>()

function perCtx<T>(map: WeakMap<AppContext, Map<string, T>>, ctx: AppContext): Map<string, T> {
  let m = map.get(ctx)
  if (!m) map.set(ctx, (m = new Map()))
  return m
}

function storeFile(ctx: AppContext): string {
  return join(ctx.paths.userData, 'feedback.json')
}

function readMap(v: unknown): Map<string, string> {
  const m = new Map<string, string>()
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, b] of Object.entries(v)) if (k && typeof b === 'string' && SHA_RE.test(b)) m.set(k, b)
  return m
}

/** 文件里的一门课：改坏了的不要（当作没检查过，下次从「已有的都算看过」开始） */
function readCourse(v: unknown): CourseRecord | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const { since, addedAt, upstreamUrl, upstreamBranch, seen, notified, ...extra } = v as Record<string, unknown>
  if (typeof since !== 'string' || typeof addedAt !== 'string') return null
  return {
    since,
    addedAt,
    upstreamUrl: typeof upstreamUrl === 'string' ? upstreamUrl : null,
    upstreamBranch: typeof upstreamBranch === 'string' ? upstreamBranch : '',
    seen: readMap(seen),
    notified: readMap(notified),
    extra
  }
}

/**
 * 坏了的文件另存为 .bak（已经有 .bak 就另起一个名字），然后从空的开始（每门课重新从「已有的都算看过」开始，不会弹出一堆旧的）。
 * 改名不行就把读到的内容原样写一份；连这也不行就不往下走（抛错、不缓存）：没留底之前不能用空的覆盖它
 */
function setAside(file: string, buf: Buffer, err: unknown): void {
  const bak = existsSync(`${file}.bak`) ? `${file}.${Date.now()}.bak` : `${file}.bak`
  try {
    renameSync(file, bak)
  } catch {
    try {
      writeFileSync(bak, buf)
    } catch (e) {
      throw new UserError('老师评语的记录文件坏了，也没能另存一份，请稍后再试', errText(e))
    }
  }
  console.error(`[feedback] ${file} 读不出来，已另存为 ${bak}，从空的开始:`, err)
}

function parse(file: string, buf: Buffer): FeedbackData {
  try {
    const raw = JSON.parse(buf.toString('utf8')) as Record<string, unknown> | null
    if (!raw || typeof raw !== 'object' || !raw.courses || typeof raw.courses !== 'object' || Array.isArray(raw.courses)) throw new Error('不是评语的记录文件')
    const { version, courses, ...extra } = raw
    const data: FeedbackData = { ...fresh(), extra }
    if (typeof version === 'number' && Number.isInteger(version) && version > 1) data.version = version
    for (const [id, v] of Object.entries(courses as Record<string, unknown>)) {
      const rec = readCourse(v)
      if (rec) data.courses.set(id, rec)
    }
    return data
  } catch (err) {
    setAside(file, buf, err)
    return fresh()
  }
}

function load(ctx: AppContext): FeedbackData {
  const cached = stores.get(ctx)
  if (cached) return cached
  const file = storeFile(ctx)
  let buf: Buffer | null = null
  try {
    buf = readFileSync(file)
  } catch (err) {
    // 还没有这个文件就是还没检查过。别的读不出来（被别的程序占着）多半一会儿就好：不当成坏文件、不缓存，更不能从空的开始再保存
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new UserError('老师评语的记录暂时读不出来，请稍后再试', errText(err))
  }
  const data = buf ? parse(file, buf) : fresh()
  stores.set(ctx, data)
  return data
}

/** 先写文件（临时文件 + 改名），写成功了才换掉内存里的 */
function save(ctx: AppContext, data: FeedbackData): void {
  const file = storeFile(ctx)
  const courses = Object.fromEntries(
    [...data.courses].map(([id, r]) => [
      id,
      {
        ...r.extra,
        since: r.since,
        addedAt: r.addedAt,
        upstreamUrl: r.upstreamUrl,
        upstreamBranch: r.upstreamBranch,
        seen: Object.fromEntries(r.seen),
        notified: Object.fromEntries(r.notified)
      }
    ])
  )
  try {
    mkdirSync(ctx.paths.userData, { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify({ ...data.extra, version: data.version, courses }), 'utf8')
    renameSync(`${file}.tmp`, file)
  } catch (err) {
    throw new UserError('老师评语的记录没能保存到这台电脑上', errText(err))
  }
  stores.set(ctx, data)
}

export interface Me {
  names: Set<string>
  emails: Set<string>
  logins: Set<string>
}

const norm = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase()

/**
 * 你自己是谁（你的提交不是评语）：设置里的提交身份、这个仓库里提交实际用的身份（没设置时 git 用电脑上的配置），
 * 连接 GitHub 的账号（Token 或测通的 SSH 密钥），以及作业库的主人（fork 在你自己的账号下）。
 * 提交历史也用它认出作业库上老师的提交（不算你的、不能撤回，见 history.ts）
 */
export async function whoAmI(ctx: AppContext, course: Course): Promise<Me> {
  const c = ctx.config.get()
  const me: Me = { names: new Set(), emails: new Set(), logins: new Set() }
  const add = (set: Set<string>, v: string | null | undefined): void => {
    if (norm(v)) set.add(norm(v))
  }
  add(me.names, c.identity.name)
  add(me.emails, c.identity.email)
  // -z：每一项是「键\n值\0」
  const r = await ctx.git.run(['config', '-z', '--includes', '--get-regexp', '^user\\.(name|email)$'], { cwd: course.localPath })
  if (r.exitCode === 0)
    for (const rec of r.stdout.split('\0')) {
      const i = rec.indexOf('\n')
      if (i > 0) add(rec.slice(0, i) === 'user.name' ? me.names : me.emails, rec.slice(i + 1))
    }
  for (const login of [c.github.login, c.ssh.verifiedLogin, course.owner]) add(me.logins, login)
  return me
}

/** 提交的作者是不是你：邮箱或名字和你的提交身份一样，或者名字、邮箱 @ 前面（含 GitHub 的 <id>+<用户名>@users.noreply.github.com）是你的 GitHub 用户名 */
export function isMe(me: Me, name: string, email: string): boolean {
  const n = norm(name)
  const e = norm(email)
  if ((e && me.emails.has(e)) || (n && me.names.has(n))) return true
  const at = e.lastIndexOf('@')
  const local = at > 0 ? e.slice(0, at) : ''
  const login = e.endsWith('@users.noreply.github.com') ? local.replace(/^\d+\+/, '') : local
  return (!!n && me.logins.has(n)) || (!!login && me.logins.has(login))
}

/** 评语算在哪个作业下：顶层文件夹；放在仓库根目录的是 '' */
const dirOf = (path: string): string => (path.includes('/') ? path.slice(0, path.indexOf('/')) : '')
/** 隐藏的文件和文件夹（.github/ 里的自动评分配置之类）不是给你看的评语 */
const hidden = (path: string): boolean => path.split('/').some((s) => s.startsWith('.'))
const stemOf = (path: string): string => {
  const base = posix.basename(path)
  const ext = posix.extname(base)
  return ext && ext !== base ? base.slice(0, -ext.length) : base
}

/** 应用读写不了的路径（带反斜杠等，见 normalizeRepoPath）：不列，不然看不了、也记不下提示过，每次都会再弹 */
const usable = (path: string): boolean => {
  try {
    return normalizeRepoPath(path) === path
  } catch {
    return false
  }
}

/**
 * origin/<分支> 上的评语：作业库里有、课程库（upstream/<分支>）里没有的非合并提交（合并进来的老师在课程库的提交、合并提交都不算；
 * 没有课程库时是作业库的全部提交），作者不是你，新增或修改了的文件，文件名是评语（见 NAME_RE）或者提交说明里提到了评语（MESSAGE_RE）。
 * 只列作业库上现在还在的文件；版本是老师最后一次改它之后的 blob：之后你自己的提交、合并（比如推送被拒绝后合并了作业库）改到它不算新的评语。
 * 同一个文件按最近一次这样的提交算老师、时间和说明。origin / upstream 是这次检查用的提交（同一时刻的分支），upstream 为 null = 没有课程库
 */
async function detect(ctx: AppContext, course: Course, origin: string, upstream: string | null): Promise<Found[]> {
  const cwd = course.localPath
  const me = await whoAmI(ctx, course)
  // 提交信息放在最后（可以有好几行）；-z 时它后面是 \0，然后是一对对的「改动\0路径\0」（--raw：「:旧模式 新模式 旧 blob 新 blob 状态」，
  // 合并提交是和每个父提交都不一样的文件：「::」开头、每个父提交一个模式、blob 和状态字母，倒数第二个是合并后的 blob）。
  // 按 UTF-8 输出：设了 i18n.logOutputEncoding（如 gbk）时中文的名字、说明也认得出来
  const args = [
    'log',
    '--no-renames',
    '--root',
    '--no-show-signature',
    '--encoding=UTF-8',
    '-z',
    '--raw',
    '--no-abbrev',
    '--diff-merges=dense-combined',
    '--diff-filter=AM',
    '--format=%x1e%H%x1f%an%x1f%ae%x1f%aI%x1f%B',
    origin
  ]
  if (upstream) args.push(`^${upstream}`)
  const r = await ctx.git.run([...args, '--'], { cwd })
  if (r.exitCode !== 0) throw new GitError(args, r.exitCode, r.stderr || r.stdout)

  interface Commit {
    author: string
    date: string
    subject: string
    mine: boolean
    mentions: boolean
  }
  /** 路径 → 老师（不是你）最近一次改了它之后的 blob */
  const version = new Map<string, string>()
  /** 老师最近一次改了之后，你自己又提交过改动的路径（合并不算） */
  const edited = new Set<string>()
  /** 路径 → 最近一次把它算成评语的老师的提交 */
  const teacher = new Map<string, Commit>()
  let commit: Commit | null = null
  const tokens = r.stdout.split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i].replace(/^\n/, '')
    if (tok.startsWith('\x1e')) {
      const [, author = '', email = '', date = '', ...rest] = tok.slice(1).split('\x1f')
      const message = rest.join('\x1f')
      commit = { author, date: date.trim(), subject: message.split('\n')[0].trim(), mine: isMe(me, author, email), mentions: MESSAGE_RE.test(message) }
      continue
    }
    if (!commit || !tok.startsWith(':')) continue
    const path = tokens[++i]
    const fields = tok.split(' ')
    const blob = fields.at(-2) ?? ''
    if (!path || !/^[AM]+$/.test(fields.at(-1) ?? '') || !SHA_RE.test(blob) || hidden(path) || !usable(path)) continue
    const merge = tok.startsWith('::')
    // 从新到旧：碰到老师的改动之前碰到的都是你在老师之后做的
    if (!version.has(path)) {
      if (!commit.mine) version.set(path, blob)
      else if (!merge) edited.add(path)
    }
    if (!merge && !commit.mine && !teacher.has(path) && (commit.mentions || NAME_RE.test(stemOf(path)))) teacher.set(path, commit)
  }
  if (!teacher.size) return []

  const blobs = new Map<string, string>()
  for (const rec of (await ctx.git.runOk(['ls-tree', '-r', '-z', origin], { cwd })).split('\0')) {
    const m = /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(rec)
    if (m) blobs.set(m[2], m[1])
  }
  const found: Found[] = []
  for (const [path, c] of teacher) {
    const current = blobs.get(path)
    if (current)
      found.push({
        path,
        dir: dirOf(path),
        blob: version.get(path) ?? current,
        current,
        author: c.author,
        date: c.date,
        subject: c.subject,
        byStudent: edited.has(path)
      })
  }
  return found
}

/** 这门课现在的评语（作业库、课程库的分支和你的身份都没变时用上次的结果）；不能检查时为 null */
async function scan(ctx: AppContext, course: Course): Promise<Found[] | null> {
  const cwd = course.localPath
  const origin = `origin/${course.branch}`
  const upstream = course.upstreamUrl ? `upstream/${course.upstreamBranch}` : null
  const [originSha, upstreamSha] = await Promise.all([revParse(ctx, cwd, origin), upstream ? revParse(ctx, cwd, upstream) : Promise.resolve(null)])
  // 作业库的分支还没获取到；有课程库却还没获取到它的分支（这时分不出哪些是课程库里老师自己的提交）
  if (!course.branch || !originSha || (upstream && (!course.upstreamBranch || !upstreamSha))) return null
  const c = ctx.config.get()
  const key = JSON.stringify([cwd, originSha, upstreamSha, c.identity, c.github.login, c.ssh.verifiedLogin, course.owner])
  const cache = perCtx(scans, ctx)
  const hit = cache.get(course.id)
  if (hit?.key === key) return hit.found
  const found = await detect(ctx, course, originSha, upstreamSha)
  cache.set(course.id, { key, found })
  return found
}

function toItem(course: Course, rec: CourseRecord, f: Found): TeacherFeedback {
  const seen = rec.seen.get(f.path) === f.blob
  return {
    courseId: course.id,
    courseName: course.name,
    path: f.path,
    dir: f.dir,
    blob: f.blob,
    author: f.author,
    date: f.date,
    subject: f.subject,
    seen,
    notified: seen || rec.notified.get(f.path) === f.blob
  }
}

/**
 * 检查一门课的评语，返回带着看过、提示过的列表。第一次检查这门课（升级到有评语提示的版本后、新添加的课）时已有的都记为看过、提示过，不弹；
 * 什么都没找到也记下检查过，之后来的第一份评语照样会弹。正在下载、还没下载到本地、不能检查（还没检查过的课正在获取更新时也是）时返回 []，不记。
 * quiet：不发 feedback-changed（调用方自己拿结果）
 */
async function checkCourse(ctx: AppContext, courseId: string, quiet: boolean): Promise<TeacherFeedback[]> {
  return ctx.withCourseLock(`${courseId}:feedback`, async () => {
    const course = ctx.config.course(courseId)
    const busy = course ? getBusy(ctx, courseId) : undefined
    if (!course || !isRepo(course.localPath) || busy?.phase === 'clone') return []
    const found = await scan(ctx, course)
    if (!found) return []
    // 从这里到保存不再等待：几门课同时检查也不会互相覆盖 feedback.json
    const data = load(ctx)
    const old = data.courses.get(courseId)
    const known = old && old.addedAt === course.addedAt ? old : null
    // 还没检查过的课正在获取更新、合并（刚添加、同步中）：等它做完再把已有的记为看过（拿获取之前的分支记的话，获取到的已有评语会被当成新的弹出来）
    if (!known && (busy || getBusy(ctx, courseId))) return []
    const upstreamUrl = course.upstreamUrl ?? null
    const upstreamBranch = upstreamUrl ? course.upstreamBranch : ''
    const all = (list: Found[]): Map<string, string> => new Map(list.map((f) => [f.path, f.blob]))
    let rec: CourseRecord = known ?? {
      since: ctx.now().toISOString(),
      addedAt: course.addedAt,
      upstreamUrl,
      upstreamBranch,
      seen: all(found),
      notified: all(found),
      extra: {}
    }
    if (rec.upstreamUrl !== upstreamUrl || rec.upstreamBranch !== upstreamBranch) {
      // 换了、清空了课程库：哪些是课程库里老师自己的提交跟着变了，新列出来的（以前没记过的）多半是课程库里本来就有的东西，记为看过、提示过，不弹
      const fresh = all(found.filter((f) => !rec.seen.has(f.path) && !rec.notified.has(f.path)))
      rec = { ...rec, upstreamUrl, upstreamBranch, seen: new Map([...rec.seen, ...fresh]), notified: new Map([...rec.notified, ...fresh]) }
    }
    const mine = found.filter((f) => f.byStudent && rec.seen.get(f.path) !== f.blob)
    if (mine.length) rec = { ...rec, seen: new Map([...rec.seen, ...mine.map((f): [string, string] => [f.path, f.blob])]) }
    if (rec !== old) save(ctx, { ...data, courses: new Map(data.courses).set(courseId, rec) })
    const sig = found.map((f) => `${f.path}\0${f.blob}`).join('\n')
    const last = perCtx(reported, ctx)
    const changed = rec !== old || last.get(courseId) !== sig
    // 只记告诉了界面的（quiet 的结果界面不一定拿得到，比如读评语时）：不然获取更新后真正检查时会以为界面已经知道了。quiet 的只用来记第一次
    if (!quiet || !last.has(courseId)) last.set(courseId, sig)
    if (changed && !quiet) ctx.emit({ type: 'feedback-changed' })
    return found.map((f) => toItem(course, rec, f))
  })
}

/**
 * 作业库上老师写的评语文件（文件名是评语的，见 NAME_RE；老师只是批注了你的文件、在说明里提到评语的不算）：刷新时合并到了本地，
 * 但不是你写的，AI 检查不当成你的文件发出去。不能检查时为空
 */
export async function teacherFeedbackFiles(ctx: AppContext, course: Course): Promise<Set<string>> {
  const found = isRepo(course.localPath) ? await scan(ctx, course).catch(() => null) : null
  return new Set((found ?? []).filter((f) => NAME_RE.test(stemOf(f.path))).map((f) => f.path))
}

/** 获取更新之后（同步、添加课程）检查这门课的评语：有变化发 feedback-changed。只读 git，出错只记日志，不影响同步 */
export async function checkFeedback(ctx: AppContext, courseId: string): Promise<void> {
  try {
    await checkCourse(ctx, courseId, false)
  } catch (err) {
    console.error(`[feedback] 检查 ${courseId} 的老师评语失败:`, err)
  }
}

const time = (iso: string): number => Date.parse(iso) || 0

/** 所有课程的评语，新的在前（不访问网络：用上次获取到的作业库分支） */
export async function listFeedback(ctx: AppContext): Promise<TeacherFeedback[]> {
  const lists = await Promise.all(
    ctx.config.get().courses.map((c) =>
      checkCourse(ctx, c.id, true).catch((err: unknown) => {
        console.error(`[feedback] 读 ${c.id} 的老师评语失败:`, err)
        return []
      })
    )
  )
  return lists.flat().sort((a, b) => time(b.date) - time(a.date) || a.path.localeCompare(b.path))
}

/** 读一份评语：作业库（origin/<分支>）上现在的版本，不读本地的文件 */
export async function readFeedback(ctx: AppContext, courseId: string, path: string): Promise<TeacherFeedbackContent> {
  const rel = normalizeRepoPath(path)
  const course = requireCourse(ctx, courseId)
  const cwd = course.localPath
  // 只看作业库上有哪些评语（和列表用的同一次检查结果），不记看过、提示过
  const item = isRepo(cwd) && getBusy(ctx, courseId)?.phase !== 'clone' ? (await scan(ctx, course))?.find((f) => f.path === rel) : undefined
  if (!item) throw new UserError('找不到这份评语，可能已经被删掉了，请刷新后再看')
  // 返回的 blob 是评语的版本（记看过用），内容是作业库上现在的文件
  const { blob, current } = item
  const size = Number((await ctx.git.runOk(['cat-file', '-s', current], { cwd })).trim()) || 0
  if (size > TEXT_MAX) return { kind: 'large', size, blob }
  const r = await ctx.git.runBuffer(['cat-file', 'blob', current], { cwd })
  if (r.exitCode !== 0) throw new GitError(['cat-file', 'blob', current], r.exitCode, r.stderr)
  return isBinary(r.stdout) ? { kind: 'binary', size, blob } : { kind: 'text', content: r.stdout.toString('utf8'), size, blob }
}

function validKey(courseId: unknown, path: unknown, blob: unknown): { courseId: string; path: string; blob: string } {
  if (typeof courseId !== 'string' || typeof blob !== 'string' || !SHA_RE.test(blob) || typeof path !== 'string') throw new UserError('评语的格式不对')
  return { courseId, path: normalizeRepoPath(path), blob }
}

/** 看过了这份评语的这个版本（已经记过、这门课没检查过时什么都不做） */
export function markFeedbackSeen(ctx: AppContext, courseId: string, path: string, blob: string): void {
  const k = validKey(courseId, path, blob)
  const data = load(ctx)
  const rec = data.courses.get(k.courseId)
  if (!rec || rec.seen.get(k.path) === k.blob) return
  save(ctx, { ...data, courses: new Map(data.courses).set(k.courseId, { ...rec, seen: new Map(rec.seen).set(k.path, k.blob) }) })
  ctx.emit({ type: 'feedback-changed' })
}

/** 这些评语的这些版本提示过了（弹窗里列出来了）：之后不再弹。格式不对的跳过（不连累同一批里别的） */
export function markFeedbackNotified(ctx: AppContext, items: { courseId: string; path: string; blob: string }[]): void {
  if (!Array.isArray(items)) throw new UserError('评语的格式不对')
  const keys = items.flatMap((i) => {
    try {
      return [validKey(i?.courseId, i?.path, i?.blob)]
    } catch {
      return []
    }
  })
  const data = load(ctx)
  const courses = new Map(data.courses)
  let changed = false
  for (const k of keys) {
    const rec = courses.get(k.courseId)
    if (!rec || rec.seen.get(k.path) === k.blob || rec.notified.get(k.path) === k.blob) continue
    courses.set(k.courseId, { ...rec, notified: new Map(rec.notified).set(k.path, k.blob) })
    changed = true
  }
  if (!changed) return
  save(ctx, { ...data, courses })
  ctx.emit({ type: 'feedback-changed' })
}
