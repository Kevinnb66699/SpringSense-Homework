import { useNavigate } from 'react-router-dom'
import Btn from '../courses/Btn'
import Reveal from '../plaza/Reveal'
import { useClosingModal } from '../../hooks/useClosingModal'
import { useThemeWorkshop } from '../../hooks/useThemeWorkshop'
import { TRIAL_SECONDS } from '../../store/customCss'
import { cx, formatShortTime } from '../../ui/format'
import { IconAlertTriangle, IconCloudOff, IconExternal, IconKey, IconPicture, IconRefresh, IconUpload } from '../../ui/icons'
import { useNow } from '../../ui/useNow'
import ThemeCard, { CardMotion, IconThumbsUp } from './ThemeCard'
import ThemeFormModal from './ThemeFormModal'
import styles from './Themes.module.css'

// 说明文字（一整句写在一行里：JSX 里换行会多出一个空格）
const INTRO = `同学们分享的自定义 CSS 主题。「套用」把「自定义 CSS」里的 CSS 换成这个主题的，先试用 ${TRIAL_SECONDS} 秒：点「保留」才留下，不点就自动撤销（主题把界面弄得点不了时也能退回来）；保留后还能接着改。觉得好看就点 👍。「发布我的 CSS」把你现在的自定义 CSS 分享出去。主题工坊是一个公开的 GitHub 仓库：浏览和套用不需要 Token，发布和点 👍 要在设置里连接 GitHub Token；顶栏的「刷新」也会重新读主题工坊。`

function Placeholder({ icon, title, text, action }: { icon: React.ReactNode; title: string; text: string; action?: { label: string; loading: boolean; onClick(): void } }): React.JSX.Element {
  return (
    <div className={styles.placeholder} role="status">
      <span className={styles.placeholderIcon}>{icon}</span>
      <span className={styles.placeholderTitle}>{title}</span>
      <span className={styles.placeholderText}>{text}</span>
      {action && (
        <Btn size="sm" className={styles.placeholderBtn} icon={<IconRefresh size={13} />} loading={action.loading} onClick={action.onClick}>
          {action.label}
        </Btn>
      )}
    </div>
  )
}

/** 外观壁纸 →「主题工坊」：大家分享的主题（卡片：预览、作者、介绍、👍、套用；自己的和管理员能更新、删除），发布自己的 CSS。数据和操作在 hooks/useThemeWorkshop */
export default function ThemeWorkshop(): React.JSX.Element {
  const navigate = useNavigate()
  const now = useNow()
  const w = useThemeWorkshop()
  const { list, viewer } = w
  const modal = useClosingModal(!!w.form, w.form)
  const ok = list?.state === 'ok'

  const body = (): React.ReactNode => {
    if (!list) {
      if (w.error) return <Placeholder icon={<IconAlertTriangle size={22} strokeWidth={1.9} />} title="主题工坊读不出来" text={w.error} action={{ label: '重试', loading: w.loading, onClick: w.retry }} />
      return (
        <div className={styles.skeletons} aria-busy="true" aria-label="正在读主题工坊">
          {[0, 1, 2].map((i) => (
            <div key={i} className={styles.skeleton} />
          ))}
        </div>
      )
    }
    if (list.state === 'closed')
      return (
        <Placeholder
          icon={<IconCloudOff size={22} strokeWidth={1.9} />}
          title="主题工坊还没开放"
          text={`管理员还没建好主题工坊（GitHub 仓库 ${list.repo}）。开放以后，这里会列出同学们分享的主题，可以一键套用、点 👍。内置主题在「自定义 CSS」里。`}
          action={{ label: '再看看', loading: w.loading, onClick: w.retry }}
        />
      )
    if (!w.rows.length)
      return <Placeholder icon={<IconPicture size={22} strokeWidth={1.9} />} title="主题工坊里还没有主题" text="在「自定义 CSS」里写好（或改好一个内置主题）后，点上面的「发布我的 CSS」分享给大家。" />
    return (
      <div className={styles.grid} role="group" aria-label="主题工坊的主题">
        {w.rows.map(({ item: t, leaving }) => (
          <CardMotion key={t.number} leaving={leaving} onExited={() => w.leave(t.number)}>
            <ThemeCard
              label={`主题：${t.name}`}
              name={t.name}
              author={t.author}
              description={t.description}
              swatches={w.swatches(t.preview)}
              when={`更新于 ${formatShortTime(t.updatedAt, now)}`}
              warning={t.cssError ? `不能套用：${t.cssError}` : null}
            >
              <Btn size="sm" variant="primary" loading={w.busy(`apply:${t.number}`)} disabled={!!t.cssError} onClick={() => void w.apply(t)}>
                套用
              </Btn>
              <Btn
                size="sm"
                className={styles.like}
                aria-pressed={t.liked}
                aria-label={`${t.liked ? '取消 👍' : '点 👍'}（${t.likes}）`}
                title={viewer?.canWrite ? (t.liked ? '取消 👍' : '点 👍') : (viewer?.writeHint ?? undefined)}
                icon={<IconThumbsUp size={13} />}
                loading={w.busy(`like:${t.number}`)}
                disabled={!viewer?.canWrite}
                onClick={() => void w.like(t)}
              >
                <span key={t.likes} className={styles.count}>
                  {t.likes}
                </span>
              </Btn>
              <span className={styles.spacer} />
              {w.canEdit(t) && (
                <>
                  <Btn size="sm" variant="link" onClick={() => w.openEdit(t)}>
                    更新
                  </Btn>
                  <Btn size="sm" variant="link" className={styles.remove} loading={w.busy(`close:${t.number}`)} onClick={() => void w.remove(t)}>
                    删除
                  </Btn>
                </>
              )}
              <Btn size="sm" variant="link" aria-label={`在 GitHub 上打开「${t.name}」`} title="在 GitHub 上打开" icon={<IconExternal size={13} />} onClick={() => w.openItem(t)} />
            </ThemeCard>
          </CardMotion>
        ))}
      </div>
    )
  }

  return (
    <div className={styles.panel}>
      <section className="appearance-group" data-glass="cards" aria-label="主题工坊">
        <div className={styles.head}>
          <h3>主题工坊</h3>
          <div className={styles.headActions}>
            {list && (
              <Btn size="sm" variant="link" icon={<IconExternal size={13} />} onClick={w.openRepo}>
                在 GitHub 上看
              </Btn>
            )}
            <Btn
              size="sm"
              variant="primary"
              icon={<IconUpload size={13} />}
              disabled={!ok || !viewer?.canWrite}
              title={!ok ? undefined : !viewer?.canWrite ? (viewer?.writeHint ?? undefined) : undefined}
              onClick={w.openPublish}
            >
              发布我的 CSS
            </Btn>
          </div>
        </div>
        <p className={cx('appearance-hint', styles.hint)}>{INTRO}</p>
        <Reveal open={ok && !!viewer?.writeHint} innerClassName={styles.gapTop}>
          <div className={styles.notice} role="note">
            <span className={styles.noticeIcon}>
              <IconKey size={15} />
            </span>
            <span>{viewer?.writeHint}</span>
            <Btn size="sm" onClick={() => navigate('/settings')}>
              去设置
            </Btn>
          </div>
        </Reveal>
        <Reveal open={!!list?.stale} innerClassName={styles.gapTop}>
          <div className={cx(styles.notice, styles.noticeWarn)} role="status">
            <span className={styles.noticeIcon}>
              <IconAlertTriangle size={15} />
            </span>
            <span>
              没读到最新的：{list?.stale}
              {list?.fetchedAt ? `。下面是 ${formatShortTime(list.fetchedAt, now)} 读到的。` : ''}
            </span>
            <Btn size="sm" icon={<IconRefresh size={13} />} loading={w.loading} onClick={w.retry}>
              重试
            </Btn>
          </div>
        </Reveal>
        {body()}
      </section>
      {modal.mounted && modal.value && (
        <ThemeFormModal
          key={modal.value.mode === 'edit' ? `edit:${modal.value.item.number}` : 'publish'}
          open={!!w.form}
          mode={modal.value.mode}
          current={modal.value.mode === 'edit' ? modal.value.item : undefined}
          own={modal.value.mode === 'edit' && !!viewer?.login && viewer.login.toLowerCase() === modal.value.item.author.toLowerCase()}
          mine={w.mine}
          saving={w.busy(modal.value.mode === 'edit' ? `edit:${modal.value.item.number}` : 'publish')}
          onCancel={w.closeForm}
          afterClose={modal.afterClose}
          onOk={(fields, replaceCss) => void w.submit(modal.value!, fields, replaceCss)}
        />
      )}
    </div>
  )
}
