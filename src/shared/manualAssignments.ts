// 手动添加的作业（不来自课程仓库）：主进程和界面共用的类型、每一期的截止时间、看板上的卡片。
// 一次性的只有一期；每周的按星期几和时间（本机时间；作业广场上的按北京时间，见 tz）一期一期往后排：这一期的截止时间一过就出现下一期。
// 看板上：这一期（还没截止、没完成）在「进行中」；上一期过了截止时间还没完成的也留在「进行中」（标已截止，点完成才收起），
// 和这一期两张卡片并存；更早没完成的和完成了的在「历史作业」。卡片由界面按当前时间算，到点自己换，不用等刷新。

/**
 * 一次性：一个截止时间（带时区的 ISO）；每周：星期几（0 = 周日 … 6 = 周六，可以几天）和时间 HH:MM。
 * 每周的 tz：星期几和时间是哪个时区的（IANA 名字，如 Asia/Shanghai：从作业广场拉取的、发布到作业广场的按北京时间，换了时区、夏令时也在同一个时刻截止）；
 * 没有 = 本机时间（自己添加的）。可选字段：热更新退回的旧版本原样留着它，但当本机时间算
 */
export type ManualSchedule = { kind: 'once'; deadline: string } | { kind: 'weekly'; weekdays: number[]; time: string; tz?: string }
export type WeeklySchedule = Extract<ManualSchedule, { kind: 'weekly' }>

/** 学校的时间（北京时间，UTC+8，没有夏令时）：作业广场上每周的作业按它算 */
export const BEIJING_TZ = 'Asia/Shanghai'

export interface ManualAssignment {
  id: string
  title: string
  /** 说明（可以空） */
  note: string
  /** 属于哪门课；null = 不属于任何课 */
  courseId: string | null
  schedule: ManualSchedule
  /** 这个时刻以后的截止时间才算一期（新建、改了循环规则时更新，之前的不补） */
  since: string
  /** 改每周的循环规则时，上一期过了截止时间还没完成（已截止）：照样留在看板上，直到点完成（或更新的一期也过了截止时间，进历史）。那一期的标识（cycleKey） */
  carried?: string
  /** 完成了的期：这一期的标识（cycleKey）→ 完成的时间 */
  done: Record<string, string>
  /** 在这门课的作业库里的文件夹（只在属于某门课时有；见 ManualFolder） */
  folder?: ManualFolder
  /** 从作业广场拉取的、或者自己发布到作业广场的：是那里的哪一条（见 PlazaLink）。旧版本不认识，读写时原样留着 */
  plaza?: PlazaLink
  createdAt: string
  updatedAt: string
}

/**
 * 手动作业和作业广场上的一条（shared/plaza.ts）连着：作业广场上的那条改了（异议通过了、发布的人修改了），下次读作业广场时这里跟着改，
 * 完成记录照旧。updatedAt：跟到了那条的哪一版（它隐藏块里的 updatedAt，不一样就再跟一次）；changedAt：上次跟着改的时间（卡片上提示「已按作业广场更新」）
 */
export interface PlazaLink {
  /** 作业广场的仓库（owner/name） */
  repo: string
  /** issue 编号 */
  number: number
  updatedAt: string
  changedAt?: string
}

/**
 * 手动作业在课程作业库里的文件夹（一个作业一个，每周的也是：每一期的文件在里面自己整理）。第一次「打开」时建好（created），
 * 之后在作业工作区里写、和老师的作业一样提交并推送。记下是哪门课的：改了课（包括热更新退回的旧版本里改的）就不算了，建好的文件夹留在原来的作业库里
 */
export interface ManualFolder {
  courseId: string
  /** 顶层文件夹名；还没建好时是填的名字（建的时候和已有的重名会加 -2、-3） */
  dir: string
  created: boolean
}

export interface ManualAssignmentInput {
  title: string
  note: string
  courseId: string | null
  schedule: ManualSchedule
  /** 作业库里的文件夹名（属于某门课时）：还没建好时可以改，不填 = 用作业名称；建好了的不改名 */
  folder?: string
}

/** 看板上的一张卡片：某一期 */
export interface ManualCard {
  /** `manual/<id>/<cycle>`：每一期不一样 */
  key: string
  item: ManualAssignment
  /** 这一期的标识（完成 / 撤销时传给主进程，见 cycleKey） */
  cycle: string
  /** 这一期的截止时间（toISOString） */
  deadline: string
  /** current = 这一期（还没到截止时间）；overdue = 上一期过了截止时间还没完成；done = 完成了；missed = 更早的、没完成 */
  state: 'current' | 'overdue' | 'done' | 'missed'
  category: 'ongoing' | 'history'
  /** 完成的时间（state 为 done 时） */
  doneAt: string | null
  /** 改循环规则之前完成的期（不在现在的规则里了）：只在历史里看，不能撤销（撤销了就再也找不回来） */
  legacy: boolean
}

export const MANUAL_TITLE_MAX = 200
export const MANUAL_NOTE_MAX = 2000
/** 每个作业在「历史作业」里最多显示最近这么多期 */
export const MANUAL_HISTORY_MAX = 10
/** 作业库里的文件夹名最多这么多个字 */
export const MANUAL_FOLDER_MAX = 80
/** 文件夹名里不能用的字符 */
export const MANUAL_FOLDER_BAD_CHARS = /[/\\:*?"<>|\x00-\x1f\x7f]/g
/** 手动作业的文件夹不能 AI 检查（工作区里和主进程拒绝时都这么说） */
export const MANUAL_NO_AI_CHECK = '这是你自己添加的作业，没有老师写的作业要求，AI 没法对照着检查'

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
/** 每周的期的标识：本机的日期和时间（不带时区） */
const LOCAL_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/
const DAY_MS = 86_400_000
/** 星期几的名字，下标同 Date.getDay()（0 = 周日） */
export const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
/** 界面上的顺序：周一在前 */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0]

export function validTime(time: string): boolean {
  return TIME_RE.test(time)
}

const pad = (n: number): string => String(n).padStart(2, '0')

// ---------------- 时区（Intl，不用别的库） ----------------

const zoneFormats = new Map<string, Intl.DateTimeFormat>()

/** 时区的墙上时间怎么读（每个时区一个，重复用） */
function zoneFormat(tz: string): Intl.DateTimeFormat {
  let f = zoneFormats.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    zoneFormats.set(tz, f)
  }
  return f
}

/** 认得的时区（这台电脑的 Intl 认得的 IANA 名字，如 Asia/Shanghai） */
export function validTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false
  try {
    zoneFormat(tz)
    return true
  } catch {
    return false
  }
}

/** 每周的按哪个时区算：null = 本机时间（没写、写的不认得都是） */
export function scheduleZone(s: ManualSchedule): string | null {
  return s.kind === 'weekly' && validTimeZone(s.tz) ? s.tz : null
}

/** 时刻 t 在时区 tz（null = 本机）的墙上时间，当作 UTC 的毫秒数（到秒） */
function wallMs(t: number, tz: string | null): number {
  const d = new Date(t)
  if (!tz) return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds())
  const p: Record<string, number> = {}
  for (const x of zoneFormat(tz).formatToParts(d)) if (x.type !== 'literal') p[x.type] = Number(x.value)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second)
}

/** 时刻 t 时，时区 tz（null = 本机）比 UTC 早几分钟（北京时间是 480） */
export function zoneOffset(t: Date | number, tz: string | null): number {
  const ms = Math.floor(Number(t) / 1000) * 1000
  return Math.round((wallMs(ms, tz) - ms) / 60_000)
}

/**
 * 时区 tz（null = 本机）的墙上时间 → 时刻（月份从 0 开始，日期、时间超出的自动进位）。
 * 夏令时跳过的那段按跳之前的时差算（落在跳过之后），重复的那段取前一个：和 new Date(y, m, d, h, mi) 在本机时区里一样
 */
export function zonedTime(y: number, mo: number, d: number, h: number, mi: number, tz: string | null): Date {
  if (!tz) return new Date(y, mo, d, h, mi)
  const wall = Date.UTC(y, mo, d, h, mi)
  // 前后一天的时差（中间最多换一次）：两个都对得上取早的；都对不上（跳过的那段）按之前的
  const before = zoneOffset(wall - DAY_MS, tz)
  const after = zoneOffset(wall + DAY_MS, tz)
  const fits = [...new Set([before, after])].map((o) => wall - o * 60_000).filter((t) => zoneOffset(t, tz) * 60_000 === wall - t)
  return new Date(fits.length ? Math.min(...fits) : wall - before * 60_000)
}

/** 时刻 d 在时区 tz（null = 本机）是哪年哪月哪日（月份从 0 开始）、星期几、几点几分 */
function wallParts(d: Date, tz: string | null): { y: number; mo: number; d: number; day: number; h: number; mi: number } {
  const w = new Date(wallMs(d.getTime(), tz))
  return { y: w.getUTCFullYear(), mo: w.getUTCMonth(), d: w.getUTCDate(), day: w.getUTCDay(), h: w.getUTCHours(), mi: w.getUTCMinutes() }
}

/**
 * 一期的标识（完成记录按它记）：每周的用那个时区（本机时间的用本机）的日期和时间（如 2026-10-29T21:00）——本机时间的作业电脑换了时区，
 * 「周四 21:00 那期」还是同一期，完成过的不会又变成没完成；一次性的用截止的时刻（toISOString）
 */
export function cycleKey(s: ManualSchedule, d: Date): string {
  if (s.kind === 'once') return d.toISOString()
  const p = wallParts(d, scheduleZone(s))
  return `${p.y}-${pad(p.mo + 1)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`
}

/** 标识对应的时刻：日期时间按 tz（每周的作业的时区，见 scheduleZone；null = 本机）算；不合法返回 null */
export function keyTime(key: string, tz: string | null = null): Date | null {
  const m = LOCAL_KEY_RE.exec(key)
  const zone = tz && validTimeZone(tz) ? tz : null
  const d = m ? zonedTime(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), zone) : new Date(key)
  return Number.isFinite(d.getTime()) ? d : null
}

/** 合法的标识：本机的日期时间，或带时区的 ISO */
export function validCycleKey(key: string): boolean {
  return LOCAL_KEY_RE.test(key) ? !!keyTime(key) : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(key) && !!keyTime(key)
}

/** 每周的截止时间：after 之后（不含）、until 之前（含）的每一期，从早到晚。星期几和时间按 tz（没有 = 本机时间） */
export function weeklyDeadlines(s: { weekdays: number[]; time: string; tz?: string }, after: Date, until: Date): Date[] {
  const m = TIME_RE.exec(s.time)
  if (!m || !s.weekdays.length || until < after) return []
  const days = new Set(s.weekdays)
  const out: Date[] = []
  const tz = validTimeZone(s.tz) ? s.tz : null
  if (!tz) {
    // 按本机的日期一天一天往后（夏令时那天也按墙上的时间算）
    for (let i = 0; ; i++) {
      const d = new Date(after.getFullYear(), after.getMonth(), after.getDate() + i, Number(m[1]), Number(m[2]))
      if (d > until) break
      if (d > after && days.has(d.getDay())) out.push(d)
    }
    return out
  }
  // 按那个时区的日期一天一天往后：星期几是那里的星期几（Intl 慢一些：只算是那几天的、到 until 那天为止）
  const start = wallParts(after, tz)
  const end = wallParts(until, tz)
  const last = Date.UTC(end.y, end.mo, end.d)
  for (let i = 0; ; i++) {
    const day = new Date(Date.UTC(start.y, start.mo, start.d + i))
    if (day.getTime() > last) break
    if (!days.has(day.getUTCDay())) continue
    const d = zonedTime(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), Number(m[1]), Number(m[2]), tz)
    if (d > until) break
    if (d > after) out.push(d)
  }
  return out
}

/** 截止时间在 now 之后（不含）的最近一期；没有了（一次性的已经过了）返回 null */
export function nextDeadline(s: ManualSchedule, now: Date, since: Date = now): Date | null {
  if (s.kind === 'once') {
    const d = new Date(s.deadline)
    return d > now ? d : null
  }
  const from = since > now ? since : now
  return weeklyDeadlines(s, from, new Date(from.getTime() + 8 * DAY_MS))[0] ?? null
}

/** 所有已经开始的期（截止时间在 since 之后、now 之后的第一期为止；加上改规则时留下的那一期），从早到晚 */
export function cycles(m: Pick<ManualAssignment, 'schedule' | 'since' | 'carried'>, now: Date): Date[] {
  let list: Date[]
  if (m.schedule.kind === 'once') list = [new Date(m.schedule.deadline)]
  else {
    const since = new Date(m.since)
    const next = nextDeadline(m.schedule, now, since)
    list = weeklyDeadlines(m.schedule, since, next ?? now)
  }
  const carried = m.carried ? keyTime(m.carried, scheduleZone(m.schedule)) : null
  if (carried && !list.some((d) => d.getTime() === carried.getTime())) list = [carried, ...list].sort((a, b) => a.getTime() - b.getTime())
  return list
}

/** 一个手动作业在看板上的卡片：进行中的（这一期、上一期没完成的）和历史里最近的几期（包括改循环规则之前完成的） */
export function manualCards(m: ManualAssignment, now: Date): ManualCard[] {
  const all = cycles(m, now)
  const t = now.getTime()
  const card = (d: Date, cycle: string, state: ManualCard['state'], legacy = false): ManualCard => ({
    key: `manual/${m.id}/${cycle}`,
    item: m,
    cycle,
    deadline: d.toISOString(),
    state,
    category: state === 'current' || state === 'overdue' ? 'ongoing' : 'history',
    doneAt: m.done[cycle] ?? null,
    legacy
  })
  const ongoing: ManualCard[] = []
  const history: ManualCard[] = []
  const seen = new Set<string>()
  // 从晚到早：最晚的一期如果还没截止就是「这一期」，过了截止时间的第一期是「上一期」
  let pastSeen = false
  for (let i = all.length - 1; i >= 0; i--) {
    const d = all[i]
    const cycle = cycleKey(m.schedule, d)
    seen.add(cycle)
    const done = !!m.done[cycle]
    const past = d.getTime() <= t
    let state: ManualCard['state']
    if (!past) state = done ? 'done' : 'current'
    else if (!pastSeen) state = done ? 'done' : 'overdue'
    else state = done ? 'done' : 'missed'
    if (past) pastSeen = true
    ;(state === 'current' || state === 'overdue' ? ongoing : history).push(card(d, cycle, state))
  }
  // 不在现在这些期里的完成记录（改循环规则之前完成的）：照样在历史里
  for (const cycle of Object.keys(m.done)) {
    if (seen.has(cycle)) continue
    const d = keyTime(cycle, scheduleZone(m.schedule))
    if (d) history.push(card(d, cycle, 'done', true))
  }
  history.sort((a, b) => Date.parse(b.deadline) - Date.parse(a.deadline))
  return [...ongoing, ...history.slice(0, MANUAL_HISTORY_MAX)]
}

/**
 * 「一次性」/「每周四 21:00」/「每周二、周四 21:00」/「每天 21:00」。
 * 按别的时区算的每周作业（作业广场上的是北京时间）：传了 now、本机这时和它有时差时后面加「（北京）」（写的是北京时间）
 */
export function scheduleLabel(s: ManualSchedule, now?: Date): string {
  if (s.kind === 'once') return '一次性'
  const days = WEEKDAY_ORDER.filter((d) => s.weekdays.includes(d))
  const label = days.length === 7 ? `每天 ${s.time}` : `每${days.map((d) => WEEKDAY_NAMES[d]).join('、')} ${s.time}`
  const tz = scheduleZone(s)
  return now && tz && zoneShift(s, now) ? `${label}（${zoneName(tz)}）` : label
}

/** 时区在界面上的短名字：北京；别的写 IANA 名字 */
export function zoneName(tz: string): string {
  return tz === BEIJING_TZ ? '北京' : tz
}

/** 按别的时区算的每周作业：下一期那时本机比它早几分钟（本机时间的、时差一样的是 0；北京时间的在洛杉矶冬天是 -960） */
export function zoneShift(s: ManualSchedule, now: Date): number {
  const tz = scheduleZone(s)
  if (!tz) return 0
  const at = nextDeadline(s, now) ?? now
  return zoneOffset(at, null) - zoneOffset(at, tz)
}

const WEEK_MIN = 7 * 1440

/**
 * 每周的换成另一个时区（toTz；null = 本机时间）的星期几和时间：按 now 之后最近一期那时两地的时差换，星期几可能跟着变
 * （北京时间周五 13:00 = 洛杉矶冬天的周四 21:00）。有夏令时的地方时差会变：换出来的从那一期起、到时差变之前和原来在同一个时刻截止
 */
export function convertWeekly(s: WeeklySchedule, toTz: string | null, now: Date): WeeklySchedule {
  const to = toTz && validTimeZone(toTz) ? toTz : null
  const shift = weeklyShift(s, to, now)
  const [h, mi] = s.time.split(':').map(Number)
  const mins = s.weekdays.map((d) => (((d * 1440 + h * 60 + mi + shift) % WEEK_MIN) + WEEK_MIN) % WEEK_MIN)
  const day = (mins[0] ?? 0) % 1440
  const out: WeeklySchedule = { ...s, weekdays: [...new Set(mins.map((m) => Math.floor(m / 1440)))].sort((a, b) => a - b), time: `${pad(Math.floor(day / 60))}:${pad(day % 60)}` }
  if (to) out.tz = to
  else delete out.tz
  return out
}

/** convertWeekly 换的时候星期几和时间往后挪几分钟：now 之后最近一期那时两地的时差 */
function weeklyShift(s: WeeklySchedule, to: string | null, now: Date): number {
  const at = nextDeadline(s, now) ?? now
  return zoneOffset(at, to) - zoneOffset(at, scheduleZone(s))
}

/**
 * convertWeekly（同一个 now）换了之后，原来规则里的时刻 t（某一期的截止时间、since）在新规则里对应的时刻：墙上的时间按换的时候的时差挪，
 * 和换星期几、时间一样。t 那时两地的时差和换的时候一样（一般都是）就是 t；有夏令时的地方、时差变之前的那几期差一小时，
 * 还是同一期（洛杉矶夏天周四 21:00 那一期 = 冬天换出来的北京周五 13:00 那一期，按时刻找就对不上）
 */
export function convertedTime(t: Date, s: WeeklySchedule, toTz: string | null, now: Date): Date {
  const to = toTz && validTimeZone(toTz) ? toTz : null
  const then = zoneOffset(t, to) - zoneOffset(t, scheduleZone(s))
  return new Date(t.getTime() + (weeklyShift(s, to, now) - then) * 60_000)
}

/** 按别的时区算的每周作业在这台电脑上是「每周三 06:00」（本机时间）；本机这时和它没有时差（或者本来就是本机时间的）返回 null */
export function localScheduleLabel(s: ManualSchedule, now: Date): string | null {
  return s.kind === 'weekly' && zoneShift(s, now) ? scheduleLabel(convertWeekly(s, null, now)) : null
}

/** Windows 的设备名（后面跟空格、扩展名的也是）：Windows 上建不了这样的文件夹，Git for Windows 也不让提交 */
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?= *(\.|$))/i

/**
 * 作业名称（或填的名字）→ 作业库里的文件夹名：去掉不能用的字符（/ \ : * ? " < > | 和控制字符）、开头的点和空白、结尾的点和空白（Windows 上不能用），
 * 最多 80 个字；Windows 的设备名（CON、aux.txt 等）后面加 -作业；什么都不剩返回 ''。处理过的再处理一遍不变（存着的文件夹名按这个校验）
 */
export function manualFolderName(s: string): string {
  const cut = (t: string): string => Array.from(t).slice(0, MANUAL_FOLDER_MAX).join('').replace(/[\s.]+$/, '')
  return cut(cut(s.replace(MANUAL_FOLDER_BAD_CHARS, '').replace(/^[\s.]+/, '')).replace(WIN_RESERVED, '$1-作业'))
}

/** 两个循环规则是不是一样（改了才重新从现在开始算期）：每周的还要是同一个时区的（本机时间的周四 21:00 和北京时间的不一样） */
export function sameSchedule(a: ManualSchedule, b: ManualSchedule): boolean {
  if (a.kind === 'once' && b.kind === 'once') return Date.parse(a.deadline) === Date.parse(b.deadline)
  if (a.kind === 'weekly' && b.kind === 'weekly')
    return a.time === b.time && [...a.weekdays].sort().join() === [...b.weekdays].sort().join() && scheduleZone(a) === scheduleZone(b)
  return false
}
