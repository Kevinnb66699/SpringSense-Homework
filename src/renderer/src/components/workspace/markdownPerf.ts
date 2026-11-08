/**
 * 长文档里打字不卡（5000 多行、186 节的混合文档，原来每个键 80–110ms、每个键都是一个长任务，现在 30–40ms；量法见 e2e/perf/long-typing.perf.ts）：
 * - 滚过末尾的留白（MarkdownEditor.module.css）原来用 size 容器的 cqh 算：编辑区是 size 容器时，每次排版都要把整篇的样式重算一遍，
 *   这篇文档每次约 9ms（不是 size 容器时 0.5ms），而打一个字 Vditor 和我们要排好几次版（插光标标记、innerText、放回光标、表格滚动……）。
 *   现在由 trackEditorHeight 量出编辑区的高度写进 --ss-ir-height，只在大小变了的时候变，样子和原来一样
 * - Vditor 每次输入都重新生成大纲（skipHiddenOutline）
 * - 表格单元格的标记（tableCells.ts）每次变化只重标变了的表格（touchedTables），不扫整篇的每一格
 * 只是少做无用功，存下来的内容不变
 */

/** 编辑区（.vditor-ir）的高度写进它的 --ss-ir-height（px），给「滚过末尾」的留白用；返回停止函数 */
export function trackEditorHeight(box: HTMLElement): () => void {
  const set = (h: number): void => box.style.setProperty('--ss-ir-height', `${h}px`)
  const ro = new ResizeObserver((entries) => set(entries[entries.length - 1]?.contentRect.height ?? 0))
  // 先量一次：ResizeObserver 第一次回调要等下一帧排完版，在那之前还原「读到哪」（滚到末尾的留白里）时滚动位置会被截短、闪一下。只在打开时排这一次版
  set(box.clientHeight)
  ro.observe(box)
  return () => ro.disconnect()
}

/**
 * 这一批 DOM 变化（MutationObserver 的记录）碰到了哪些表格：字改在表格里的、新放进来的（Vditor 在表格里打字时把整张表换掉，粘贴、撤销放进来的）。
 * 删掉的不管（不用再标）
 */
export function touchedTables(records: readonly MutationRecord[]): Set<Element> {
  const tables = new Set<Element>()
  for (const r of records) {
    const at = r.target instanceof Element ? r.target : r.target.parentElement
    const table = at?.closest('table')
    if (table) tables.add(table)
    for (const n of r.addedNodes) {
      if (!(n instanceof Element)) continue
      if (n.tagName === 'TABLE') tables.add(n)
      else for (const t of n.querySelectorAll('table')) tables.add(t)
    }
  }
  return tables
}

interface Outline {
  element: HTMLElement
  render(vditor: unknown): string
}

/**
 * Vditor 每次输入（还有粘贴）都重新生成一遍大纲：把所有标题拼起来再让 Lute 画一遍，这篇文档每个键约 8ms。大纲我们从不显示（没开 outline），
 * 藏着时就不生成，返回空（只在文档里有 [ToC] 块时用得到，没开 toc 选项就没有这种块）。
 * 它顺便给每个标题的 id 重新编号（ir-标题_第几块），不生成就是 Lute 画出来时的 id；应用里找 #锚点 先按 id 再按标题文字找（markdownLinks.ts 的 findAnchor），
 * 原来的编号也对不上链接，不影响。依赖 Vditor 内部的 vditor.vditor.outline（3.11.3，升级时要重新核对）
 */
export function skipHiddenOutline(outline: Outline): void {
  const render = outline.render.bind(outline)
  outline.render = (vditor) => (outline.element.style.display === 'block' ? render(vditor) : '')
}
