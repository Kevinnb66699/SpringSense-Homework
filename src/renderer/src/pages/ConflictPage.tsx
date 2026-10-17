import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { Spin } from 'antd'
import { PageHeader } from '../components/AppLayout'
import ConflictFileView from '../components/conflict/ConflictFileView'
import ConflictHeader from '../components/conflict/ConflictHeader'
import { IconShieldCheck } from '../components/conflict/icons'
import { conflictIntro, conflictLabels, conflictSubtitle } from '../components/conflict/labels'
import styles from '../components/conflict/conflict.module.css'
import { useConflictResolver } from '../hooks/useConflictResolver'
import { useSettings } from '../store/settings'
import ConflictFileList from '../ui/ConflictFileList'
import { courseCode } from '../ui/courseColors'
import { cx } from '../ui/format'
import { IconAlertTriangle, IconCheck, IconGitMerge, IconSpinner } from '../ui/icons'

// 路由 /conflicts/:courseId（react-router 已对参数做过 URL 解码）
export default function ConflictPage(): React.JSX.Element {
  const { courseId = '' } = useParams()
  // 从一门课的冲突页直接跳到另一门课（如刷新弹层里的「去解决」）时，状态整个重来，不沿用上一门课选中的文件
  return <CourseConflicts key={courseId} courseId={courseId} />
}

function CourseConflicts({ courseId }: { courseId: string }): React.JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  // 完成后回到上一页（工作区或看板）；直接打开本页时回看板
  const goBack = (): void => void (location.key !== 'default' ? navigate(-1) : navigate('/'))
  const c = useConflictResolver(courseId, goBack)
  const login = useSettings((s) => s.view?.github.login ?? null)

  // 有未保存的手动编辑时先确认
  const leave = async (): Promise<void> => {
    if (await c.confirmLeave()) goBack()
  }
  const { state } = c
  const header = (
    <PageHeader
      title={
        <ConflictHeader
          courseId={courseId}
          courseName={c.courseName || undefined}
          subtitle={state?.files.length ? conflictSubtitle(state) : undefined}
          onBack={() => void leave()}
        />
      }
    />
  )

  if (c.loading)
    return (
      <div className={styles.page}>
        {header}
        <div className={styles.center}>
          <Spin />
        </div>
      </div>
    )

  if (!state || !state.files.length)
    return (
      <div className={styles.page}>
        {header}
        <div className={styles.center}>
          <div className={styles.empty} role="status">
            <span className={styles.emptyIcon} aria-hidden="true">
              <IconCheck size={30} strokeWidth={2.2} />
            </span>
            <h2 className={styles.emptyTitle}>没有需要处理的冲突</h2>
            <p className={styles.emptyText}>这门课现在没有冲突的文件，可以回去继续写作业了。</p>
            <button type="button" className={cx(styles.solid, styles.emptyBtn)} onClick={goBack}>
              返回
            </button>
          </div>
        </div>
      </div>
    )

  const labels = conflictLabels(state)
  const intro = conflictIntro(state, courseCode(courseId))
  const total = state.files.length
  const pending = state.files.filter((f) => !f.resolved).length
  const busy = c.busy !== null

  return (
    <div className={styles.page}>
      {header}
      <div className={styles.banner} role="status">
        <IconAlertTriangle size={16} strokeWidth={2} className={styles.bannerIcon} />
        <span className={styles.bannerText}>
          {intro.lead}
          <strong>{intro.strong}</strong>
          {intro.tail}
        </span>
        <span className={styles.pill}>
          已解决 {total - pending} / {total}
        </span>
      </div>

      <div className={styles.cols}>
        <aside className={styles.aside}>
          <ConflictFileList
            files={state.files}
            selected={c.selected}
            onSelect={(p) => void c.select(p)}
            incomingLabel={labels.from}
            incomingVersion={state.kind === 'stash' ? labels.incoming : undefined}
            hunkCounts={c.hunkCounts}
            resolutions={c.resolutions}
            editing={c.editing ? c.selected : null}
            footnote={state.kind === 'stash' ? '你别的未提交改动已经放回去了。' : '其他文件已经自动合并好了，不用管。'}
          />
        </aside>
        {c.selectedFile ? (
          <ConflictFileView
            file={c.selectedFile}
            kind={state.kind}
            source={state.source}
            labels={labels}
            versions={c.versions}
            loading={c.versionsLoading}
            editing={c.editing}
            draft={c.draft}
            hunks={c.hunkCounts[c.selectedFile.path]}
            resolution={c.resolutions[c.selectedFile.path]}
            busy={c.busy}
            mineLetter={(login ?? '我').slice(0, 1).toUpperCase()}
            onDraftChange={c.setDraft}
            onChoose={(choice) => void c.resolve(choice)}
            onStartEdit={c.startEdit}
            onCancelEdit={() => void c.cancelEdit()}
            onSaveEdit={() => void c.saveEdit()}
          />
        ) : (
          <section className={styles.section} />
        )}
      </div>

      <footer className={styles.foot}>
        {state.kind === 'merge' ? (
          <>
            <button type="button" className={styles.abort} disabled={busy} aria-busy={c.busy === 'abort' || undefined} onClick={() => void c.abort()}>
              {c.busy === 'abort' && <IconSpinner size={14} className={styles.spin} />}
              放弃这次合并
            </button>
            <span className={styles.grow} />
          </>
        ) : (
          <span className={styles.safe}>
            <IconShieldCheck size={16} />
            你的改动已经收好了，不会丢。处理完就会放回作业文件夹。
          </span>
        )}
        <span className={cx(styles.footHint, !pending && styles.footHintOk)} role="status">
          {pending ? `还有 ${pending} 个文件待处理` : '都处理好了，可以完成合并'}
        </span>
        <button
          type="button"
          className={cx(styles.solid, styles.finish)}
          disabled={!c.allResolved || busy}
          aria-busy={c.busy === 'complete' || undefined}
          onClick={() => void c.complete()}
        >
          {c.busy === 'complete' ? <IconSpinner size={15} className={styles.spin} /> : <IconGitMerge size={15} strokeWidth={2.2} />}
          完成合并
        </button>
      </footer>
    </div>
  )
}
