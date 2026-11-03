import type { CourseStatus } from '@shared/types'
import { parseRepoUrl } from '@shared/githubUrl'
import { formatShortTime } from '../../lib/time'
import { CourseTag } from '../../ui'
import { cx } from '../../ui/format'
import { IconAlertTriangle, IconArrowRight, IconCheckCircle, IconChevronDown, IconFolder, IconRefresh, IconSpinner, IconXCircle } from '../../ui/icons'
import Btn from './Btn'
import { repoWebUrl, shortPath } from './paths'
import { IconEdit, IconTrash } from './icons'
import styles from './CourseCard.module.css'

interface Props {
  status: CourseStatus
  syncing: boolean
  restoring: boolean
  onSync(): void
  onRestoreStash(): void
  onReveal(): void
  onEdit(): void
  onRemove(): void
  onResolveConflict(): void
  onShowError(): void
  /** 在浏览器里打开仓库页面 */
  onOpenUrl(url: string): void
  /** 「查看是哪些」展开着 */
  localOpen: boolean
  onToggleLocal(): void
  /** 展开后显示的列表（是哪些文件没提交、哪些提交没推送） */
  localDetails?: React.ReactNode
}

/** 卡片右上角：同步状态 */
function SyncStatus({ status, syncing, onSync, onResolveConflict, onShowError }: Pick<Props, 'status' | 'syncing' | 'onSync' | 'onResolveConflict' | 'onShowError'>): React.JSX.Element | null {
  const { state } = status
  if (state.kind === 'busy' && state.phase === 'clone') {
    const pct = state.percent
    return (
      <div className={styles.download} role="status">
        <div className={styles.downloadText}>
          <span className={styles.downloadPct}>{pct === undefined ? '首次下载中…' : `首次下载中 ${pct}%`}</span>
          <span className={styles.downloadDetail}>{state.message.replace(/\s*\d+%$/, '')}</span>
        </div>
        <div className={styles.bar} role="progressbar" aria-valuenow={pct ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label="下载进度">
          <div className={styles.barFill} style={{ width: `${pct ?? 4}%` }} />
        </div>
      </div>
    )
  }
  if (state.kind === 'busy' || syncing) {
    return (
      <span key="busy" className={cx(styles.status, styles.statusBusy)} role="status">
        <IconSpinner size={15} className={styles.spin} />
        {state.kind === 'busy' ? state.message : '正在同步…'}
        {state.kind === 'busy' && state.percent !== undefined && !/%$/.test(state.message) && ` ${state.percent}%`}
      </span>
    )
  }
  switch (state.kind) {
    case 'conflict': {
      const left = state.conflict.files.filter((f) => !f.resolved).length || state.conflict.files.length
      return (
        <>
          <span className={styles.conflictPill}>
            <IconAlertTriangle size={14} className={styles.warnIcon} />
            有冲突 · {left} 个文件
          </span>
          <button type="button" className={styles.resolve} onClick={onResolveConflict}>
            去解决
            <IconArrowRight size={14} />
          </button>
        </>
      )
    }
    case 'error':
      return (
        <>
          <span className={cx(styles.status, styles.statusError)} title={state.message}>
            <IconXCircle size={16} className={styles.errorIcon} />
            <span className={styles.ellipsis}>同步失败：{state.message}</span>
          </span>
          <Btn size="sm" variant="dangerText" className={styles.retry} onClick={onSync}>
            重试
          </Btn>
          {state.detail && (
            <button type="button" className={styles.detail} onClick={onShowError}>
              查看详情
            </button>
          )}
        </>
      )
    case 'not_cloned':
      return (
        <span key="not_cloned" className={cx(styles.status, styles.statusWarn)}>
          <IconAlertTriangle size={15} className={styles.warnIcon} />
          {state.moved ? '找不到本地文件夹' : '尚未下载到本地'}
        </span>
      )
    case 'ok': {
      // 定时刷新怕打扰你、先没合并的：课程库的新作业，作业库里老师推上来的评语等（刷新时合并）
      const waiting = [
        ...(status.behindUpstream > 0 ? [`课程库有 ${status.behindUpstream} 个`] : []),
        ...(status.behindOrigin > 0 ? [`作业库有 ${status.behindOrigin} 个`] : [])
      ]
      if (waiting.length)
        return (
          <span
            key="behind"
            className={cx(styles.status, styles.statusBehind)}
            title={status.behindOrigin > 0 ? '作业库里有新的提交（比如老师的评语），刷新时合并' : undefined}
          >
            <span className={styles.dot} aria-hidden="true" />
            {waiting.join('、')}新提交
          </span>
        )
      return (
        <span key="ok" className={cx(styles.status, styles.statusOk)}>
          <IconCheckCircle size={16} className={styles.okIcon} />
          {status.lastSyncAt ? `已同步 · ${formatShortTime(status.lastSyncAt)}` : '已下载到本地'}
        </span>
      )
    }
  }
  return null
}

export default function CourseCard({
  status,
  syncing,
  restoring,
  onSync,
  onRestoreStash,
  onReveal,
  onEdit,
  onRemove,
  onResolveConflict,
  onShowError,
  onOpenUrl,
  localOpen,
  onToggleLocal,
  localDetails
}: Props): React.JSX.Element {
  const { course, state } = status
  const cloning = state.kind === 'busy' && state.phase === 'clone'
  const busy = syncing || state.kind === 'busy'
  const notCloned = state.kind === 'not_cloned'
  // 冲突时先去解决冲突；同步中会临时暂存，不提供恢复
  const canRestore = status.stashPending && !busy && (state.kind === 'ok' || state.kind === 'error')

  // 只说学生自己的：合并进来、还没推送的老师的提交不算（老师那边本来就有）
  const local: string[] = []
  if (status.dirtyFiles > 0) local.push(`${status.dirtyFiles} 个文件改了还没提交`)
  if (status.myUnpushedCommits > 0) local.push(`${status.myUnpushedCommits} 次提交还没推送到 GitHub，老师还看不到`)
  const showLocal = local.length > 0 && !cloning && !notCloned
  const info = cloning
    ? '下载完会自动找出这门课的作业'
    : notCloned
      ? state.moved
        ? '文件夹可能被移动或删除了。移动过的话，点「编辑」→「换成已有文件夹…」重新选它'
        : '点「立即同步」重新下载到本地'
      : local.length > 0
        ? `有 ${local.join('；')}`
        : '没有还没提交的改动'

  const syncBlocked = state.kind === 'conflict' || cloning
  const syncTitle =
    state.kind === 'conflict' ? '先解决冲突，才能继续同步' : cloning ? '正在下载，完成后会自动同步' : '从作业库和课程库拉取最新内容'
  const behind = state.kind === 'ok' && (status.behindUpstream > 0 || status.behindOrigin > 0) && !busy

  const originWeb = repoWebUrl(course.originUrl)
  const upstreamWeb = repoWebUrl(course.upstreamUrl)
  const upstreamParsed = course.upstreamUrl ? parseRepoUrl(course.upstreamUrl) : null

  return (
    <article className={styles.card} aria-label={course.name}>
      <div className={styles.head}>
        <CourseTag courseId={course.id} courseName={course.name} className={styles.tag} />
        <div className={styles.titles}>
          <h2 className={styles.name}>{course.name}</h2>
          {course.name !== course.repo && <span className={styles.repo}>{course.repo}</span>}
        </div>
        <span className={styles.grow} />
        <div className={styles.state}>
          <SyncStatus status={status} syncing={syncing} onSync={onSync} onResolveConflict={onResolveConflict} onShowError={onShowError} />
        </div>
      </div>

      <div className={styles.links}>
        <div className={styles.col}>
          <span className={styles.label}>
            我的作业库<span className={styles.proto}>{course.protocol === 'https' ? 'HTTPS' : 'SSH'}</span>
          </span>
          <a
            href={originWeb ?? undefined}
            className={styles.url}
            title={course.originUrl}
            onClick={(e) => {
              e.preventDefault()
              if (originWeb) onOpenUrl(originWeb)
            }}
          >
            {course.originUrl}
          </a>
        </div>
        <div className={styles.col}>
          <span className={styles.label}>
            课程库
            {course.upstreamUrl && course.upstreamSource && (
              <span className={cx(styles.source, course.upstreamSource !== 'manual' && styles.sourceAuto)}>
                {course.upstreamSource === 'auto' ? '自动识别（fork 来源）' : course.upstreamSource === 'same-name' ? '自动识别（同名课程库）' : '手动填写'}
              </span>
            )}
          </span>
          {course.upstreamUrl ? (
            <a
              href={upstreamWeb ?? undefined}
              className={styles.url}
              title={course.upstreamUrl}
              onClick={(e) => {
                e.preventDefault()
                if (upstreamWeb) onOpenUrl(upstreamWeb)
              }}
            >
              {upstreamParsed ? `${upstreamParsed.owner}/${upstreamParsed.repo}` : course.upstreamUrl}
            </a>
          ) : (
            <span className={styles.missing}>未设置，拿不到老师发布的作业（点「编辑」填写）</span>
          )}
        </div>
        <div className={styles.col}>
          <span className={styles.label}>
            本地位置
            {course.reused && <span className={styles.source}>你的仓库</span>}
          </span>
          <button type="button" className={styles.path} title={`${course.localPath} · 点击在 Finder 中打开`} disabled={notCloned} onClick={onReveal}>
            <IconFolder size={13} />
            <span className={styles.ellipsis}>{shortPath(course.localPath)}</span>
          </button>
        </div>
      </div>

      <div className={styles.foot}>
        <span className={cx(styles.info, showLocal && styles.infoStrong)}>
          {info}
          {status.stashPending && !cloning && (
            <>
              ；还有被自动暂存、尚未恢复的修改
              {canRestore && (
                <Btn variant="link" size="sm" className={styles.restore} loading={restoring} onClick={onRestoreStash}>
                  恢复暂存的修改
                </Btn>
              )}
            </>
          )}
          {showLocal && (
            <button type="button" className={styles.toggle} aria-expanded={localOpen} onClick={onToggleLocal}>
              {localOpen ? '收起' : '查看是哪些'}
              <IconChevronDown size={13} className={cx(styles.chevron, localOpen && styles.chevronOpen)} />
            </button>
          )}
        </span>
        <div className={styles.actions}>
          <Btn
            size="sm"
            variant={behind ? 'soft' : 'default'}
            className={cx(!behind && styles.quiet)}
            icon={<IconRefresh size={13} strokeWidth={2.2} />}
            loading={busy && !cloning}
            disabled={syncBlocked}
            title={syncTitle}
            onClick={onSync}
          >
            立即同步
          </Btn>
          <Btn size="sm" className={styles.quiet} icon={<IconFolder size={13} className={styles.actIcon} />} disabled={notCloned} onClick={onReveal}>
            打开文件夹
          </Btn>
          <Btn size="sm" className={styles.quiet} icon={<IconEdit size={13} className={styles.actIcon} />} disabled={busy} onClick={onEdit}>
            编辑
          </Btn>
          <Btn size="sm" className={cx(styles.quiet, styles.remove)} icon={<IconTrash size={13} />} disabled={busy} onClick={onRemove}>
            移除
          </Btn>
        </div>
      </div>
      {showLocal && localOpen && localDetails}
    </article>
  )
}
