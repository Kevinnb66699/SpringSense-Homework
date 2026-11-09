// AI 一键订正的纯逻辑（useAiFix、AiFixSection 用）：应用一处订正（编辑器里 / 磁盘上）、按文件分组、数一数还剩几处、原来那一段里被改掉的字
import { diff } from '@codemirror/merge'
import { replaceOnce } from '@shared/aiFix'
import type { FileContent } from '@shared/types'
import type { FixChange } from '../store/aiFix'
import { errorText } from './fileKind'

/** 应用时在现在的内容里找不到原文（或不止一处） */
export const STALE_TEXT = '内容已经变了，没法应用'

/** 应用一处订正要用到的：改到打开着的编辑器里（useEditorTabs 的 applyEdit）、读写磁盘上的文件 */
export interface FixTarget {
  inEditor(path: string, find: string, replace: string): 'ok' | 'stale' | 'closed' | 'busy'
  read(path: string): Promise<FileContent>
  write(path: string, content: string): Promise<void>
}

export type FixOutcome = { kind: 'applied'; inEditor: boolean } | { kind: 'stale' } | { kind: 'failed'; message: string }

/**
 * 应用一处订正（text = 订正后的内容，可能改过）：在这时候的内容里重新找原文——前面应用过的订正、后来打的字都会挪动位置，正好一处才改。
 * 文件开着编辑器时改到编辑器里（未保存、⌘Z 能撤回）；没开着（或只是预览）时读出磁盘上的文件，改好写回去
 */
export async function applyFixChange(target: FixTarget, change: Pick<FixChange, 'file' | 'find' | 'text'>): Promise<FixOutcome> {
  const r = target.inEditor(change.file, change.find, change.text)
  if (r === 'ok') return { kind: 'applied', inEditor: true }
  if (r === 'stale') return { kind: 'stale' }
  if (r === 'busy') return { kind: 'failed', message: '编辑器还没准备好，稍等一下再点「应用」' }
  let content: FileContent
  try {
    content = await target.read(change.file)
  } catch (err) {
    return { kind: 'failed', message: errorText(err) }
  }
  const next = content.kind === 'text' ? replaceOnce(content.content, change.find, change.text) : null
  if (next === null) return { kind: 'stale' }
  try {
    await target.write(change.file, next)
  } catch (err) {
    return { kind: 'failed', message: `没能保存：${errorText(err)}` }
  }
  return { kind: 'applied', inEditor: false }
}

/** 应用了、跳过了的不再列出（收起来） */
export const isDone = (c: Pick<FixChange, 'status'>): boolean => c.status === 'applied' || c.status === 'skipped'

export interface FixGroup {
  file: string
  changes: FixChange[]
}

/** 按文件分组，顺序和 AI 给的一样（主进程按发送的文件、在文件里的先后排过）；应用了、跳过了的也在里面（界面上收起时要用） */
export function groupChanges(changes: FixChange[]): FixGroup[] {
  const groups = new Map<string, FixChange[]>()
  for (const c of changes) groups.set(c.file, [...(groups.get(c.file) ?? []), c])
  return [...groups].map(([file, list]) => ({ file, changes: list }))
}

export interface FixCounts {
  /** 还没处理的（包括应用不了的） */
  left: number
  applied: number
  skipped: number
  /** 应用了、改在打开着的编辑器里的（还没保存） */
  inEditor: number
}

export function fixCounts(changes: FixChange[]): FixCounts {
  const applied = changes.filter((c) => c.status === 'applied')
  return {
    left: changes.filter((c) => !isDone(c)).length,
    applied: applied.length,
    skipped: changes.filter((c) => c.status === 'skipped').length,
    inEditor: applied.filter((c) => c.inEditor).length
  }
}

export interface Seg {
  text: string
  /** 这些字订正后没有了（被改掉、删掉） */
  removed: boolean
}

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff

/** 原来那一段（find）分成几块，订正后（text）里没有了的字标出来；按字比（汉字一个一个比），不拆开 emoji 这样占两个位置的字 */
export function removedSegments(find: string, text: string): Seg[] {
  const snap = (i: number): number => (i > 0 && i < find.length && isHigh(find.charCodeAt(i - 1)) && isLow(find.charCodeAt(i)) ? i - 1 : i)
  const out: Seg[] = []
  const push = (from: number, to: number, removed: boolean): void => {
    if (to <= from) return
    const last = out[out.length - 1]
    if (last?.removed === removed) last.text += find.slice(from, to)
    else out.push({ text: find.slice(from, to), removed })
  }
  let at = 0
  for (const ch of diff(find, text)) {
    const from = Math.max(at, snap(ch.fromA))
    const to = Math.max(from, snap(ch.toA))
    push(at, from, false)
    push(from, to, true)
    at = to
  }
  push(at, find.length, false)
  return out
}
