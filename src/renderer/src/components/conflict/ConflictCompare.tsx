import { useEffect, useMemo, useRef } from 'react'
import { cx } from '../../ui/format'
import { compareRows, splitLines, type CompareRow, type Seg } from './lineDiff'
import type { ConflictLabels } from './labels'
import styles from './conflict.module.css'

function Segs({ segs, hl }: { segs: Seg[]; hl: string }): React.JSX.Element {
  return (
    <>
      {segs.map((s, i) =>
        s.hl ? (
          <span key={i} className={hl}>
            {s.text}
          </span>
        ) : (
          s.text
        )
      )}
    </>
  )
}

interface Props {
  mine: string
  incoming: string
  labels: ConflictLabels
  /** 文件里的冲突块数：和对比出的不同之处一样多时，每处不同就是一处冲突 */
  conflicts?: number
  /** 选了一边之后另一边变淡 */
  dimMine?: boolean
  dimIncoming?: boolean
}

/** 两个完整版本按行对齐、左右并排；不同之处上方一条「冲突 1 / 2」（不同之处比冲突多时是「不同 1 / 3」） */
export default function ConflictCompare({ mine, incoming, labels, conflicts, dimMine, dimIncoming }: Props): React.JSX.Element {
  const { rows, hunks: total } = useMemo(() => compareRows(mine, incoming), [mine, incoming])
  const box = useRef<HTMLDivElement>(null)
  const first = useRef<HTMLDivElement>(null)

  // 第一处不同不在可见范围内时，滚到它上面一点
  useEffect(() => {
    const b = box.current
    const f = first.current
    if (!b || !f) return
    const top = f.getBoundingClientRect().top - b.getBoundingClientRect().top + b.scrollTop
    b.scrollTop = top > b.clientHeight - 80 ? top - 66 : 0
  }, [rows])

  // 两个版本的不同之处也包括只有一边改过、本来能自动合并的地方；数量和冲突块一致时才叫「冲突」
  const isConflict = !!conflicts && conflicts === total
  const desc = (r: Extract<CompareRow, { kind: 'label' }>): string => {
    if (isConflict) return r.atEnd ? labels.bothChangedEnd : labels.bothChanged(Math.max(r.mineLines, r.incomingLines))
    return r.mineLines && r.incomingLines ? '两边这里不一样' : r.mineLines ? labels.onlyMineLines : labels.onlyIncomingLines
  }
  const lCls = cx(styles.cell, dimMine && styles.dim)
  const rCls = cx(styles.cell, dimIncoming && styles.dim)

  return (
    <div ref={box} className={styles.code} role="region" aria-label="两个版本的对比" tabIndex={0}>
      {mine === incoming && <div className={styles.sameNote}>两个版本内容相同</div>}
      {rows.map((r, i) => {
        if (r.kind === 'label')
          return (
            <div key={i} ref={r.index === 1 ? first : undefined} className={styles.hunkLabel}>
              <span className={styles.hunkDot} aria-hidden="true" />
              {isConflict ? '冲突' : '不同'} {r.index} / {r.total} · {desc(r)}
            </div>
          )
        if (r.kind === 'same')
          return (
            <div key={i} className={styles.pair}>
              <div className={lCls}>
                <span className={styles.ln} aria-hidden="true">
                  {r.ln}
                </span>
                <span className={styles.txt}>{r.text || ' '}</span>
              </div>
              <div className={rCls}>
                <span className={styles.ln} aria-hidden="true">
                  {r.rn}
                </span>
                <span className={styles.txt}>{r.text || ' '}</span>
              </div>
            </div>
          )
        return (
          <div key={i} className={styles.pair}>
            <div className={cx(lCls, r.left && styles.lineMine)}>
              <span className={styles.ln} aria-hidden="true">
                {r.ln}
              </span>
              <span className={styles.txt}>{r.left ? <Segs segs={r.left} hl={styles.hlMine} /> : ' '}</span>
            </div>
            <div className={cx(rCls, r.right && styles.lineIncoming)}>
              <span className={styles.ln} aria-hidden="true">
                {r.rn}
              </span>
              <span className={styles.txt}>{r.right ? <Segs segs={r.right} hl={styles.hlIncoming} /> : ' '}</span>
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** 只有一边有内容时：带行号的只读文本 */
export function CodePane({ text, label }: { text: string; label: string }): React.JSX.Element {
  const lines = useMemo(() => splitLines(text), [text])
  return (
    <div className={cx(styles.code, styles.codePad)} role="region" aria-label={label} tabIndex={0}>
      {lines.map((l, i) => (
        <div key={i} className={styles.pair}>
          <span className={styles.ln} aria-hidden="true">
            {i + 1}
          </span>
          <span className={styles.txt}>{l || ' '}</span>
        </div>
      ))}
    </div>
  )
}
