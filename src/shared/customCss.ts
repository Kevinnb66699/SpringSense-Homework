// 自定义 CSS（外观壁纸 → 自定义 CSS，issue #43）：主进程（存文件、导入）和渲染进程（编辑器、生效）共用的约定。
// 只是 CSS，不能运行脚本；渲染层的 CSP（src/renderer/index.html）照样挡住网上的样式表（@import）和字体。
// CSP 允许网上的图片（img-src https:），CSS 里的网上地址就由这里挡：属性选择器能按输入框里的字（如 Token）选中元素、再去加载一张网上的图片，字就被带出去了

/** 最多 200 KB（按 UTF-8 算的字节数，和存成文件的大小一样） */
export const CUSTOM_CSS_MAX_BYTES = 200 * 1024

/** 主进程给的自定义 CSS */
export interface CustomCssState {
  css: string
  /** 「启用自定义 CSS」开关（没设过时是开着的） */
  enabled: boolean
  /** 这次启动时按住了 ⌥：这一次不加载自定义 CSS（写坏了把界面弄得看不清时的退路） */
  skipped: boolean
  /** custom-theme.css 超过上限（在别的编辑器里改大了），没读进来：它的字节数 */
  tooLarge?: number
}

export function customCssBytes(css: string): number {
  return new TextEncoder().encode(css).length
}

/** 显示用的大小：1 位小数的 KB，往上取（不是空的就至少 0.1 KB，超了一点也看得出来） */
export function formatKb(bytes: number): string {
  return `${(Math.ceil((bytes * 10) / 1024) / 10).toFixed(1)} KB`
}

/** 太大时的说明；没超过时是 null */
export function customCssSizeError(css: string): string | null {
  const bytes = customCssBytes(css)
  return bytes > CUSTOM_CSS_MAX_BYTES ? `自定义 CSS 太大了：最多 ${CUSTOM_CSS_MAX_BYTES / 1024} KB，现在 ${formatKb(bytes)}。删掉一些再试。` : null
}

/** 存着的 custom-theme.css 太大、没加载时的说明 */
export function customCssFileTooLarge(bytes: number): string {
  return `custom-theme.css 有 ${formatKb(bytes)}，超过 ${CUSTOM_CSS_MAX_BYTES / 1024} KB，没有加载。在这里改了 CSS 后，原来的文件改名成 custom-theme.css.bak 留着。`
}

/** url(…)、src(…) 里能用的协议：data:、blob: 和应用自己的 hwfile:、sswallpaper:（没有协议的相对路径、#id 也行） */
const LOCAL_SCHEMES = new Set(['data', 'blob', 'hwfile', 'sswallpaper'])
/** 别的字符串里像网址的（image-set("…")、自定义变量里的 "…" 用到 image-set 里也会去加载） */
const REMOTE_SCHEMES = new Set(['http', 'https', 'ftp', 'file', 'ws', 'wss'])
const SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):/
const HEX = /^[0-9a-fA-F]$/

const isSpace = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n'
const nameStart = (c: string | undefined): boolean => !!c && (/[a-zA-Z_]/.test(c) || c.charCodeAt(0) >= 0x80)
const nameChar = (c: string | undefined): boolean => nameStart(c) || (!!c && /[0-9-]/.test(c))
/** s[i] 是一个转义的开头（\ 后面不是换行） */
const escapes = (s: string, i: number): boolean => s[i] === '\\' && s[i + 1] !== '\n'

/** 读一个转义（i 在 \ 后面）：最多 6 位十六进制（后面的一个空白算在里面），或者一个字符 */
function readEscape(s: string, i: number): [string, number] {
  let hex = ''
  while (hex.length < 6 && HEX.test(s[i] ?? '')) hex += s[i++]
  if (hex) {
    if (isSpace(s[i])) i++
    const cp = parseInt(hex, 16)
    return [cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '\uFFFD' : String.fromCodePoint(cp), i]
  }
  if (i >= s.length) return ['\uFFFD', i]
  const ch = String.fromCodePoint(s.codePointAt(i)!)
  return [ch, i + ch.length]
}

/** 读一个字符串（i 在开头的引号后面），转义还原；没关上的到换行为止 */
function readString(s: string, i: number, quote: string): [string, number] {
  let out = ''
  while (i < s.length) {
    const c = s[i]
    if (c === quote) return [out, i + 1]
    if (c === '\n') return [out, i]
    if (c === '\\' && s[i + 1] === '\n') {
      // 续行
      i += 2
    } else if (c === '\\') {
      const [ch, next] = readEscape(s, i + 1)
      out += ch
      i = next
    } else {
      out += c
      i++
    }
  }
  return [out, i]
}

/** 读一个名字（属性名、函数名等），转义还原 */
function readName(s: string, i: number): [string, number] {
  let out = ''
  while (nameChar(s[i]) || escapes(s, i)) {
    if (s[i] !== '\\') {
      out += s[i++]
      continue
    }
    const [ch, next] = readEscape(s, i + 1)
    out += ch
    i = next
  }
  return [out, i]
}

/** 读不带引号的 url(…) 里的地址（i 在前面的空白后面），转义还原；坏的 url（中间有空白、引号）也读到 ) 为止，照样检查 */
function readUrl(s: string, i: number): [string, number] {
  let out = ''
  while (i < s.length && s[i] !== ')') {
    if (!escapes(s, i)) {
      out += s[i++]
      continue
    }
    const [ch, next] = readEscape(s, i + 1)
    out += ch
    i = next
  }
  return [out, i + 1]
}

/** 浏览器拿它当地址时真正用的：去掉中间的 Tab、换行，两头的空白和控制字符 */
const urlTarget = (raw: string): string => raw.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '')
const schemeOf = (t: string): string => SCHEME.exec(t)?.[1].toLowerCase() ?? ''
/** url(…)、src(…) 里的地址不是本机的：两个斜杠（反斜杠也算）开头是另一台主机，有协议的只能是 LOCAL_SCHEMES */
const remoteUrl = (t: string): boolean => /^[\\/]{2}/.test(t) || (!!schemeOf(t) && !LOCAL_SCHEMES.has(schemeOf(t)))
/** 别的字符串像网址 */
const remoteLike = (t: string): boolean => /^[\\/]{2}/.test(t) || REMOTE_SCHEMES.has(schemeOf(t))

/**
 * CSS 里第一个网上的地址（没有是 null）：url(…)、src(…) 里不是本机的，别的字符串里像网址的。
 * 按 CSS 的读法一个一个读：注释里的不算；名字、字符串、地址里的转义（如 \68ttps、\75rl(）先还原再看
 */
export function customCssRemoteUrl(css: string): string | null {
  const s = css.replace(/\r\n?|\f/g, '\n')
  // 刚读到的函数名：url( / src( 后面紧跟着的字符串是地址
  let fn = ''
  for (let i = 0; i < s.length; ) {
    const c = s[i]
    if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2)
      i = end < 0 ? s.length : end + 2
    } else if (c === '"' || c === "'") {
      const [value, next] = readString(s, i + 1, c)
      const t = urlTarget(value)
      if (fn === 'url' || fn === 'src' ? remoteUrl(t) : remoteLike(t)) return t
      fn = ''
      i = next
    } else if (nameStart(c) || escapes(s, i) || (c === '-' && (nameStart(s[i + 1]) || s[i + 1] === '-' || escapes(s, i + 1)))) {
      const [name, next] = readName(s, i)
      fn = s[next] === '(' ? name.toLowerCase() : ''
      i = next
      if (!fn) continue
      let j = i + 1
      while (isSpace(s[j])) j++
      i = j
      // url( 后面不是引号：一整个地址
      if (fn !== 'url' || s[j] === '"' || s[j] === "'") continue
      const [value, after] = readUrl(s, j)
      if (remoteUrl(urlTarget(value))) return urlTarget(value)
      fn = ''
      i = after
    } else {
      if (!isSpace(c)) fn = ''
      i++
    }
  }
  return null
}

/** 引用了网上的地址时的说明；没有时是 null */
export function customCssUrlError(css: string): string | null {
  const url = customCssRemoteUrl(css)
  if (url === null) return null
  return `自定义 CSS 不能引用网上的地址：${url.length > 60 ? `${url.slice(0, 60)}…` : url}。图片请换成 data: 地址。`
}

/** 不能用的 CSS（太大、引用了网上的地址）的说明；能用时是 null */
export function customCssError(css: string): string | null {
  return customCssSizeError(css) ?? customCssUrlError(css)
}
