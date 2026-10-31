// 同学写的 Markdown 渲染出的 HTML：不自动请求任何外部地址。
// 页面的 CSP 为了老师 README 里的远程图片放开了 img-src https:，同学的内容不能沿用：他可以在 Markdown 里放一张指向自己服务器的图片，
// 从而知道谁、什么时候、从哪个 IP 看了他的作业。所以只留下他作业库里的文件（hwfile://classmate/，由主进程从 GitHub 读取）
// 和内嵌的 data: 图片；外部图片换成一句说明，在 GitHub 网页上看（GitHub 会代理这些图片）。

/** 不用点就会去请求的地址属性（<a href> 只在点击时交给系统浏览器，保留） */
const LOADING_ATTRS = new Set(['src', 'srcset', 'poster', 'background', 'data', 'lowsrc', 'dynsrc', 'ping', 'href', 'xlink:href', 'action', 'formaction', 'longdesc'])
/** 整个去掉的元素：样式表、跳转、嵌入的页面；内嵌的 SVG / MathML（filter、mask、fill 的 url()，以及 <use>、<feImage>、<animate> 都能自己去请求外部地址） */
const DROP_TAGS = new Set(['style', 'link', 'meta', 'base', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'script', 'template', 'svg', 'math'])

/** 不联网的地址：同学作业库里的文件、内嵌的 data: 图片 */
export function isLocalSource(url: string): boolean {
  return /^(hwfile:\/\/classmate\/|data:image\/)/i.test(url.trim())
}

/** 内联样式里能带地址的写法（url()、image-set()，以及能拼出它们的转义） */
export const styleLoads = (style: string): boolean => /url|image-set|\\/i.test(style)

/** 没有加载的图片换成的说明：label（后面跟着图片的替代文字）和鼠标停在上面时的解释 */
export interface BlockedNote {
  label: string
  title: string
}

/** 同学的 Markdown 里的外部图片 */
export const CLASSMATE_BLOCKED: BlockedNote = {
  label: '外部图片没有加载',
  title: '同学 Markdown 里的外部图片不会自动加载（外部网站能借此知道谁在什么时候看了），可以在 GitHub 上查看'
}

/**
 * 把 HTML 解析成节点（DOMParser 建的文档是"惰性"的：解析时不会请求图片），去掉会请求外部地址的元素和属性后再放进页面。
 * blockedClass：外部图片换成的说明文字的样式；note：说明文字（默认是同学 Markdown 里的外部图片）
 */
export function untrustedNodes(html: string, blockedClass: string, note: BlockedNote = CLASSMATE_BLOCKED): Node[] {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const el of [...doc.body.querySelectorAll('*')]) {
    const tag = el.localName
    if (DROP_TAGS.has(tag)) {
      el.remove()
      continue
    }
    for (const { name, value } of [...el.attributes]) {
      const n = name.toLowerCase()
      const keep = (n === 'href' && tag === 'a') || (n === 'src' && isLocalSource(value))
      if (n.startsWith('on') || (n === 'style' && styleLoads(value)) || (LOADING_ATTRS.has(n) && !keep)) el.removeAttribute(name)
    }
    if (tag === 'img' && !el.hasAttribute('src')) {
      const alt = el.getAttribute('alt')?.trim()
      const span = doc.createElement('span')
      span.className = blockedClass
      span.title = note.title
      span.textContent = alt ? `${note.label}：${alt}` : note.label
      el.replaceWith(span)
    }
  }
  return [...doc.body.childNodes]
}
