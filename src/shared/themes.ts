// 主题工坊（#46）：同学把自己的自定义 CSS 发布到一个公开的 GitHub 仓库，大家浏览、一键套用、点 👍。
// 一个主题 = 仓库里的一个 issue：标题是主题名；正文是给在 GitHub 网页上看的介绍 + CSS（各放在一个代码块里）+ 一段隐藏的机器块（<!-- springsense-theme v1 {...} -->）；
// 👍 = 这个 issue 的 reaction（+1）。内容都是别人写的：隐藏块严格校验（类型、长度），CSS 的字节数要和隐藏块里记的一样，不对的整条不要；
// CSS 发布时、套用时都按自定义 CSS 的规则再查一遍（大小、不能引用网上的地址，见 shared/customCss.ts）；名称、介绍界面上只当纯文本显示。
// 这里是主进程和界面共用的类型和纯函数（不碰网络）；读写 GitHub 在 main/core/themes.ts。做法和作业广场（shared/plaza.ts）一样，几个小函数抄了一份（两边各改各的）
import { customCssBytes, customCssRemoteUrl, customCssUrlError, formatKb } from './customCss'

/** 主题工坊的仓库（公开）：管理员发布前建好；还没建时界面显示「主题工坊还没开放」。测试用 SPRINGSENSE_THEMES_REPO 换掉 */
export const THEMES_REPO = 'Kevinnb66699/SpringSense-Homework-Themes'
/** 一个主题的 CSS 最多 60 KB（按 UTF-8 算；GitHub 的 issue 正文最多 65536 个字，留出介绍和隐藏块的地方） */
export const THEME_CSS_MAX_BYTES = 60 * 1024
export const THEME_NAME_MAX = 40
export const THEME_DESC_MAX = 200
/** GitHub 的 issue 正文最多这么多个字 */
export const GITHUB_BODY_MAX = 65536

/** 发布、更新时填的 */
export interface ThemeFields {
  name: string
  /** 介绍（可以空） */
  description: string
}

/** 正文里的隐藏块：名称、介绍 + 这一版的时间（每次更新都换）+ CSS 的字节数（核对代码块里的 CSS 是不是完整的） */
export interface ThemeBlock extends ThemeFields {
  updatedAt: string
  bytes: number
}

/** 卡片上的小预览：从主题的 CSS 变量里读出来的颜色（没写的是 null，界面上用现在的颜色） */
export interface ThemeSwatches {
  /** 页面底色 --ss-paper */
  paper: string | null
  /** 卡片 --ss-surface */
  surface: string | null
  /** 强调色 --ss-primary */
  primary: string | null
  /** 文字 --ss-text */
  text: string | null
  /** 导航栏 */
  rail: string | null
}

/** 浅色、深色各一套（按应用现在的深浅显示） */
export interface ThemePreview {
  light: ThemeSwatches
  dark: ThemeSwatches
}

/** 界面上的一个主题 */
export interface ThemeItem extends ThemeBlock {
  number: number
  /** GitHub 上的这条（在浏览器里打开） */
  url: string
  /** 发布的人（GitHub 用户名） */
  author: string
  createdAt: string
  /** 👍 的个数 */
  likes: number
  /** 现在的账号点过 👍（没有 Token 时是 false） */
  liked: boolean
  preview: ThemePreview
  /** CSS 不能套用的原因（引用了网上的地址：应用里发布时挡住了，只有在 GitHub 网页上改过的才会有；说给看的人听，见 themeRemoteError）；能用时是 null */
  cssError: string | null
}

/** 现在用的 GitHub 账号在主题工坊能做什么 */
export interface ThemeViewer {
  /** 连着的 Token 的用户名；没有 Token 为 null（只能看、套用） */
  login: string | null
  /** 能发布、点 👍 */
  canWrite: boolean
  /** 不能的原因（没有 Token、Token 读不出来、没有 public_repo 权限、Token 失效了） */
  writeHint: string | null
  /** 管理员：对主题工坊的仓库有 push 权限（能更新、删除所有人的主题） */
  admin: boolean
}

export interface ThemeList {
  /** ok = 读到了；closed = 主题工坊还没开放（仓库不存在） */
  state: 'ok' | 'closed'
  /** owner/name */
  repo: string
  repoUrl: string
  /** 👍 多的在前，一样多的新发布的在前（只有还在的） */
  items: ThemeItem[]
  /** 这次没读到（连不上、次数用完了）：显示的是之前读到的，这里是原因 */
  stale: string | null
  fetchedAt: string | null
  viewer: ThemeViewer
}

const BLOCK_TAG = 'springsense-theme'
/** 隐藏块里的 JSON 最多这么长（名称、介绍全是要转义的字也够）；更长的不读 */
const BLOCK_MAX = 4000
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/
/** 名称里不能有换行和别的控制字符；介绍里只能有换行 */
const NAME_BAD = /[\u0000-\u001f\u007f]/
const DESC_BAD = /[\u0000-\u0009\u000b-\u001f\u007f]/

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** 带时区的 ISO 时间，统一写成 UTC；不合法返回 null */
export function themeIso(v: unknown): string | null {
  if (typeof v !== 'string' || !ISO_RE.test(v)) return null
  const ms = Date.parse(v)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

/** owner/name（拼进接口的路径里：只能是 GitHub 仓库名用得到的字符，不能是 . 或 ..） */
export function validThemesRepo(v: unknown): v is string {
  return typeof v === 'string' && REPO_RE.test(v) && v.split('/').every((s) => s !== '.' && s !== '..')
}

export function validThemeLogin(v: unknown): v is string {
  return typeof v === 'string' && LOGIN_RE.test(v)
}

/** 名称、介绍：名称去掉两头空白后 1–40 个字、不能换行；介绍的换行统一成 \n、最多 200 个字。不对返回 null */
export function readThemeFields(v: unknown): ThemeFields | null {
  if (!isObj(v) || typeof v.name !== 'string' || typeof v.description !== 'string') return null
  const name = v.name.trim()
  const n = Array.from(name).length
  if (!n || n > THEME_NAME_MAX || NAME_BAD.test(name)) return null
  const description = v.description.replace(/\r\n?/g, '\n').trim()
  if (Array.from(description).length > THEME_DESC_MAX || DESC_BAD.test(description)) return null
  return { name, description }
}

/** 名称、介绍不对时的说明（表单里显示）；对的时候是 null */
export function themeFieldsError(v: { name: string; description: string }): string | null {
  const name = v.name.trim()
  if (!name) return '主题名称不能空'
  if (Array.from(name).length > THEME_NAME_MAX) return `主题名称最多 ${THEME_NAME_MAX} 个字`
  if (NAME_BAD.test(name)) return '主题名称不能换行'
  if (Array.from(v.description.trim()).length > THEME_DESC_MAX) return `介绍最多 ${THEME_DESC_MAX} 个字`
  return readThemeFields(v) ? null : '名称或介绍里有不能用的字符'
}

/** 发布的 CSS：换行统一成 \n（GitHub 网页上看、字节数都按这个算） */
export function normalizeThemeCss(css: string): string {
  return css.replace(/\r\n?/g, '\n')
}

/**
 * 不能发布、不能套用的 CSS 的说明；能用时是 null：不是文字、空的、超过 60 KB、不是文本（有 \0）、引用了网上的地址（和自定义 CSS 同一套检查）
 */
export function themeCssError(css: unknown): string | null {
  if (typeof css !== 'string') return '主题的 CSS 只能是文字'
  if (!css.trim()) return '还没有 CSS：先在「自定义 CSS」里写好或套用一个主题'
  const bytes = customCssBytes(css)
  if (bytes > THEME_CSS_MAX_BYTES) return `主题的 CSS 最多 ${THEME_CSS_MAX_BYTES / 1024} KB，现在 ${formatKb(bytes)}。删掉一些再发布。`
  if (css.includes('\0')) return '主题的 CSS 不是文本'
  return customCssUrlError(css)
}

/**
 * 主题工坊里的一个主题为什么不能套用（说给看的人听：他不是作者，改不了它，所以不像 customCssUrlError 那样教他换成 data: 地址）：
 * 引用了网上的地址；能用时是 null
 */
export function themeRemoteError(css: string): string | null {
  const url = customCssRemoteUrl(css)
  if (url === null) return null
  return `这个主题引用了网上的地址（${url.length > 60 ? `${url.slice(0, 60)}…` : url}），可能是在 GitHub 网页上改过`
}

/** 能更新、删除这个主题：发布的人或管理员 */
export function canEditTheme(viewer: Pick<ThemeViewer, 'login' | 'admin'>, author: string): boolean {
  return !!viewer.login && (viewer.admin || viewer.login.toLowerCase() === author.toLowerCase())
}

/**
 * 发布、点 👍 要 Token（只看、套用不用）：不能时说原因，能（或看不出来，fine-grained Token 没有 scopes）返回 null。
 * classic Token 要有 public_repo 或 repo 权限
 */
export function themeWriteHint(g: { hasToken: boolean; tokenUnreadable: boolean; scopes: string[] }): string | null {
  if (g.tokenUnreadable) return '之前保存的 GitHub Token 读不出来了，在设置里重新导入 Token 后才能发布主题、点 👍'
  if (!g.hasToken) return '在设置里连接 GitHub Token 后才能发布主题、点 👍（浏览和套用不需要）'
  if (g.scopes.length && !g.scopes.some((s) => s === 'repo' || s === 'public_repo'))
    return '你的 GitHub Token 没有 public_repo 权限，不能在主题工坊发布和点 👍；在设置里换一个勾选了 public_repo（或 repo）的 Token'
  return null
}

// ---------------- 隐藏块和正文 ----------------

/** JSON 里的 < > & 写成 < 这样：内容里有「-->」也不会提前结束注释（JSON.parse 照样读回来） */
function safeJson(v: unknown): string {
  return JSON.stringify(v).replace(/[<>&]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/** 放进代码块：里面的字不会被当成 Markdown、HTML，@ 也不会去提醒别人；围栏比里面最长的一串 ` 还长 */
function codeBlock(text: string, info: string): string {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}${info}\n${text}\n${fence}`
}

/** 正文里顶层的代码块（别的代码块里面的不算），按出现的顺序：信息字符串（如 css）和里面的字 */
function fencedBlocks(body: string): { info: string; text: string }[] {
  const lines = body.split('\n')
  const out: { info: string; text: string }[] = []
  let open: { fence: number; info: string; start: number } | null = null
  lines.forEach((line, i) => {
    if (!open) {
      const m = /^(`{3,})([^`]*)$/.exec(line)
      if (m) open = { fence: m[1].length, info: m[2].trim(), start: i + 1 }
    } else if (/^`+[ \t]*$/.test(line) && line.trim().length >= open.fence) {
      out.push({ info: open.info, text: lines.slice(open.start, i).join('\n') })
      open = null
    }
  })
  return out
}

/** issue 的正文：给在 GitHub 网页上看的介绍、CSS + 隐藏块。css 要先 normalizeThemeCss（block.bytes 按它算） */
export function themeIssueBody(block: ThemeBlock, css: string): string {
  return [
    block.description ? codeBlock(block.description, 'text') : '（没有介绍）',
    '',
    `**CSS**（${formatKb(block.bytes)}）：`,
    '',
    codeBlock(css, 'css'),
    '',
    '---',
    '由 SpringSense Homework 发布到主题工坊。在应用的「外观壁纸 → 主题工坊」里可以一键套用、点 👍。请不要在网页上修改这条的正文：上面的 CSS 和下面这行隐藏的数据对不上时，应用里就不显示它了。',
    `<!-- ${BLOCK_TAG} v1 ${safeJson({ name: block.name, description: block.description, updatedAt: block.updatedAt, bytes: block.bytes })} -->`
  ].join('\n')
}

/** 正文太长（GitHub 不收）时的说明；不长时是 null */
export function themeBodyError(body: string): string | null {
  return body.length > GITHUB_BODY_MAX ? `主题太大了：GitHub 的一条最多 ${GITHUB_BODY_MAX} 个字，删掉一些 CSS 再发布` : null
}

/** 正文里的隐藏块（最后一个）；没有、不对返回 null */
export function parseThemeBlock(body: unknown): ThemeBlock | null {
  if (typeof body !== 'string') return null
  const re = new RegExp(`<!-- ${BLOCK_TAG} v1 ([^\\n]*?) -->`, 'g')
  let last: string | null = null
  for (const m of body.matchAll(re)) last = m[1]
  if (last === null || last.length > BLOCK_MAX) return null
  let raw: unknown
  try {
    raw = JSON.parse(last)
  } catch {
    return null
  }
  if (!isObj(raw)) return null
  const fields = readThemeFields(raw)
  const updatedAt = themeIso(raw.updatedAt)
  const bytes = raw.bytes
  if (!fields || !updatedAt || !Number.isSafeInteger(bytes) || (bytes as number) <= 0 || (bytes as number) > THEME_CSS_MAX_BYTES) return null
  return { ...fields, updatedAt, bytes: bytes as number }
}

/** 正文里的 CSS：最后一个顶层的 css 代码块；没有返回 null */
export function themeCssFromBody(body: unknown): string | null {
  if (typeof body !== 'string') return null
  const blocks = fencedBlocks(body.replace(/\r\n?/g, '\n')).filter((b) => b.info === 'css')
  return blocks.length ? blocks[blocks.length - 1].text : null
}

// ---------------- 读 GitHub 返回的 JSON ----------------

/** issue 上的 👍 个数（issue 的 reactions 汇总）；没有、不对时是 0 */
export function issueLikes(raw: unknown): number {
  const r = isObj(raw) ? raw.reactions : undefined
  const n = isObj(r) ? r['+1'] : undefined
  return Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : 0
}

/** 一页 reactions 里 login 点的 👍 的 id；没有返回 null */
export function myLikeId(raw: unknown, login: string): number | null {
  if (!Array.isArray(raw)) return null
  for (const r of raw) {
    const id = reactionId(r)
    if (id !== null && isObj(r) && isObj(r.user) && typeof r.user.login === 'string' && r.user.login.toLowerCase() === login.toLowerCase()) return id
  }
  return null
}

/**
 * GraphQL 一次问的一批主题（别名 t<编号>，见 main/core/themes.ts）里，现在的账号点没点过 👍：编号 → 点过没有。
 * 读不出来的（issue 不在了时是 null、格式不对）不在结果里（调用方按之前知道的）
 */
export function viewerLikes(raw: unknown, numbers: number[]): Map<number, boolean> {
  const out = new Map<number, boolean>()
  const data = isObj(raw) && isObj(raw.data) ? raw.data : null
  const repo = data && isObj(data.repository) ? data.repository : null
  if (!repo) return out
  for (const n of numbers) {
    const issue = repo[`t${n}`]
    if (!isObj(issue) || !Array.isArray(issue.reactionGroups)) continue
    out.set(n, issue.reactionGroups.some((g) => isObj(g) && g.content === 'THUMBS_UP' && g.viewerHasReacted === true))
  }
  return out
}

/** 一个 👍（reaction）的 id：格式不对、不是 +1 返回 null */
export function reactionId(raw: unknown): number | null {
  if (!isObj(raw) || raw.content !== '+1' || !Number.isSafeInteger(raw.id) || (raw.id as number) <= 0) return null
  return raw.id as number
}

/** GitHub 接口返回的一个 issue → 一个主题和它的 CSS；不是主题（PR、没有隐藏块、内容不对、CSS 对不上）返回 null。liked 由调用方填 */
export function themeFromIssue(raw: unknown, repo: string): { item: ThemeItem; css: string } | null {
  if (!isObj(raw) || raw.pull_request !== undefined) return null
  const number = raw.number
  const user = raw.user
  if (!Number.isSafeInteger(number) || (number as number) <= 0 || !isObj(user) || !validThemeLogin(user.login)) return null
  if (raw.state !== 'open') return null
  const block = parseThemeBlock(raw.body)
  const css = themeCssFromBody(raw.body)
  const createdAt = themeIso(raw.created_at)
  if (!block || css === null || !createdAt || customCssBytes(css) !== block.bytes || css.includes('\0')) return null
  const item: ThemeItem = {
    ...block,
    number: number as number,
    url: `https://github.com/${repo}/issues/${number}`,
    author: user.login,
    createdAt,
    likes: issueLikes(raw),
    liked: false,
    preview: themePreview(css),
    cssError: themeRemoteError(css)
  }
  return { item, css }
}

// ---------------- 预览的颜色 ----------------

/** 只认颜色的写法（#rgb、rgb()、hsl()、oklch() 这些、颜色名）：不会是 url()、var()，放进 style 里不会去加载东西 */
const COLOR_RE = /^(#[0-9a-f]{3,8}|(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([0-9a-z.,%\s/+-]{1,80}\)|[a-z]{3,30})$/i
const NOT_COLORS = new Set(['inherit', 'initial', 'unset', 'revert', 'none', 'currentcolor', 'transparent'])

/** 是不是能放进预览的颜色 */
export function safeColor(v: unknown): v is string {
  return typeof v === 'string' && COLOR_RE.test(v) && !NOT_COLORS.has(v.toLowerCase())
}

interface Decl {
  selector: string
  name: string
  value: string
}

/** CSS 里每一条声明和它在哪个选择器下（@media 里的照样算；注释、字符串里的括号不算） */
function declarations(css: string): Decl[] {
  const out: Decl[] = []
  const stack: string[] = []
  let buf = ''
  const flush = (): void => {
    const m = /^\s*(--[A-Za-z0-9_-]+|[a-z-]+)\s*:([\s\S]*)$/.exec(buf)
    if (m && stack.length) out.push({ selector: stack[stack.length - 1], name: m[1], value: m[2].replace(/!\s*important\s*$/i, '').trim() })
    buf = ''
  }
  for (let i = 0; i < css.length; i++) {
    const c = css[i]
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      i = end < 0 ? css.length : end + 1
    } else if (c === '"' || c === "'") {
      let j = i + 1
      while (j < css.length && css[j] !== c && css[j] !== '\n') j += css[j] === '\\' ? 2 : 1
      buf += css.slice(i, j + 1)
      i = j
    } else if (c === '{') {
      stack.push(buf.trim())
      buf = ''
    } else if (c === '}') {
      flush()
      stack.pop()
    } else if (c === ';') flush()
    else buf += c
  }
  return out
}

const THEME_ATTR = /\[data-theme\s*=\s*["']?(light|dark)["']?\s*\]/
/** 导航栏的底色从这几项里取 */
const RAIL_PROPS = ['--ss-rail', '--glass-rail-bg', 'background-color', 'background']

/** 整个页面的选择器（:root、html、[data-theme=…] 和它们的组合）：这一部分对 mode 有多「对」：2 = 写明了这个深浅，1 = 不分深浅，0 = 不是 / 另一种深浅 */
function rootScore(selector: string, mode: 'light' | 'dark'): number {
  let best = 0
  for (const part of selector.split(',')) {
    const p = part.trim()
    const theme = THEME_ATTR.exec(p)?.[1] ?? null
    if (!p || p.replace(THEME_ATTR, '').replace(/:root|html/g, '').trim()) continue
    best = Math.max(best, theme === mode ? 2 : theme ? 0 : 1)
  }
  return best
}

/** 主题的预览颜色（浅色、深色各一套）：页面上的变量从 :root / [data-theme] 里取，导航栏从写着 rail 的选择器里取；var() 按同一份 CSS 里的变量换掉 */
export function themePreview(css: string): ThemePreview {
  const decls = declarations(css)
  const pick = (mode: 'light' | 'dark'): ThemeSwatches => {
    /** 页面上这个变量的值：写明了这个深浅的优先，后写的为准 */
    const rootVar = (name: string): string | null => {
      let best: { score: number; value: string } | null = null
      for (const d of decls) {
        if (d.name !== name) continue
        const score = rootScore(d.selector, mode)
        if (score && (!best || score >= best.score)) best = { score, value: d.value }
      }
      return best?.value ?? null
    }
    const resolve = (value: string | null, depth = 0): string | null => {
      if (value === null || depth > 6) return null
      const m = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([\s\S]*))?\)$/.exec(value)
      if (!m) return safeColor(value) ? value : null
      return resolve(rootVar(m[1]), depth + 1) ?? (m[2] ? resolve(m[2].trim(), depth + 1) : null)
    }
    const rootColor = (name: string): string | null => resolve(rootVar(name))
    // 导航栏：写着 rail 的选择器里设的底色（另一种深浅的不算，后写的为准），没有就用页面上的 --ss-rail
    let rail: string | null = null
    for (const d of decls) {
      const theme = THEME_ATTR.exec(d.selector)?.[1]
      if (/rail/.test(d.selector) && (!theme || theme === mode) && RAIL_PROPS.includes(d.name)) rail = resolve(d.value) ?? rail
    }
    return {
      paper: rootColor('--ss-paper'),
      surface: rootColor('--ss-surface'),
      primary: rootColor('--ss-primary'),
      text: rootColor('--ss-text'),
      rail: rail ?? rootColor('--ss-rail')
    }
  }
  return { light: pick('light'), dark: pick('dark') }
}
