// Markdown 里的链接点了去哪：解析（纯函数，不碰 api，单元测试直接测）+ 在渲染结果里找 #锚点、滚过去
import { externalUrl } from '@shared/externalUrl'

export type LinkTarget =
  /** http / https / mailto：交给系统浏览器（邮件程序） */
  | { kind: 'external'; url: string }
  /** 同一个文档里的标题、脚注（已解码） */
  | { kind: 'anchor'; id: string }
  /** 仓库里的文件或文件夹（仓库内相对路径，已解码；链接写成 / 结尾的保留结尾的 /，是文件夹）；anchor 是 # 后面的部分 */
  | { kind: 'file'; path: string; anchor: string | null }
  /** 在应用里打不开的：别的协议、//别的网站、反斜杠、跑出仓库、.git 里的、空链接 */
  | { kind: 'blocked'; href: string }

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/**
 * 解析链接。docPath：这个文档在仓库里的路径，相对路径相对它所在的文件夹，/ 开头的相对仓库根目录（和 GitHub 一样）；
 * ?参数 去掉。base：只读预览里 Lute 给相对链接加的前缀（linkBase，含 #锚点），先去掉；编辑器里的是原文，不传
 */
export function resolveLink(raw: string | null | undefined, opts: { base?: string; docPath: string }): LinkTarget | null {
  if (raw == null) return null
  let href = raw.trim()
  if (opts.base && href.startsWith(opts.base)) href = href.slice(opts.base.length)
  const blocked: LinkTarget = { kind: 'blocked', href: raw.trim() }
  if (!href) return blocked
  if (href.startsWith('#')) return { kind: 'anchor', id: decode(href.slice(1)) }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    const url = externalUrl(href)
    return url ? { kind: 'external', url } : blocked
  }
  if (href.startsWith('//') || href.includes('\\')) return blocked

  const hash = href.indexOf('#')
  const anchor = hash < 0 ? null : decode(href.slice(hash + 1))
  const rel = (hash < 0 ? href : href.slice(0, hash)).split('?')[0]
  const { docPath } = opts
  const segs = rel.startsWith('/') ? [] : docPath.split('/').slice(0, -1)
  // 只有 ?参数：就是这个文档自己
  const parts = rel ? rel.split('/').map(decode) : [docPath.slice(docPath.lastIndexOf('/') + 1)]
  for (const s of parts) {
    if (s === '' || s === '.') continue
    // %2F 解码出来的 /、反斜杠、\0 不能出现在一段里
    if (/[/\\\0]/.test(s) || s.toLowerCase() === '.git') return blocked
    if (s === '..') {
      if (!segs.length) return blocked
      segs.pop()
    } else segs.push(s)
  }
  const path = segs.join('/')
  if (!path) return blocked
  if (path === docPath && anchor) return { kind: 'anchor', id: anchor }
  return { kind: 'file', path: rel.endsWith('/') ? `${path}/` : path, anchor }
}

/**
 * 引用式链接 [文字][标签] 的地址：在文档里的「[标签]: 地址」（defs，一行一个）里找；标签不分大小写、连续的空白算一个（和 CommonMark 一样），
 * 同名的用第一个。label 是编辑器里的「[标签]」（带方括号）。找不到返回 null
 */
export function linkRefDest(label: string, defs: string): string | null {
  const key = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase()
  const want = key(label.trim().replace(/^\[/, '').replace(/\]$/, ''))
  for (const m of defs.matchAll(/^ {0,3}\[([^\]]+)\]:[ \t]*(<[^>\n]*>|\S+)/gm)) if (key(m[1]) === want) return m[2].replace(/^<(.*)>$/, '$1')
  return null
}

/** 链接上显示的提示（鼠标停在链接上时看得到它指向哪里） */
export function linkLabel(target: LinkTarget): string {
  switch (target.kind) {
    case 'external':
      return target.url
    case 'anchor':
      return `#${target.id}`
    case 'file':
      return target.anchor ? `${target.path}#${target.anchor}` : target.path
    default:
      return target.href
  }
}

/** GitHub 的标题锚点：小写，去掉标点符号（保留字母、数字、_、-、空格），空格换成 - */
export function headingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-')
}

/** 按文档顺序给标题起锚点：重名的和 GitHub 一样依次加 -1、-2 */
export function slugger(): (text: string) => string {
  const seen = new Map<string, number>()
  return (text) => {
    const base = headingSlug(text)
    let slug = base
    while (seen.has(slug)) {
      const n = (seen.get(base) ?? 0) + 1
      seen.set(base, n)
      slug = `${base}-${n}`
    }
    seen.set(slug, 0)
    return slug
  }
}

/** 标题的文字：不算编辑器里的 Markdown 标记（## 等）和公式的 MathML 副本 */
function headingText(h: Element): string {
  let text = ''
  const walker = document.createTreeWalker(h, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!n.parentElement?.closest('.vditor-ir__marker, .katex-mathml')) text += n.textContent ?? ''
  return text
}

/**
 * 在 root 里找 #锚点指向的元素（只在这个文档里找：几个预览同时挂着时 id 会重复）：
 * 先按 id（预览里 Lute 给标题的 id、脚注；编辑器里标题的 id 前面多了 ir-），再按 GitHub 的标题锚点或标题原文（不分大小写）
 */
export function findAnchor(root: HTMLElement, id: string): HTMLElement | null {
  if (!id) return null
  const exact = root.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"], [id="ir-${CSS.escape(id)}"], a[name="${CSS.escape(id)}"]`)
  if (exact) return exact
  const want = id.toLowerCase()
  const slug = slugger()
  for (const h of root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')) {
    const text = headingText(h)
    if (slug(text) === want || text.trim().toLowerCase() === want) return h
  }
  return null
}

/** 把 el 滚到它所在的滚动区域的顶上（不用 scrollIntoView：它还会去滚 overflow: hidden 的外层布局） */
export function scrollToAnchor(el: HTMLElement): void {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p)
    if ((overflowY === 'auto' || overflowY === 'scroll') && p.scrollHeight > p.clientHeight) {
      p.scrollTop += el.getBoundingClientRect().top - p.getBoundingClientRect().top - 16
      return
    }
  }
}
