import { useMemo, useState } from 'react'
import { diff } from '@codemirror/merge'
import { cx } from '../../ui/format'
import styles from './LineDiff.module.css'

type Seg = { text: string; hl: boolean }
interface Row {
  kind: 'same' | 'chg' | 'del' | 'add'
  ln: number | null
  rn: number | null
  left: Seg[] | null
  right: Seg[] | null
}
type Item = Row | { kind: 'fold'; id: number; rows: Row[] }

/** 把每一行编码成一个字符，在行的层面做 diff */
function encodeLines(a: string[], b: string[]): [string, string] {
  const codes = new Map<string, string>()
  let next = 1
  const enc = (lines: string[]): string =>
    lines
      .map((l) => {
        let c = codes.get(l)
        if (!c) {
          if (next === 0xd800) next = 0xe000 // 跳过代理对区间
          c = String.fromCharCode(next++)
          codes.set(l, c)
        }
        return c
      })
      .join('')
  return [enc(a), enc(b)]
}

/** 一行内改动的字加深 */
function inline(a: string, b: string): [Seg[], Seg[]] {
  const left: Seg[] = []
  const right: Seg[] = []
  let pa = 0
  let pb = 0
  for (const ch of diff(a, b)) {
    if (ch.fromA > pa) left.push({ text: a.slice(pa, ch.fromA), hl: false })
    if (ch.fromB > pb) right.push({ text: b.slice(pb, ch.fromB), hl: false })
    if (ch.toA > ch.fromA) left.push({ text: a.slice(ch.fromA, ch.toA), hl: true })
    if (ch.toB > ch.fromB) right.push({ text: b.slice(ch.fromB, ch.toB), hl: true })
    pa = ch.toA
    pb = ch.toB
  }
  if (pa < a.length) left.push({ text: a.slice(pa), hl: false })
  if (pb < b.length) right.push({ text: b.slice(pb), hl: false })
  return [left, right]
}

export function lineDiff(a: string, b: string): Row[] {
  const la = a.split('\n')
  const lb = b.split('\n')
  const [ea, eb] = encodeLines(la, lb)
  const rows: Row[] = []
  let pa = 0
  let pb = 0
  const same = (toA: number): void => {
    while (pa < toA) {
      rows.push({ kind: 'same', ln: pa + 1, rn: pb + 1, left: [{ text: la[pa], hl: false }], right: [{ text: lb[pb], hl: false }] })
      pa++
      pb++
    }
  }
  for (const ch of diff(ea, eb)) {
    same(ch.fromA)
    const n = Math.max(ch.toA - ch.fromA, ch.toB - ch.fromB)
    for (let i = 0; i < n; i++) {
      const ia = ch.fromA + i < ch.toA ? ch.fromA + i : -1
      const ib = ch.fromB + i < ch.toB ? ch.fromB + i : -1
      if (ia >= 0 && ib >= 0) {
        const [left, right] = inline(la[ia], lb[ib])
        rows.push({ kind: 'chg', ln: ia + 1, rn: ib + 1, left, right })
      } else if (ia >= 0) {
        rows.push({ kind: 'del', ln: ia + 1, rn: null, left: [{ text: la[ia], hl: true }], right: null })
      } else {
        rows.push({ kind: 'add', ln: null, rn: ib + 1, left: null, right: [{ text: lb[ib], hl: true }] })
      }
    }
    pa = ch.toA
    pb = ch.toB
  }
  same(la.length)
  return rows
}

/** 长段没有变化的行折叠起来（前后各留 3 行） */
function fold(rows: Row[]): Item[] {
  const out: Item[] = []
  let i = 0
  let id = 0
  while (i < rows.length) {
    if (rows[i].kind !== 'same') {
      out.push(rows[i++])
      continue
    }
    let j = i
    while (j < rows.length && rows[j].kind === 'same') j++
    const run = rows.slice(i, j)
    const head = i === 0 ? 0 : 3
    const tail = j === rows.length ? 0 : 3
    if (run.length > head + tail + 4) {
      out.push(...run.slice(0, head), { kind: 'fold', id: id++, rows: run.slice(head, run.length - tail) }, ...run.slice(run.length - tail))
    } else {
      out.push(...run)
    }
    i = j
  }
  return out
}

interface Props {
  left: string
  right: string
  leftTitle: React.ReactNode
  rightTitle: React.ReactNode
}

/** 左右并排的按行对比：删掉的行浅红、新增的行浅绿、改动的字加深，对不上的位置用斜纹占位 */
export default function LineDiff({ left, right, leftTitle, rightTitle }: Props): React.JSX.Element {
  const rows = useMemo(() => lineDiff(left, right), [left, right])
  const items = useMemo(() => fold(rows), [rows])
  const [open, setOpen] = useState<Set<number>>(() => new Set())
  const del = rows.filter((r) => r.kind === 'chg' || r.kind === 'del').length
  const add = rows.filter((r) => r.kind === 'chg' || r.kind === 'add').length

  const half = (r: Row, side: 'l' | 'r'): React.JSX.Element => {
    const segs = side === 'l' ? r.left : r.right
    const n = side === 'l' ? r.ln : r.rn
    const changed = side === 'l' ? r.kind === 'chg' || r.kind === 'del' : r.kind === 'chg' || r.kind === 'add'
    return (
      <div className={cx(styles.half, !segs && styles.hatch, changed && (side === 'l' ? styles.del : styles.add))}>
        <span className={styles.num} aria-hidden="true">
          {n ?? ''}
        </span>
        <span className={styles.mark} aria-hidden="true">
          {changed ? (side === 'l' ? '−' : '+') : ''}
        </span>
        <span className={styles.text}>
          {segs?.map((s, i) => (
            <span key={i} className={s.hl && r.kind === 'chg' ? (side === 'l' ? styles.hlDel : styles.hlAdd) : undefined}>
              {s.text || (segs.length === 1 ? ' ' : '')}
            </span>
          ))}
        </span>
      </div>
    )
  }

  const renderRow = (r: Row, key: React.Key): React.JSX.Element => (
    <div key={key} className={styles.row}>
      {half(r, 'l')}
      {half(r, 'r')}
    </div>
  )

  return (
    <div className={styles.wrap}>
      <div className={styles.head}>
        <div className={styles.headCell}>
          <span className={styles.headTitle}>{leftTitle}</span>
          <span className={styles.delCount}>−{del} 行</span>
        </div>
        <div className={styles.headCell}>
          <span className={styles.headTitle}>{rightTitle}</span>
          <span className={styles.addCount}>+{add} 行</span>
        </div>
      </div>
      <div className={styles.scroll}>
        {!del && !add && <p className={styles.same}>两个版本内容相同</p>}
        {items.map((it, i) =>
          it.kind === 'fold' ? (
            open.has(it.id) ? (
              it.rows.map((r, k) => renderRow(r, `${i}-${k}`))
            ) : (
              <button key={i} type="button" className={styles.fold} onClick={() => setOpen((s) => new Set(s).add(it.id))}>
                展开 {it.rows.length} 行相同的内容
              </button>
            )
          ) : (
            renderRow(it, i)
          )
        )}
      </div>
    </div>
  )
}
