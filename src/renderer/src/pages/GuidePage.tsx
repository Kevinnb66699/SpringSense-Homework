import { Input } from 'antd'
import Btn from '../components/courses/Btn'
import { IconCompass, IconSearch } from '../components/guide/icons'
import InlineText from '../components/guide/InlineText'
import { moduleAnchor, useGuidePage } from '../hooks/useGuidePage'
import { cx } from '../ui/format'
import styles from '../components/guide/GuidePage.module.css'

/** 收起 / 展开（搜索时没对上的部分）：高度和透明度一起过渡，收起后不能点、读屏不读 */
function Fold({ open, children }: { open: boolean; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className={cx(styles.fold, !open && styles.folded)} inert={!open} aria-hidden={open ? undefined : true}>
      <div className={styles.foldInner}>{children}</div>
    </div>
  )
}

/** 完整的使用指南（/guide，不在导航栏里，从顶栏「?」进来）：按模块分，可以搜索；最下面是快捷键表 */
export default function GuidePage(): React.JSX.Element {
  const g = useGuidePage()
  const { terms } = g.result
  return (
    <div ref={g.pageRef} className={styles.page}>
      {/* 左边一栏（滚动时留在原处）：搜索、目录、重新看引导；右边一个模块一张卡片 */}
      <aside className={styles.side}>
        <Input
          allowClear
          prefix={<IconSearch size={15} className={styles.searchIcon} />}
          aria-label="搜索使用指南"
          placeholder="搜功能或按键，如 ⌘F"
          value={g.query}
          onChange={(e) => g.setQuery(e.target.value)}
        />
        <span className={styles.found} role="status">
          {g.searching ? (g.result.count ? `找到 ${g.result.count} 条` : '没有找到') : `${g.sectionCount} 个功能 · ${g.shortcuts.length} 个快捷键`}
        </span>
        <nav className={styles.toc} aria-label="使用指南目录">
          {g.modules.map((m) => (
            <button
              key={m.id}
              type="button"
              className={cx(styles.tocItem, g.searching && !g.result.modules.has(m.id) && styles.tocDim)}
              onClick={() => g.scrollTo(m.id)}
            >
              {m.title}
            </button>
          ))}
          <button type="button" className={cx(styles.tocItem, g.searching && !g.result.shortcuts.size && styles.tocDim)} onClick={() => g.scrollTo('shortcuts')}>
            快捷键
          </button>
        </nav>
        <Btn icon={<IconCompass size={15} />} className={styles.restart} onClick={g.restartTour}>
          重新看一遍引导
        </Btn>
      </aside>

      <div className={styles.modules}>
        {g.modules.map((m) => (
          <Fold key={m.id} open={!g.searching || g.result.modules.has(m.id)}>
            <section id={moduleAnchor(m.id)} className={styles.module} data-glass="cards" aria-labelledby={`${moduleAnchor(m.id)}-title`}>
              <h2 id={`${moduleAnchor(m.id)}-title`} className={styles.moduleTitle}>
                <InlineText text={m.title} terms={terms} />
              </h2>
              <p className={styles.summary}>{m.summary}</p>
              {m.sections.map((s) => (
                <Fold key={s.id} open={!g.searching || g.result.sections.has(s.id)}>
                  <div id={moduleAnchor(s.id)} className={styles.section} data-guide-section={s.id}>
                    <h3 className={styles.sectionTitle}>
                      <InlineText text={s.title} terms={terms} />
                    </h3>
                    {s.body.map((p) => (
                      <p key={p} className={styles.para}>
                        <InlineText text={p} terms={terms} />
                      </p>
                    ))}
                  </div>
                </Fold>
              ))}
            </section>
          </Fold>
        ))}

        <Fold open={!g.searching || g.result.shortcuts.size > 0}>
          <section id={moduleAnchor('shortcuts')} className={styles.module} data-glass="cards" aria-labelledby="guide-shortcuts-title">
            <h2 id="guide-shortcuts-title" className={styles.moduleTitle}>
              快捷键
            </h2>
            <p className={styles.summary}>Windows 上把 ⌘ 换成 Ctrl。</p>
            <div role="table" aria-label="快捷键" className={styles.keys}>
              <div role="row" className={cx(styles.keyRow, styles.keyHead)}>
                <span role="columnheader">按键</span>
                <span role="columnheader">作用</span>
                <span role="columnheader">在哪里</span>
              </div>
              {g.shortcuts.map((s, i) => (
                <Fold key={s.keys + s.where + s.action} open={!g.searching || g.result.shortcuts.has(i)}>
                  <div role="row" className={styles.keyRow}>
                    <span role="cell" className={styles.keyCell}>
                      <InlineText text={s.keys} terms={terms} />
                    </span>
                    <span role="cell">
                      <InlineText text={s.action} terms={terms} />
                    </span>
                    <span role="cell" className={styles.keyWhere}>
                      <InlineText text={s.where} terms={terms} />
                    </span>
                  </div>
                </Fold>
              ))}
            </div>
          </section>
        </Fold>

        <Fold open={g.searching && g.result.count === 0}>
          <div className={styles.empty}>
            <span className={styles.emptyTitle}>没有找到「{g.missed}」</span>
            <span className={styles.emptyText}>换个说法试试，比如「提交」「公式」「撤销」，或者按键「⌘Z」。</span>
          </div>
        </Fold>
      </div>
    </div>
  )
}
