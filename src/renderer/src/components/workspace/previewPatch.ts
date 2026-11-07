// 预览边打字边更新（「源码 + 预览」，MarkdownPreview 的 incremental）：只换掉变了的顶层块，别的块不动——
// 不会整篇闪一下、滚动不跳，公式也只重画换上的（Vditor.mathRender 跳过已经画好的）

/** 两组顶层块（每块的 HTML）：前后一样的不动，中间从第 start 块起去掉 remove 块、换上 insert */
export function diffBlocks(prev: string[], next: string[]): { start: number; remove: number; insert: string[] } {
  let start = 0
  while (start < prev.length && start < next.length && prev[start] === next[start]) start++
  let end = 0
  while (end < prev.length - start && end < next.length - start && prev[prev.length - 1 - end] === next[next.length - 1 - end]) end++
  return { start, remove: prev.length - start - end, insert: next.slice(start, next.length - end) }
}

/** 一个顶层节点：元素是它的 HTML，文字（块之间的换行等）前面加个 # 区分 */
const keyOf = (n: Node): string => (n.nodeType === Node.ELEMENT_NODE ? (n as Element).outerHTML : `#${n.textContent ?? ''}`)

/**
 * 把 el 的内容换成 html，只换变了的顶层节点。prev：上次放进 el 的每个顶层节点（换之前的 HTML，公式画好后的样子不算）；
 * null 或者和 el 里的对不上时整个换掉。返回这次的，下次传进来
 */
export function patchBlocks(el: HTMLElement, html: string, prev: string[] | null): string[] {
  // <template> 里的节点放进页面之前不加载图片
  const tpl = document.createElement('template')
  tpl.innerHTML = html
  const nodes = Array.from(tpl.content.childNodes)
  const next = nodes.map(keyOf)
  if (!prev || prev.length !== el.childNodes.length) {
    el.replaceChildren(...nodes)
    return next
  }
  const d = diffBlocks(prev, next)
  const kids = Array.from(el.childNodes)
  for (const k of kids.slice(d.start, d.start + d.remove)) k.remove()
  const before = kids[d.start + d.remove] ?? null
  const add = document.createDocumentFragment()
  add.append(...nodes.slice(d.start, d.start + d.insert.length))
  el.insertBefore(add, before)
  return next
}
