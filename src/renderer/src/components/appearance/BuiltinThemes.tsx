import Btn from '../courses/Btn'
import { useBuiltinThemes } from '../../hooks/useBuiltinThemes'
import ThemeCard from './ThemeCard'
import styles from './Themes.module.css'

// 说明文字（一整句写在一行里：JSX 里换行会多出一个空格）
const HINT = '应用自带的几套主题。「套用」把下面「自定义 CSS」编辑器里的 CSS 换成这个主题的（并打开「启用自定义 CSS」），换之前的可以在提示里「撤销」；套用后还能接着在编辑器里改。更多同学分享的主题在「主题工坊」里。'

/** 自定义 CSS 页上面的「内置主题」：每个主题一张卡片（预览、作者、介绍、套用）。数据和操作在 hooks/useBuiltinThemes */
export default function BuiltinThemes(): React.JSX.Element {
  const b = useBuiltinThemes()
  return (
    <section className="appearance-group" data-glass="cards" aria-label="内置主题">
      <h3>内置主题</h3>
      <p className="appearance-hint">{HINT}</p>
      <div className={styles.grid}>
        {b.themes.map(({ theme: t, swatches, active, busy }) => (
          <ThemeCard key={t.id} label={`主题：${t.name}`} name={t.name} author={t.author} description={t.description} swatches={swatches} badge={active ? '使用中' : undefined} active={active}>
            <Btn size="sm" variant={active ? 'default' : 'primary'} loading={busy} disabled={!b.loaded || active} onClick={() => void b.apply(t)}>
              {active ? '已套用' : '套用'}
            </Btn>
          </ThemeCard>
        ))}
      </div>
    </section>
  )
}
