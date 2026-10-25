/**
 * Markdown 表格单元格的标记（markdown.module.css 按它们排版），预览渲染后、编辑器每次变化后调用：
 * - data-short：内容不超过 7 个字的单元格不换行。表格比正文宽时，浏览器会把短的一列（资源、第一题、20 分）挤得比字还窄、一个字一行；
 *   不用统一的最小宽度：那样列多的成绩表（Q1…Q10）本来放得下也要横向滚动。比能换行的单元格的最小宽度（6 个字，markdown.module.css）
 *   多一个字：7 个字的标签被挤到最窄时也不会断成 6 + 1。
 * - data-url：内容里有网址的单元格可以在任意位置断开（不然它那一列占掉大半，旁边的说明被挤成几个字一行）。
 *   按文字判断，编辑器里的网址不是 <a>。
 */
const SHORT = 7
const URL = /(https?:\/\/|www\.)\S{8,}/

/** 只在变了的时候改（编辑器里每次输入都会调用） */
function mark(el: HTMLElement, name: 'short' | 'url', on: boolean): void {
  if (on === name in el.dataset) return
  if (on) el.dataset[name] = ''
  else delete el.dataset[name]
}

export function markTableCells(root: ParentNode): void {
  for (const cell of Array.from(root.querySelectorAll<HTMLElement>('table th, table td'))) {
    const text = (cell.textContent ?? '').trim()
    mark(cell, 'short', text.length > 0 && [...text].length <= SHORT)
    mark(cell, 'url', URL.test(text))
  }
}
