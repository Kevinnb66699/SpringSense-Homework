import { Alert, Button, Empty, Input, Space, Spin, Switch } from 'antd'
import { useCustomCssPanel } from '../../hooks/useCustomCssPanel'
import { cx } from '../../ui/format'
import Reveal from '../plaza/Reveal'
import BuiltinThemes from './BuiltinThemes'
import CssEditor from './CssEditor'
import styles from './CustomCssPanel.module.css'

const COLOR = /^(#|rgba?\(|hsla?\(|oklch\(|oklab\(|lab\(|lch\(|color\()/i

// 说明文字（一整句写在一行里：JSX 里换行会多出一个空格）
const INTRO = '用 CSS 改整个应用的样子：改主题变量最省事（在「主题变量」里点一下就插进编辑器），也可以直接写选择器。打字停下约 0.3 秒后生效，自动保存。只支持 CSS，不能运行脚本；不能引用网上的样式表、字体和图片（http:// 这些地址，免得把界面上的字，比如输入的 Token，带出去），图片请用 data: 地址。'
const ANTD = '按钮、输入框、开关这些 antd 组件不跟主题变量走：改它们的 --ant-* 变量（写在 [class*="css-var-"] { } 里，如 --ant-color-primary），或者直接写选择器。'
const RECOVER_MAC = 'CSS 写坏了、界面看不清了：完全退出应用（⌘Q），按住 ⌥（Option）再打开，一直按到窗口出来，这一次不加载自定义 CSS，回到这里改好或点「恢复默认」。网上找来的 CSS 可能把字弄得看不见，粘贴前先看一眼。'
const RECOVER_OTHER = 'CSS 写坏了、界面看不清了：退出应用，删掉 %APPDATA%\\SpringSense Homework\\custom-theme.css 再打开（按住 ⌥ 跳过只在 macOS 上有）。网上找来的 CSS 可能把字弄得看不见，粘贴前先看一眼。'
const INSERT = '点一下把「变量: 现在的值」插到编辑器的光标处（不在 { } 里时连同 { } 一起插）：随浅色 / 深色变的（大多数颜色）套在 :root[data-theme="light"]（或 dark）里，只改现在这一套；字体、圆角、动画套在 :root 里。都带 !important：配色、强调色、玻璃这些外观设置会把变量直接写在页面上，不加盖不过它们；动画时长不带，系统开了「减少动态效果」时照样是 0。'
const TONE = '液态玻璃后面的壁纸和应用的深浅相反时，导航栏、顶栏、卡片会自动换成另一套文字和底色：要改它们里面的颜色，写在 [data-glass-tone] { } 里（如 [data-glass-tone] { --ss-text: #000 !important; }），底色改 --glass-*-liquid-bg-light / -dark。'

/** 外观壁纸 →「自定义 CSS」：内置主题、编辑器、开关、导入导出、可以改的主题变量（数据和操作在 hooks/useCustomCssPanel） */
export default function CustomCssPanel(): React.JSX.Element {
  const p = useCustomCssPanel()
  return (
    <div className={styles.panel}>
      <BuiltinThemes />
      <section className="appearance-group" data-glass="cards">
        <h3>自定义 CSS</h3>
        <p className="appearance-hint">{INTRO}</p>
        <Reveal open={p.skipped} innerClassName={styles.gapBottom}>
          <Alert
            type="warning"
            showIcon
            title="这次启动时按住了 ⌥，自定义 CSS 没有加载"
            description="改好了点「这次也加载」，或者重新打开应用。"
            action={
              <Button size="small" onClick={p.resume}>
                这次也加载
              </Button>
            }
          />
        </Reveal>
        <div className="appearance-field">
          <div>
            <span>启用自定义 CSS</span>
            <small>关掉后下面的 CSS 还留着，打开马上生效</small>
          </div>
          <div>
            <Switch aria-label="启用自定义 CSS" checked={p.enabled} disabled={!p.loaded} onChange={p.setEnabled} />
          </div>
        </div>
        {!p.loaded ? (
          <div className={styles.loading}>
            <Spin />
          </div>
        ) : (
          <div className={styles.workbench}>
            <div className={styles.editorCol}>
              <div className={cx(styles.editor, !p.enabled && styles.editorOff)} data-enabled={p.enabled}>
                <CssEditor value={p.css} onChange={p.edit} onView={p.onView} />
              </div>
              <Reveal open={!p.enabled} innerClassName={styles.gapTop}>
                <p className={styles.note}>「启用自定义 CSS」关着：上面的 CSS 没有用到界面上。</p>
              </Reveal>
              <Reveal open={!!p.error} innerClassName={styles.gapTop}>
                <Alert type="error" showIcon title={p.errorText} />
              </Reveal>
              <div className={styles.toolbar}>
                <Space wrap>
                  <Button disabled={p.busy} onClick={() => void p.importFile()}>
                    导入 .css
                  </Button>
                  <Button disabled={p.busy} onClick={() => void p.exportFile()}>
                    导出 .css
                  </Button>
                  <Button disabled={p.busy || p.isDefault} onClick={() => void p.reset()}>
                    恢复默认
                  </Button>
                </Space>
                <span className={styles.size} aria-label="大小">
                  {p.size}
                </span>
              </div>
              <p className="appearance-hint">{p.mac ? RECOVER_MAC : RECOVER_OTHER}</p>
              <p className="appearance-hint">{ANTD}</p>
            </div>
            <div className={styles.varsCol}>
              <div className={styles.varsHead}>
                <strong>主题变量</strong>
                <Input allowClear size="small" aria-label="搜索主题变量" placeholder="搜索名字或说明" value={p.query} onChange={(e) => p.setQuery(e.target.value)} />
              </div>
              <p className={styles.varsHint}>{INSERT}</p>
              <p className={styles.varsHint}>{TONE}</p>
              <div className={styles.varList} role="group" aria-label="主题变量">
                {p.groups.map((g) => {
                  const any = g.vars.some((v) => v.shown)
                  return (
                    <div key={g.title} className={cx(styles.fold, !any && styles.folded)}>
                      <div className={styles.foldInner}>
                        <h4 className={styles.groupTitle}>{g.title}</h4>
                        {g.vars.map((v) => {
                          const value = p.values[v.name] ?? ''
                          return (
                            <div key={v.name} className={cx(styles.fold, !v.shown && styles.folded)}>
                              <div className={styles.foldInner}>
                                <button type="button" className={styles.variable} aria-label={`插入 ${v.name}：${v.desc}`} onClick={() => p.insert(v.name)}>
                                  <span className={styles.varTop}>
                                    {COLOR.test(value) && <i className={styles.swatch} style={{ background: value }} aria-hidden="true" />}
                                    <code className={styles.varName}>{v.name}</code>
                                    <code className={styles.varValue} title={value}>
                                      {value}
                                    </code>
                                  </span>
                                  <span className={styles.varDesc}>{v.desc}</span>
                                </button>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
                <Reveal open={p.shownCount === 0}>
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有对上的变量" />
                </Reveal>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
