// 「会发送的内容」的列表（纯逻辑，AiCheckFiles 照着画）：作业文件夹根目录的文件一行一个，第一层子文件夹一组（可以整组勾上 / 取消、展开看里面的）。
// 勾选框按 exclude（你取消勾选的，见 shared/aiCheckSelect.ts），每行怎么发按主进程算的（刚点过、还没算好的先按勾选框）
import { isExcluded, topFolder } from '@shared/aiCheckSelect'
import type { AiCheckFile, AiCheckPreview } from '@shared/types'

export interface SendRow {
  path: string
  /** 显示的名字：根目录的是文件名，子文件夹里的是相对这个子文件夹的路径 */
  name: string
  /** 相对作业文件夹的路径 */
  rel: string
  /** 怎么发：取消了勾选的是 excluded；刚勾上、主进程还没算好的为 null */
  send: AiCheckFile['send'] | null
  checked: boolean
  /** 能不能勾选：不是文本的不能 */
  selectable: boolean
}

export interface SendFolder {
  /** 以 / 结尾的完整路径，如 report-01/code/ */
  prefix: string
  /** 显示的名字，如 code/ */
  name: string
  /** 按分额度的先后（主进程排好的） */
  rows: SendRow[]
  /** all = 都勾上了；some = 勾了一部分；none = 都没勾，或没有能勾选的 */
  checked: 'all' | 'some' | 'none'
  /** 里面有能勾选的文件 */
  selectable: boolean
  /** 会发送的个数（整个发或只发前面一部分） */
  sent: number
  /** 勾上了、但超出上限没有发送的个数 */
  cut: number
  /** 刚点过、主进程还没算好怎么发的个数 */
  pending: number
}

export interface SendList {
  root: SendRow[]
  /** 不是隐藏的在前，按路径 */
  folders: SendFolder[]
  /** 会发送的个数 */
  sent: number
  /** 勾上了、但超出上限没有发送的个数 */
  cut: number
  /** 刚点过、主进程还没算好怎么发的个数 */
  pending: number
}

const sends = (s: SendRow['send']): boolean => s === 'full' || s === 'truncated'
const count = (rows: SendRow[]): Pick<SendList, 'sent' | 'cut' | 'pending'> => ({
  sent: rows.filter((r) => sends(r.send)).length,
  cut: rows.filter((r) => r.send === 'over' || r.send === 'count').length,
  pending: rows.filter((r) => r.send === null).length
})

export function sendList(preview: AiCheckPreview | null, dir: string): SendList {
  const root: SendRow[] = []
  const groups = new Map<string, SendRow[]>()
  for (const f of preview?.files ?? []) {
    const selectable = f.send !== 'binary'
    const checked = selectable && !isExcluded(preview!.exclude, f.path)
    const send = !selectable ? 'binary' : !checked ? 'excluded' : f.send === 'excluded' ? null : f.send
    const prefix = topFolder(f.path, dir)
    const row: SendRow = { path: f.path, name: f.path.slice((prefix ?? `${dir}/`).length), rel: f.path.slice(dir.length + 1), send, checked, selectable }
    if (!prefix) root.push(row)
    else if (groups.has(prefix)) groups.get(prefix)!.push(row)
    else groups.set(prefix, [row])
  }
  const hidden = (prefix: string): number => Number(prefix.startsWith(`${dir}/.`))
  const folders = [...groups]
    .sort(([a], [b]) => hidden(a) - hidden(b) || a.localeCompare(b, 'zh-CN', { numeric: true }))
    .map(([prefix, rows]): SendFolder => {
      const selectable = rows.filter((r) => r.selectable)
      const on = selectable.filter((r) => r.checked).length
      return {
        prefix,
        name: prefix.slice(dir.length + 1),
        rows,
        checked: on === 0 ? 'none' : on === selectable.length ? 'all' : 'some',
        selectable: selectable.length > 0,
        ...count(rows)
      }
    })
  return { root, folders, ...count([...root, ...folders.flatMap((g) => g.rows)]) }
}

/** 子文件夹里能勾选的文件（整组取消之后又勾上其中一个时，其余的逐个记上） */
export function folderFiles(preview: AiCheckPreview, prefix: string): string[] {
  return preview.files.filter((f) => f.path.startsWith(prefix) && f.send !== 'binary').map((f) => f.path)
}
