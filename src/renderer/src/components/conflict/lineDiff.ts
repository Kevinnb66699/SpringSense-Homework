import { diff, presentableDiff } from '@codemirror/merge'

/** 一行里的一段；hl = 和另一边对应行不同的字（加深底色） */
export interface Seg {
  text: string
  hl: boolean
}

export type CompareRow =
  | { kind: 'same'; ln: number; rn: number; text: string }
  | { kind: 'label'; index: number; total: number; mineLines: number; incomingLines: number; atEnd: boolean }
  | { kind: 'change'; ln: number | null; rn: number | null; left: Seg[] | null; right: Seg[] | null }

/** 按行切分；末尾换行不算一行，行尾的 \r 去掉（CRLF 和 LF 不算不同） */
export function splitLines(text: string): string[] {
  const lines = text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l))
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

// 每个不同的行映射成一个字符，再用 @codemirror/merge 的字符级 diff 得到行级 diff
const FIRST = 0x100
const LAST = 0xd7ff

function lineChanges(a: string[], b: string[]): { fromA: number; toA: number; fromB: number; toB: number }[] | null {
  const ids = new Map<string, string>()
  const enc = (lines: string[]): string | null => {
    let s = ''
    for (const l of lines) {
      let c = ids.get(l)
      if (c === undefined) {
        if (FIRST + ids.size > LAST) return null
        c = String.fromCharCode(FIRST + ids.size)
        ids.set(l, c)
      }
      s += c
    }
    return s
  }
  const ea = enc(a)
  const eb = enc(b)
  if (ea === null || eb === null) return null
  return diff(ea, eb, { timeout: 500 }).map((c) => ({ fromA: c.fromA, toA: c.toA, fromB: c.fromB, toB: c.toB }))
}

/** 两行相似时标出不同的字；差得太多就整行不标（避免满屏碎块） */
function intraLine(l: string, r: string): [Seg[], Seg[]] {
  const plain = (t: string): Seg[] => [{ text: t, hl: false }]
  if (!l || !r || l === r) return [plain(l), plain(r)]
  const changes = presentableDiff(l, r, { timeout: 50 })
  const changed = changes.reduce((n, c) => n + (c.toA - c.fromA) + (c.toB - c.fromB), 0)
  if (changed / (l.length + r.length) > 0.5) return [plain(l), plain(r)]
  const segs = (text: string, ranges: [number, number][]): Seg[] => {
    const out: Seg[] = []
    let pos = 0
    for (const [from, to] of ranges) {
      if (from > pos) out.push({ text: text.slice(pos, from), hl: false })
      if (to > from) out.push({ text: text.slice(from, to), hl: true })
      pos = to
    }
    if (pos < text.length) out.push({ text: text.slice(pos), hl: false })
    return out
  }
  return [segs(l, changes.map((c) => [c.fromA, c.toA])), segs(r, changes.map((c) => [c.fromB, c.toB]))]
}

/** 「我的」和「传入的」两个完整版本按行对齐，供左右并排显示；hunks = 不同之处的数量 */
export function compareRows(mine: string, incoming: string): { rows: CompareRow[]; hunks: number } {
  const a = splitLines(mine)
  const b = splitLines(incoming)
  const changes = lineChanges(a, b) ?? [{ fromA: 0, toA: a.length, fromB: 0, toB: b.length }]
  const rows: CompareRow[] = []
  let ia = 0
  let ib = 0
  const total = changes.length
  changes.forEach((c, k) => {
    while (ia < c.fromA) rows.push({ kind: 'same', ln: ++ia, rn: ++ib, text: a[ia - 1] })
    const na = c.toA - c.fromA
    const nb = c.toB - c.fromB
    rows.push({ kind: 'label', index: k + 1, total, mineLines: na, incomingLines: nb, atEnd: c.toA === a.length && c.toB === b.length })
    for (let i = 0; i < Math.max(na, nb); i++) {
      const l = i < na ? a[c.fromA + i] : null
      const r = i < nb ? b[c.fromB + i] : null
      const [ls, rs] = l !== null && r !== null ? intraLine(l, r) : [null, null]
      rows.push({
        kind: 'change',
        ln: l !== null ? c.fromA + i + 1 : null,
        rn: r !== null ? c.fromB + i + 1 : null,
        left: l === null ? null : (ls ?? [{ text: l, hl: false }]),
        right: r === null ? null : (rs ?? [{ text: r, hl: false }])
      })
    }
    ia = c.toA
    ib = c.toB
  })
  while (ia < a.length) rows.push({ kind: 'same', ln: ++ia, rn: ++ib, text: a[ia - 1] })
  return { rows, hunks: total }
}
