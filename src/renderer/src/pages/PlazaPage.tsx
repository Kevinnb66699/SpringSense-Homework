import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { canDeleteComment, withdrawsObjection } from '@shared/plaza'
import { courseCode } from '../ui/courseColors'
import { cx, formatShortTime } from '../ui/format'
import { IconAlertTriangle, IconKey, IconRefresh } from '../ui/icons'
import { useNow } from '../ui/useNow'
import Btn from '../components/courses/Btn'
import PlazaDetail from '../components/plaza/PlazaDetail'
import PlazaFieldsModal from '../components/plaza/PlazaFieldsModal'
import PlazaItemRow from '../components/plaza/PlazaItemRow'
import { PlazaClosed, PlazaEmpty, PlazaListSkeleton, PlazaLoadError, PlazaNoSelection } from '../components/plaza/PlazaStates'
import PlazaToolbar from '../components/plaza/PlazaToolbar'
import Reveal from '../components/plaza/Reveal'
import { useClosingModal } from '../hooks/useClosingModal'
import { usePlazaActions } from '../hooks/usePlazaActions'
import { usePlazaPage } from '../hooks/usePlazaPage'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import styles from '../components/plaza/Plaza.module.css'

/** 作业广场：科目筛选、左边大家发布的作业、右边选中的那条（详情、拉取、讨论、异议） */
export default function PlazaPage(): React.JSX.Element {
  const navigate = useNavigate()
  const fb = useFeedback()
  const now = useNow()
  const page = usePlazaPage()
  const act = usePlazaActions()
  // 提出异议 / 修改的弹窗（关的时候放完动画再拿掉）
  const [form, setForm] = useState<'objection' | 'edit' | null>(null)
  const modal = useClosingModal(!!form && !!page.item, { mode: form ?? 'objection', item: page.item })
  const { list, item, detail } = page
  const viewer = detail?.data?.viewer ?? list?.viewer ?? null
  const openExternal = (url: string): void => void api.app.openExternal(url).catch((err) => fb.error(err, '打开链接失败'))

  const body = (): React.ReactNode => {
    if (!list) return page.error ? <PlazaLoadError message={page.error} loading={page.loading} onRetry={() => page.refresh()} /> : <PlazaListSkeleton />
    if (list.state === 'closed') return <PlazaClosed repo={list.repo} loading={page.loading} onRetry={() => page.refresh()} />
    return (
      <div className={styles.splitWrap}>
        <div className={styles.split} data-detail={page.selected ? '' : undefined}>
          {/* 换了科目：整个列表淡入（同换页面） */}
          <section key={page.course ?? ''} className={cx(styles.listPane, styles.fadeIn)} aria-label="作业广场的作业">
            {page.rows.length === 0 ? (
              <PlazaEmpty course={page.course && courseCode(page.course)} />
            ) : (
              page.rows.map(({ item: i, leaving }) => (
                // 不在了的（刚删掉的、别处删掉的、刷新后没了的）：收起、淡出后再拿掉
                <Reveal key={i.number} open={!leaving} onExited={() => page.leave(i.number)}>
                  <PlazaItemRow
                    item={i}
                    now={now}
                    selected={i.number === page.selected}
                    pulled={page.pulled.has(i.number)}
                    courseName={page.courseName(i.course)}
                    onOpen={() => page.select(i.number)}
                  />
                </Reveal>
              ))
            )}
          </section>
          <section className={styles.detailPane} aria-label="作业详情">
            {item && viewer && !page.removed.includes(item.number) ? (
              <PlazaDetail
                key={item.number}
                item={item}
                comments={detail?.data?.comments ?? null}
                loading={!!detail?.loading}
                error={detail?.error ?? null}
                stale={detail?.data?.stale ?? null}
                viewer={viewer}
                canModerate={!!detail?.data?.canModerate}
                pulled={page.pulled.has(item.number)}
                courseName={page.courseName(item.course)}
                now={now}
                busy={{
                  pull: act.busy(`pull:${item.number}`),
                  comment: act.busy(`comment:${item.number}`),
                  close: act.busy(`close:${item.number}`),
                  deciding: (id) => act.busy(`decide:${id}`),
                  deletingComment: (id) => act.busy(`delete-comment:${id}`)
                }}
                onPull={() => void act.pull(item)}
                onComment={(text) => act.comment(item.number, text)}
                onObject={() => setForm('objection')}
                onEdit={() => setForm('edit')}
                onClose={() => void act.close(item).then((ok) => ok && page.select(null))}
                onDecide={(id, approve, seen) => void act.decide(item.number, id, approve, seen)}
                canDeleteComment={(c) => canDeleteComment(viewer, c)}
                withdraws={(c) => withdrawsObjection(viewer, c)}
                onDeleteComment={(c) => void act.deleteComment(item.number, c, viewer, detail?.data?.comments ?? [])}
                onRetry={() => void page.refresh()}
                onOpenGithub={() => openExternal(item.url)}
                onGoSettings={() => navigate('/settings')}
                onBack={() => page.select(null)}
              />
            ) : page.selected && detail?.error && !detail.data ? (
              <PlazaLoadError message={detail.error} loading={detail.loading} onRetry={() => page.refresh()} />
            ) : page.selected && !page.removed.includes(page.selected) ? (
              <PlazaListSkeleton />
            ) : (
              <PlazaNoSelection />
            )}
          </section>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.page}>
      <PlazaToolbar
        courses={page.subjects}
        selected={page.course}
        counts={list?.state === 'ok' ? page.counts : null}
        onSelect={page.setCourse}
        onOpenRepo={list ? () => openExternal(list.repoUrl) : undefined}
      />
      <Reveal open={!!list && list.state === 'ok' && !!list.viewer.writeHint} innerClassName={styles.gapTop}>
        <div className={styles.notice} role="note">
          <span className={styles.noticeIcon}>
            <IconKey size={15} />
          </span>
          <span>{list?.viewer.writeHint}</span>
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
          <Btn size="sm" icon={<IconRefresh size={13} />} loading={page.loading} onClick={() => page.refresh()}>
            重试
          </Btn>
        </div>
      </Reveal>
      {body()}
      {modal.mounted && modal.value.item && (
        <PlazaFieldsModal
          key={`${modal.value.mode}:${modal.value.item.number}`}
          open={!!form}
          mode={modal.value.mode}
          current={modal.value.item}
          saving={act.busy(`${modal.value.mode === 'objection' ? 'object' : 'edit'}:${modal.value.item.number}`)}
          onCancel={() => setForm(null)}
          afterClose={modal.afterClose}
          onOk={(fields, reason, seen) => {
            const n = modal.value.item!.number
            void (modal.value.mode === 'objection' ? act.object(n, fields, reason, seen) : act.edit(n, fields)).then((ok) => ok && setForm(null))
          }}
        />
      )}
    </div>
  )
}
