import { highlightParts, inlineParts, keyHit } from '../../guide/search'
import { cx } from '../../ui/format'
import styles from './Guide.module.css'

/** 指南里的一段字：反引号括起来的是键帽；terms（搜索的词）出现的地方标出来 */
export default function InlineText({ text, terms = [] }: { text: string; terms?: string[] }): React.JSX.Element {
  return (
    <>
      {inlineParts(text).map((p, i) =>
        p.key ? (
          <kbd key={i} className={cx(styles.kbd, terms.length > 0 && keyHit(p.text, terms) && styles.kbdHit)}>
            {p.text}
          </kbd>
        ) : (
          highlightParts(p.text, terms).map((h, j) =>
            h.hit ? (
              <mark key={`${i}-${j}`} className={styles.mark}>
                {h.text}
              </mark>
            ) : (
              <span key={`${i}-${j}`}>{h.text}</span>
            )
          )
        )
      )}
    </>
  )
}
