import { useEffect, useState } from 'react'
import { Button, Modal, Popconfirm, Spin } from 'antd'
import type { CommitInfo, FileContent } from '@shared/types'
import { toFileUrl } from '@shared/fileUrl'
import { extOf, formatSize, isImagePath, isMarkdownPath, parentDir } from '../../hooks/fileKind'
import type { VersionKey, VersionState } from '../../hooks/useFileHistory'
import { formatShortTime } from '../../lib/time'
import { courseCode, courseColorVars } from '../../ui/courseColors'
import { cx, splitPath } from '../../ui/format'
import { IconAlertTriangle, IconCheckCircle, IconUndo, IconX } from '../../ui/icons'
import BlobImage from './BlobImage'
import CodeEditor from './CodeEditor'
import IconButton from './IconButton'
import { IconBookOpen, IconHistory, IconInfo } from './icons'
import LineDiff from './LineDiff'
import MarkdownPreview from './MarkdownPreview'
import styles from './FileHistoryModal.module.css'

interface Props {
  courseId: string
  /** 作业文件夹 */
  dir: string
  path: string
  commits: CommitInfo[]
  loading: boolean
  selected: VersionKey
  onSelect(key: VersionKey): void
  /** undefined = 读取中；null = 工作区中没有这个文件 */
  current: FileContent | null | undefined
  /** 当前文件有未提交的改动（含编辑器里未保存的内容），恢复会替换掉它们 */
  uncommitted: boolean
  version: VersionState | null
  restoring: boolean
  /** 返回是否恢复成功 */
  onRestore(): Promise<boolean>
  onClose(): void
  /** 点了 Markdown 里指向仓库里文件的链接（仓库内路径） */
  onOpenFile?(path: string): void
}

/** 图片：棋盘格底 + 标题行（哪个版本、格式、尺寸、大小） */
function ImageFigure({ title, path, data, url, size }: { title: string; path: string; data?: Uint8Array; url?: string; size?: number }): React.JSX.Element {
  const [dims, setDims] = useState<string | null>(null)
  const info = [extOf(path).toUpperCase(), dims, size !== undefined ? formatSize(size) : null].filter(Boolean).join(' · ')
  const onSize = (w: number, h: number): void => setDims(`${w} × ${h}`)
  return (
    <figure className={styles.figure}>
      <figcaption className={styles.caption}>
        <span className={styles.captionTitle}>{title}</span>
        <span className={styles.grow} />
        <span className={styles.captionInfo}>{info}</span>
      </figcaption>
      <div className={styles.checker}>
        {data ? (
          <BlobImage path={path} data={data} className={styles.img} onSize={onSize} />
        ) : url ? (
          <img src={url} alt={path} className={styles.img} onLoad={(e) => onSize(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} />
        ) : (
          <span className={styles.muted}>图片太大，无法在这里显示</span>
        )}
      </div>
    </figure>
  )
}

/** 文件版本历史：左边版本列表，右边「查看内容 / 与当前对比」，底部恢复到此版本。父组件在需要时才渲染它 */
export default function FileHistoryModal(props: Props): React.JSX.Element {
  const { courseId, dir, path, current, version, selected, commits } = props
  const [mode, setMode] = useState<'view' | 'diff'>('view')
  const [done, setDone] = useState(false)
  useEffect(() => setDone(false), [selected])

  const isWorking = selected === 'working'
  const commit = isWorking ? undefined : commits.find((c) => c.sha === selected)
  const label = (c: CommitInfo): string => formatShortTime(c.date)
  const canDiff = !isWorking && !!version?.content && !!current
  const showDiff = mode === 'diff' && canDiff
  const currentUrl = toFileUrl(courseId, path)
  const linkBase = (() => {
    const url = toFileUrl(courseId, parentDir(path))
    return url.endsWith('/') ? url : url + '/'
  })()
  const rel = splitPath(path, dir)
  // 「课程」的标签和提示用这门课的颜色
  const cc = courseColorVars(courseId)
  const courseStyle = { background: cc.tint, color: cc.text }
  const restoreNote =
    current === null
      ? '文件会恢复成这个版本的内容。'
      : props.uncommitted
        ? '当前文件有未提交的改动，恢复后会被这个版本替换（版本历史里找不回）。替换前会在应用数据目录的 backups 文件夹里保留一份备份。'
        : '当前内容会被替换（之后仍可在这里找回）。'

  const heading = isWorking
    ? '当前（未提交）· 这台电脑上的最新内容'
    : commit
      ? `${label(commit)} · ${commit.isMine ? '我的提交' : '课程发布（老师）'}`
      : ''
  const subtitle = isWorking ? '恢复某个历史版本前，可以先在这里看看现在写到哪了' : (commit?.subject ?? '')

  /** 某个版本的内容 */
  const content = (c: FileContent, url?: string, title = ''): React.ReactNode => {
    if (c.kind === 'text') {
      if (isMarkdownPath(path)) return <MarkdownPreview markdown={c.content} linkBase={linkBase} docPath={path} onOpenFile={props.onOpenFile} size="compact" />
      return (
        <div className={styles.code}>
          <CodeEditor path={path} value={c.content} readOnly />
        </div>
      )
    }
    if (isImagePath(path)) return <ImageFigure title={title} path={path} data={c.data} url={url} size={c.size} />
    return <p className={styles.muted}>二进制文件 · {formatSize(c.size)}，无法在这里预览</p>
  }

  const body = (): React.ReactNode => {
    if (isWorking) {
      if (current === undefined) return <Spin className={styles.spin} />
      if (current === null) return <p className={styles.muted}>工作区中没有这个文件（已删除）。在左边选一个版本，可以把它恢复回来。</p>
      return <div className={styles.scroll}>{content(current, currentUrl, '当前（未提交）')}</div>
    }
    if (!version || version.loading) return <Spin className={styles.spin} />
    if (version.error) return <p className={cx(styles.muted, styles.error)}>{version.error}</p>
    if (!version.content) return null
    const vTitle = commit ? `${label(commit)} 的版本` : '所选版本'
    if (showDiff && current) {
      if (version.content.kind === 'text' && current.kind === 'text')
        return <LineDiff left={version.content.content} right={current.content} leftTitle={vTitle} rightTitle={props.uncommitted ? '当前（未提交）' : '当前'} />
      return (
        <div className={styles.pair}>
          <div className={styles.pairSide}>{content(version.content, undefined, vTitle)}</div>
          <div className={styles.pairSide}>{content(current, currentUrl, props.uncommitted ? '当前（未提交）' : '当前')}</div>
        </div>
      )
    }
    return (
      <div className={styles.scroll}>
        {commit && !commit.isMine && (
          <div className={styles.courseNote} style={courseStyle}>
            <IconBookOpen size={14} />
            这是老师发布作业时的原始版本
          </div>
        )}
        {content(version.content, undefined, vTitle)}
      </div>
    )
  }

  const restore = async (): Promise<void> => {
    if (await props.onRestore()) setDone(true)
  }

  return (
    <Modal
      open
      width={980}
      centered
      closable={false}
      footer={null}
      onCancel={props.onClose}
      classNames={{ container: styles.container, body: styles.modalBody }}
      aria-labelledby="ss-fh-title"
    >
      <div className={styles.dialog}>
        <div className={styles.head}>
          <span className={styles.headIcon} aria-hidden="true">
            <IconHistory size={18} />
          </span>
          <div className={styles.headText}>
            <h2 id="ss-fh-title" className={styles.title}>
              版本历史 · <span className={styles.titleName}>{rel.dir + rel.name}</span>
            </h2>
            <span className={styles.sub}>
              {courseCode(courseId)} · {dir} · 共 {commits.length} 个历史版本
            </span>
          </div>
          <IconButton label="关闭版本历史" size={32} onClick={props.onClose}>
            <IconX size={16} />
          </IconButton>
        </div>

        <div className={styles.main}>
          <aside className={styles.list} aria-label="版本列表">
            <span className={styles.listTitle}>版本</span>
            <button
              type="button"
              className={cx(styles.ver, styles.verCurrent, isWorking && styles.verOn)}
              aria-pressed={isWorking}
              onClick={() => props.onSelect('working')}
            >
              <span className={styles.verHead}>
                <span className={styles.verLabel}>{props.uncommitted ? '当前（未提交）' : '当前'}</span>
                <span className={cx(styles.author, styles.authorMe)}>我</span>
              </span>
              <span className={styles.verTitle}>
                {current === null ? '工作区中没有这个文件（已删除）' : props.uncommitted ? '这个文件有还没提交的改动' : '和最近一次提交的内容相同'}
              </span>
              {props.uncommitted && <span className={styles.verMeta}>还没提交，只在这台电脑上</span>}
            </button>
            {props.loading ? (
              <Spin className={styles.spin} />
            ) : !commits.length ? (
              <p className={styles.muted}>这个文件还没有提交记录</p>
            ) : (
              commits.map((c) => (
                <button key={c.sha} type="button" className={cx(styles.ver, selected === c.sha && styles.verOn)} aria-pressed={selected === c.sha} onClick={() => props.onSelect(c.sha)}>
                  <span className={styles.verHead}>
                    <span className={styles.verLabel}>{label(c)}</span>
                    <span className={cx(styles.author, c.isMine && styles.authorMe)} style={c.isMine ? undefined : courseStyle}>{c.isMine ? '我' : '课程'}</span>
                  </span>
                  <span className={cx(styles.verTitle, styles.clamp2)}>{c.subject}</span>
                  <span className={styles.verMeta}>
                    <span className={styles.mono}>{c.shortSha}</span>
                    {c.isMine && !c.pushed && <span className={styles.unpushed} title="只在这台电脑上，老师还看不到">未推送</span>}
                  </span>
                </button>
              ))
            )}
          </aside>

          <section className={styles.content} aria-label="版本内容">
            <div className={styles.contentHead}>
              <div className={styles.contentText}>
                <span className={styles.contentTitle}>{heading}</span>
                <span className={styles.contentSub}>{subtitle}</span>
              </div>
              <div role="tablist" aria-label="显示方式" className={styles.seg}>
                <button type="button" role="tab" aria-selected={!showDiff} className={cx(styles.segBtn, !showDiff && styles.segOn)} onClick={() => setMode('view')}>
                  查看内容
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={showDiff}
                  aria-disabled={!canDiff}
                  title={isWorking ? '当前版本不需要和自己对比' : '和当前的内容并排对比'}
                  className={cx(styles.segBtn, showDiff && styles.segOn, !canDiff && styles.segDisabled)}
                  onClick={() => canDiff && setMode('diff')}
                >
                  与当前对比
                </button>
              </div>
            </div>
            <div className={styles.contentBody}>{body()}</div>
          </section>
        </div>

        <div className={styles.foot}>
          {done && commit ? (
            <>
              <div className={styles.doneText} role="status">
                <IconCheckCircle size={18} className={styles.doneIcon} />
                已恢复到 {label(commit)} 的版本。改动已经放进「提交」面板，检查后再提交。
              </div>
              <Button type="primary" onClick={props.onClose}>
                完成
              </Button>
            </>
          ) : (
            <>
              <div className={styles.hints}>
                <span className={styles.hint}>
                  <IconInfo size={14} className={styles.hintIcon} />
                  {isWorking ? '在左边选一个历史版本，可以查看内容或和当前对比。' : '恢复后会作为未提交的改动出现在「提交」面板，你可以检查后再提交。'}
                </span>
                {!isWorking && props.uncommitted && (
                  <span className={cx(styles.hint, styles.hintWarn)}>
                    <IconAlertTriangle size={14} className={styles.hintIcon} />
                    这个文件现在有未提交的改动，恢复后会被替换。想保留的话，先去提交。
                  </span>
                )}
              </div>
              <Button onClick={props.onClose}>关闭</Button>
              <Popconfirm
                title="把文件恢复到这个版本？"
                description={<div className={styles.confirm}>{restoreNote}</div>}
                okText="恢复"
                cancelText="取消"
                onConfirm={() => void restore()}
                disabled={isWorking || !version?.content}
              >
                <Button type="primary" icon={<IconUndo size={15} />} loading={props.restoring} disabled={isWorking || !version?.content}>
                  恢复到此版本
                </Button>
              </Popconfirm>
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
