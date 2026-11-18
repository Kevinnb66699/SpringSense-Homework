import { Button, Modal, Spin } from 'antd'
import { baseName, formatSize, isMarkdownPath } from '../../hooks/fileKind'
import { CLASSMATE_COLUMNS, classmateSizeLimit, type ClassmateViewer } from '../../hooks/useClassmateViewer'
import type { AssignmentClassmates } from '../../store/classmates'
import { courseCode } from '../../ui/courseColors'
import { cx, formatShortTime } from '../../ui/format'
import { IconAlertTriangle, IconExternal, IconKey, IconMaximize, IconMinimize, IconRefresh, IconUsers, IconX } from '../../ui/icons'
import CodeEditor from '../workspace/CodeEditor'
import FilePreview from '../workspace/FilePreview'
import IconButton from '../workspace/IconButton'
import { IconInfo } from '../workspace/icons'
import MarkdownPreview from '../workspace/MarkdownPreview'
import ResizeHandle from '../workspace/ResizeHandle'
import HelpHint from '../guide/HelpHint'
import styles from './ClassmatesModal.module.css'

interface Props {
  courseId: string
  /** 作业文件夹 */
  dir: string
  /** 作业标题 */
  title: string
  info: AssignmentClassmates
  /** 正在手动重新查询 */
  refreshing: boolean
  viewer: ClassmateViewer
  onRefresh(): void
  /** 去设置里连接 GitHub Token */
  onConfigure(): void
  onOpenExternal(url: string): void
  onClose(): void
}

/**
 * 同学的提交：左边是在这个作业文件夹里提交了改动的同学（GitHub 用户名），中间是他这个文件夹里的文件，右边只读预览。
 * 同学列表、文件列表右边各有一条拖动条，拖动（或按左右方向键）调整宽度，记在本机。
 * 内容都直接从 GitHub 读取（同学自己的作业库，你的账号本来就能看到），不下载整个仓库，也不改动任何东西。父组件在需要时才渲染它
 */
export default function ClassmatesModal(props: Props): React.JSX.Element {
  const { courseId, dir, title, info, refreshing, viewer: v, onRefresh, onConfigure, onOpenExternal, onClose } = props
  const now = new Date()
  const busy = refreshing || info.checking
  const known = info.total !== null
  const others = known ? Math.max(0, (info.total ?? 0) - info.submitted.length - info.unknown - info.unchecked) : 0
  const folder = v.folder?.data
  const sub = [
    courseCode(courseId),
    title !== dir ? title : null,
    known ? `已提交 ${info.submitted.length}/${info.total}` : null,
    info.checkedAt ? `${formatShortTime(info.checkedAt, now)} 查询` : null
  ]
    .filter(Boolean)
    .join(' · ')

  const person = (login: string): React.JSX.Element => (
    <button key={login} type="button" className={cx(styles.person, v.login === login && styles.on)} aria-pressed={v.login === login} onClick={() => v.select(login)}>
      <span className={styles.avatar} aria-hidden="true">
        {login.slice(0, 1).toUpperCase()}
      </span>
      <span className={styles.login}>{login}</span>
    </button>
  )

  const openWeb = (url: string | null): void => {
    if (url) onOpenExternal(url)
  }

  const empty = (text: React.ReactNode, action?: React.ReactNode, icon: React.ReactNode = <IconUsers size={22} />): React.JSX.Element => (
    <div className={styles.empty}>
      {icon && (
        <span className={styles.emptyIcon} aria-hidden="true">
          {icon}
        </span>
      )}
      <p className={styles.emptyText}>{text}</p>
      {action}
    </div>
  )

  const preview = (): React.ReactNode => {
    const file = v.file
    // 文件夹里只有太大、不能预览的文件时不自动打开
    if (!file) return folder?.files.length ? empty('在左边选一个文件查看', undefined, null) : null
    const name = baseName(file.path)
    const web = (): void => openWeb(v.webUrl(file.path))
    const external = (why: string): React.JSX.Element =>
      empty(
        why,
        <Button icon={<IconExternal size={14} />} onClick={web}>
          在 GitHub 上查看
        </Button>,
        null
      )
    switch (v.kind) {
      case 'image':
      case 'pdf': {
        const b = v.prepared
        if (!b || b.loading) return empty(`正在从 GitHub 读取「${name}」（${formatSize(file.size)}）…`, <Spin />, null)
        if (b.error)
          return empty(
            <span className={styles.error}>{b.error}</span>,
            <div className={styles.actions}>
              <Button onClick={v.retryFile}>重试</Button>
              <Button icon={<IconExternal size={14} />} onClick={web}>
                在 GitHub 上查看
              </Button>
            </div>,
            null
          )
        return <FilePreview kind={v.kind} url={v.fileUrl(file.path)} name={name} size={file.size} externalLabel="在 GitHub 上查看" onOpenExternal={web} onReveal={web} />
      }
      case 'large':
        return external(`${name} · ${formatSize(file.size)}，文件太大（超过 ${classmateSizeLimit(file.path) / 1024 / 1024} MB），不在应用里预览`)
      case 'external':
        return external(`${name} · ${formatSize(file.size)}，这种文件不能在应用里预览`)
      case 'text': {
        const c = v.content
        if (!c || c.loading) return <Spin className={styles.spin} />
        if (c.error)
          return (
            <div className={styles.muted}>
              <p className={cx(styles.para, styles.error)}>{c.error}</p>
              <div className={styles.actions}>
                <Button size="small" onClick={v.retryFile}>
                  重试
                </Button>
                <Button size="small" icon={<IconExternal size={12} />} onClick={web}>
                  在 GitHub 上查看
                </Button>
              </div>
            </div>
          )
        if (!c.data || c.data.kind === 'binary') return external(`${name} · ${formatSize(file.size)}，不能在应用里预览`)
        if (isMarkdownPath(file.path))
          return (
            <div className={cx(styles.scroll, v.maximized && styles.wide)}>
              <MarkdownPreview
                markdown={c.data.content}
                linkBase={v.linkBase(file.path)}
                docPath={file.path}
                onOpenFile={(p) => (folder?.files.some((f) => f.path === p) ? v.open(p) : openWeb(v.webUrl(p)))}
                size={v.maximized ? 'normal' : 'compact'}
                untrusted
              />
            </div>
          )
        return (
          <div className={styles.code}>
            <CodeEditor path={file.path} value={c.data.content} readOnly />
          </div>
        )
      }
      default:
        return null
    }
  }

  const files = (): React.ReactNode => {
    if (!v.login || !v.folder || v.folder.loading) return <Spin className={styles.spin} />
    if (v.folder.error)
      return (
        <div className={styles.muted}>
          <p className={cx(styles.para, styles.error)}>{v.folder.error}</p>
          <Button size="small" onClick={v.retry}>
            重试
          </Button>
        </div>
      )
    if (!folder?.exists) return <p className={styles.muted}>{v.login} 的作业库里没有这个文件夹</p>
    // 只有略过的依赖 / 缓存文件夹、或者子文件夹太多没列到文件时不是空的：下面说明
    if (!folder.files.length && !folder.truncated && !folder.skipped?.length) return <p className={styles.muted}>这个文件夹是空的</p>
    const mixed = folder.files.some((f) => f.changed) && folder.files.some((f) => !f.changed)
    return (
      <>
        {folder.files.map((f) => (
          <button
            key={f.path}
            type="button"
            className={cx(styles.file, v.path === f.path && styles.on)}
            aria-pressed={v.path === f.path}
            title={f.changed ? `${f.path}（${v.login} 新加或改过）` : f.path}
            onClick={() => v.open(f.path)}
          >
            <span className={styles.fileName}>{f.path.slice(dir.length + 1)}</span>
            {f.changed && <span className={styles.mark}>改动</span>}
            <span className={styles.size}>{formatSize(f.size)}</span>
          </button>
        ))}
        {mixed && <p className={styles.muted}>标着「改动」的是他新加或改过的文件，其余是课程库里原有的（比如老师给的题目）</p>}
        {folder.truncated && <p className={styles.muted}>文件太多，这里只列出了一部分，完整内容请到 GitHub 上看</p>}
        {folder.skipped?.length ? (
          <p className={styles.muted} title={folder.skipped.join('\n')}>
            已略过 {[...new Set(folder.skipped.map(baseName))].slice(0, 3).join('、')} 等依赖 / 缓存文件夹（{folder.skipped.length} 个）
          </p>
        ) : null}
      </>
    )
  }

  const body = (): React.ReactNode => {
    if (info.unavailable)
      return empty(
        info.unavailable,
        info.needsToken ? (
          <Button type="primary" icon={<IconKey size={14} />} onClick={onConfigure}>
            去设置
          </Button>
        ) : undefined
      )
    if (!known) {
      if (busy) return empty('正在查询同学的提交情况…', <Spin />)
      const retry = (
        <Button icon={<IconRefresh size={14} />} onClick={onRefresh}>
          重试
        </Button>
      )
      return empty(
        info.error ?? '还没有查到同学的提交情况',
        info.needsToken ? (
          <div className={styles.actions}>
            <Button type="primary" icon={<IconKey size={14} />} onClick={onConfigure}>
              去设置
            </Button>
            {retry}
          </div>
        ) : (
          retry
        )
      )
    }
    if (info.total === 0) return empty('还没有同学 fork 这门课的课程库')
    return (
      <div className={styles.main}>
        <aside className={styles.people} style={{ flexBasis: v.widths.people }} aria-label="已提交的同学">
          <span className={styles.listTitle}>
            已提交 · {info.submitted.length}
            <HelpHint id="classmates" placement="right" />
          </span>
          {info.submitted.length === 0 ? <p className={styles.muted}>还没有同学在这个文件夹里提交改动</p> : info.submitted.map(person)}
          {info.outside.length > 0 && (
            <>
              <span className={styles.listTitle}>不算在班级里 · {info.outside.length}</span>
              {info.outside.map(person)}
            </>
          )}
          <div className={styles.notes}>
            {others > 0 && <p className={styles.para}>另外 {others} 位同学还没在这个文件夹里提交改动</p>}
            {info.unchecked > 0 && <p className={styles.para}>{info.unchecked} 位同学这次还没查到，过几分钟会自动再查，也可以点右上角重新查询</p>}
            {info.unknown > 0 && <p className={styles.para}>{info.unknown} 位同学的作业库查不到（没有权限，或者仓库是空的）</p>}
            {info.outside.length > 0 && (
              <p className={styles.para}>「不算在班级里」的账号没有 fork 你大多数的课程（可能是助教、别的班，或者只上这门课的同学），不算在 {info.total} 人里</p>
            )}
          </div>
        </aside>
        <ResizeHandle label="拖动调整同学列表宽度" side="left" value={v.widths.people} {...CLASSMATE_COLUMNS.people} onChange={(w) => v.setWidth('people', w)} />
        {v.login ? (
          <>
            <section className={styles.files} style={{ flexBasis: v.widths.files }} aria-label={`${v.login} 的文件`}>
              <span className={styles.listTitle}>{v.login} 的文件</span>
              {files()}
            </section>
            <ResizeHandle label="拖动调整文件列表宽度" side="left" value={v.widths.files} {...CLASSMATE_COLUMNS.files} onChange={(w) => v.setWidth('files', w)} />
            <section className={styles.preview} aria-label="文件内容">
              {preview()}
            </section>
          </>
        ) : (
          <section className={styles.preview}>{info.submitted.length + info.outside.length > 0 && empty('在左边选一位同学，看看他在这个作业里提交了什么')}</section>
        )}
      </div>
    )
  }

  return (
    <Modal
      open
      width={v.maximized ? 'calc(100vw - 32px)' : 1080}
      centered
      closable={false}
      footer={null}
      onCancel={onClose}
      classNames={{ container: styles.container, body: styles.modalBody }}
      aria-labelledby="ss-cm-title"
    >
      <div className={cx(styles.dialog, v.maximized && styles.max)}>
        <div className={styles.head}>
          <span className={styles.headIcon} aria-hidden="true">
            <IconUsers size={18} />
          </span>
          <div className={styles.headText}>
            <h2 id="ss-cm-title" className={styles.title}>
              同学的提交 · <span className={styles.titleName}>{dir}</span>
            </h2>
            <span className={styles.sub}>{sub}</span>
          </div>
          <IconButton label={v.maximized ? '还原' : '放大查看'} size={32} onClick={v.toggleMaximized}>
            {v.maximized ? <IconMinimize size={16} /> : <IconMaximize size={16} />}
          </IconButton>
          {!info.unavailable && (
            <IconButton label="重新查询同学的提交情况" size={32} disabled={busy} onClick={onRefresh}>
              <IconRefresh size={16} className={busy ? styles.spinning : undefined} />
            </IconButton>
          )}
          <IconButton label="关闭" size={32} onClick={onClose}>
            <IconX size={16} />
          </IconButton>
        </div>
        {known && info.error && (
          <div className={styles.warn} role="status">
            <IconAlertTriangle size={14} className={styles.hintIcon} />
            <span className={styles.warnText}>{info.error}</span>
            {info.needsToken && (
              <Button size="small" type="link" className={styles.warnAction} onClick={onConfigure}>
                去设置
              </Button>
            )}
          </div>
        )}

        <div className={styles.content}>{body()}</div>

        <div className={styles.foot}>
          <span className={styles.hint}>
            <IconInfo size={14} className={styles.hintIcon} />
            只读：内容直接从 GitHub 读取，是同学们自己的作业库（你的 GitHub 账号本来就能看到）。应用不会下载整个仓库，也不会改动任何人的仓库。
          </span>
          {folder?.exists && (
            <Button icon={<IconExternal size={14} />} onClick={() => openWeb(folder.webUrl)}>
              在 GitHub 上查看
            </Button>
          )}
          <Button onClick={onClose}>关闭</Button>
        </div>
      </div>
    </Modal>
  )
}
