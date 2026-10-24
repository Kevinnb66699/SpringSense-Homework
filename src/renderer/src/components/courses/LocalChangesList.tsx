import type { LocalChangedFile } from '@shared/types'
import { formatShortTime } from '../../lib/time'
import { cx } from '../../ui/format'
import { GIT_MARKS } from '../../ui/gitStatus'
import { IconArrowRight, IconSpinner } from '../../ui/icons'
import Btn from './Btn'
import type { LocalChangesView } from './useLocalChanges'
import styles from './LocalChangesList.module.css'

interface Props {
  view: LocalChangesView
  /** 这门课有冲突还没解决：先去解决冲突，才能提交 */
  inConflict?: boolean
  /** 在作业工作区里打开这个文件（只有在作业文件夹里的文件能点） */
  onOpenFile(dir: string, path: string): void
  /** 打开这个作业，在「提交」面板里推送 */
  onGoPush(dir: string): void
  onRetry(): void
}

function FileRow({ file, onOpenFile }: { file: LocalChangedFile; onOpenFile: Props['onOpenFile'] }): React.JSX.Element {
  const mark = GIT_MARKS[file.status]
  const body = (
    <>
      <span className={cx(styles.mark, styles[`mark_${mark.tone}`])} aria-hidden="true">
        {mark.letter}
      </span>
      <span className={cx(styles.path, file.status === 'deleted' && styles.pathDeleted)}>
        {file.oldPath && <span className={styles.pathOld}>{file.oldPath} → </span>}
        {file.path}
      </span>
      <span className={styles.state}>{mark.label}</span>
    </>
  )
  const dir = file.dir
  if (!dir)
    return (
      <div className={styles.row} title="不在作业文件夹里，可以点「打开文件夹」找到它">
        {body}
      </div>
    )
  return (
    <button type="button" className={cx(styles.row, styles.rowLink)} title={`在作业 ${dir} 里打开`} onClick={() => onOpenFile(dir, file.path)}>
      {body}
    </button>
  )
}

/** 读取中 / 读失败（可以重试）。已经有列表时显示在它上面：stale = 下面是上一次读到的 */
function LoadState({ view, onRetry, stale }: { view: LocalChangesView; onRetry(): void; stale: boolean }): React.JSX.Element | null {
  if (view.error)
    return (
      <span className={styles.error} role="alert">
        {stale ? '读不出最新的列表（下面的可能已经过时）' : '读不出列表'}：{view.error}
        <Btn variant="link" size="sm" className={styles.retry} onClick={onRetry}>
          重试
        </Btn>
      </span>
    )
  if (!view.loading) return null
  return (
    <span className={styles.hint} role="status">
      <IconSpinner size={13} className={styles.spin} />
      正在读取…
    </span>
  )
}

/** 课程卡片展开的「查看是哪些」：改了还没提交的文件（点了在作业里打开）、还没推送的提交（去作业里推送） */
export default function LocalChangesList({ view, inConflict, onOpenFile, onGoPush, onRetry }: Props): React.JSX.Element {
  const { data } = view
  if (!data)
    return (
      <div className={styles.box} aria-busy={view.loading || undefined}>
        <LoadState view={view} onRetry={onRetry} stale={false} />
      </div>
    )

  const moreFiles = data.totalFiles - data.files.length
  const moreCommits = data.totalCommits - data.commits.length
  const pushDir = data.pushDir
  return (
    <div className={styles.box} aria-busy={view.loading || undefined}>
      <LoadState view={view} onRetry={onRetry} stale />
      {data.totalFiles > 0 && (
        <section className={styles.section} aria-label="改了还没提交的文件">
          <div className={styles.head}>
            <span className={styles.title}>改了还没提交的文件</span>
            <span className={styles.count}>{data.totalFiles} 个</span>
          </div>
          <div className={styles.list}>
            {data.files.map((f) => (
              <FileRow key={f.path} file={f} onOpenFile={onOpenFile} />
            ))}
          </div>
          {moreFiles > 0 && <span className={styles.more}>还有 {moreFiles} 个</span>}
          <span className={styles.hint}>
            点文件会在作业里打开它。
            {inConflict ? '这门课有冲突还没解决，先点右上角的「去解决」，处理完才能提交。' : '在作业的「提交」里点「提交并推送」，老师才能看到。'}
          </span>
        </section>
      )}
      {data.totalCommits > 0 && (
        <section className={styles.section} aria-label="还没推送的提交">
          <div className={styles.head}>
            <span className={styles.title}>还没推送的提交</span>
            <span className={styles.count}>{data.totalCommits} 次</span>
          </div>
          <div className={styles.list}>
            {data.commits.map((c) => (
              <div key={c.sha} className={styles.row}>
                <span className={styles.sha}>{c.shortSha}</span>
                <span className={styles.path}>{c.subject}</span>
                <span className={styles.state}>{formatShortTime(c.date)}</span>
              </div>
            ))}
          </div>
          {moreCommits > 0 && <span className={styles.more}>还有 {moreCommits} 次</span>}
          <div className={styles.pushRow}>
            <span className={styles.hint}>
              这些提交只在这台电脑上，老师在 GitHub 上还看不到。
              {pushDir ? '到作业的「提交」里点「重试推送」就能上传。' : '这门课里没有作业文件夹，没法在应用里推送：可以点「打开文件夹」，在终端里用 git push 上传。'}
            </span>
            {pushDir && (
              <Btn size="sm" variant="soft" onClick={() => onGoPush(pushDir)}>
                去推送
                <IconArrowRight size={13} />
              </Btn>
            )}
          </div>
        </section>
      )}
      {data.totalFiles === 0 && data.totalCommits === 0 && <span className={styles.hint}>现在没有还没提交或推送的改动了。</span>}
    </div>
  )
}
