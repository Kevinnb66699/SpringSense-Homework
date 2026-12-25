// Jupyter 笔记本（.ipynb）转成文字，发给 AI 用（AI 检查、预计用时）

/** 笔记本里每个输出最多附上的字数 */
const NOTEBOOK_OUTPUT_MAX_CHARS = 1000

/**
 * Jupyter 笔记本（.ipynb）转成文字：每个单元格的内容和文字输出（太长的截断），图片输出只写「[图片]」，不发 base64 数据。
 * 不是笔记本格式（JSON 解析不了、没有 cells）时返回 null
 */
export function notebookText(raw: string): string | null {
  let nb: { cells?: unknown } | null
  try {
    nb = JSON.parse(raw.replace(/^\uFEFF/, '')) as { cells?: unknown } | null
  } catch {
    return null
  }
  if (!nb || !Array.isArray(nb.cells)) return null
  const text = (v: unknown): string => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('') : typeof v === 'string' ? v : '')
  const out: string[] = []
  nb.cells.forEach((cell: unknown, i) => {
    const c = (cell && typeof cell === 'object' ? cell : {}) as { cell_type?: unknown; source?: unknown; outputs?: unknown }
    const kind = c.cell_type === 'markdown' ? 'Markdown' : c.cell_type === 'code' ? '代码' : '其它'
    out.push(`# 单元格 ${i + 1}（${kind}）`, text(c.source))
    for (const o of Array.isArray(c.outputs) ? (c.outputs as unknown[]) : []) {
      const r = (o && typeof o === 'object' ? o : {}) as { output_type?: unknown; text?: unknown; data?: unknown; ename?: unknown; evalue?: unknown }
      const data = (r.data && typeof r.data === 'object' ? r.data : {}) as Record<string, unknown>
      const t = text(r.text) || text(data['text/plain']) || (r.output_type === 'error' ? `${text(r.ename)}: ${text(r.evalue)}` : '')
      if (t) out.push(`# 输出：\n${t.length > NOTEBOOK_OUTPUT_MAX_CHARS ? `${t.slice(0, NOTEBOOK_OUTPUT_MAX_CHARS)}…` : t}`)
      else if (Object.keys(data).some((k) => k.startsWith('image/'))) out.push('# 输出：[图片]')
    }
  })
  return out.join('\n')
}
