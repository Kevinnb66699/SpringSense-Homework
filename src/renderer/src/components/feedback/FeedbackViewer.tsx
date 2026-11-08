import { Button, Modal, Spin } from 'antd'
import { baseName, formatSize, isMarkdownPath } from '../../hooks/fileKind'
import type { FeedbackViewerState } from '../../hooks/useFeedbackViewer'
import { courseCode } from '../../ui/courseColors'
import { cx, formatShortTime } from '../../ui/format'
import { IconExternal, IconFolderOpen, IconMessage, IconX } from '../../ui/icons'
import CodeEditor from '../workspace/CodeEditor'
import IconButton from '../workspace/IconButton'
import { IconInfo } from '../workspace/icons'
import MarkdownPreview from '../workspace/MarkdownPreview'
import styles from './Feedback.module.css'

/** 评语里的图片（相对路径的多半还不在你电脑上）不在应用里加载：说明换成这句 */
const BLOCKED_IMAGE = { label: '图片没有显示', title: '评语里的图片不在应用里显示，可以在 GitHub 上查看' }

/** 评语窗口中间显示的内容：读取中、出错、找不到、太大或不是文本（给「在 GitHub 上查看」）、Markdown、纯文本 */
export function FeedbackBody({ v }: { v: Pick<FeedbackViewerState, 'current' | 'content' | 'webUrl' | 'openWeb' | 'retry' | 'linkBase' | 'openFile'> }): React.ReactNode {
  const f = v.current
  // 作业库不在 GitHub 上（认不出网页地址）时不给「在 GitHub 上查看」
  const hasWeb = !!f && !!v.webUrl(f.path)

  const web = (why: string): React.JSX.Element => (
    <div className={styles.empty}>
      <p className={styles.emptyText}>{why}</p>
      {f && hasWeb && (
        <Button icon={<IconExternal size={14} />} onClick={() => v.openWeb(f.path)}>
          在 GitHub 上查看
        </Button>
      )}
    </div>
  )

  if (!f) return web('这份评语已经不在你的作业库里了（可能被老师删掉了）')
  const c = v.content
  if (!c || c.loading) return <Spin className={styles.spin} />
  if (c.error)
    return (
      <div className={styles.empty}>
        <p className={cx(styles.emptyText, styles.error)}>{c.error}</p>
        <div className={styles.actions}>
          <Button onClick={v.retry}>重试</Button>
          {hasWeb && (
            <Button icon={<IconExternal size={14} />} onClick={() => v.openWeb(f.path)}>
              在 GitHub 上查看
            </Button>
          )}
        </div>
      </div>
    )
  const data = c.data
  if (!data) return null
  const name = baseName(f.path)
  if (data.kind === 'large') return web(`${name} · ${formatSize(data.size)}，文件太大（超过 5 MB），不在应用里预览`)
  if (data.kind === 'binary') return web(`${name} · ${formatSize(data.size)}，这种文件不能在应用里预览`)
  if (isMarkdownPath(f.path))
    return (
      <div className={styles.scroll}>
        <MarkdownPreview markdown={data.content} linkBase={v.linkBase(f.path)} docPath={f.path} onOpenFile={v.openFile} untrusted mathFallback blockedNote={BLOCKED_IMAGE} />
      </div>
    )
  return (
    <div className={styles.code}>
      <CodeEditor path={f.path} value={data.content} readOnly />
    </div>
  )
}

/**
 * 老师的评语（只读）：作业库里的版本，不是你电脑上的文件，也不会改动它。
 * 同一个作业文件夹里有几份评语时左边可以切换。父组件在 v.open 时才渲染它；关的时候 open={false}，留到关闭的动画放完（useClosingModal）
 */
export default function FeedbackViewer({ v, open = true, afterClose }: { v: FeedbackViewerState; open?: boolean; afterClose?(): void }): React.JSX.Element {
  const now = new Date()
  const f = v.current
  const dir = v.target?.dir ?? ''
  const sub = [v.target ? courseCode(v.target.courseId) : null, v.title, f ? `${f.author} · ${formatShortTime(f.date, now)}` : null].filter(Boolean).join(' · ')
  // 作业库不在 GitHub 上（认不出网页地址）时不给「在 GitHub 上查看」
  const hasWeb = !!f && !!v.webUrl(f.path)

  return (
    <Modal
      open={open}
      afterClose={afterClose}
      width={960}
      centered
      closable={false}
      footer={null}
      onCancel={v.close}
      // 标题给对话框起名字（读屏），看得见的是下面 .head 里的
      title={`老师的评语 · ${dir || '仓库根目录'}`}
      classNames={{ container: styles.container, header: styles.srOnly, body: styles.modalBody }}
    >
      <div className={styles.dialog}>
        <div className={styles.head}>
          <span className={styles.headIcon} aria-hidden="true">
            <IconMessage size={18} />
          </span>
          <div className={styles.headText}>
            <h2 className={styles.title}>
              老师的评语 · <span className={styles.titleName}>{dir || '仓库根目录'}</span>
            </h2>
            <span className={styles.sub}>{sub}</span>
          </div>
          <IconButton label="关闭评语" size={32} onClick={v.close}>
            <IconX size={16} />
          </IconButton>
        </div>

        <div className={styles.main}>
          {v.files.length > 1 && (
            <aside className={styles.files} aria-label="这个作业的评语">
              <span className={styles.listTitle}>评语 · {v.files.length}</span>
              {v.files.map((x) => (
                <button
                  key={x.path}
                  type="button"
                  className={cx(styles.file, x.path === f?.path && styles.on)}
                  aria-pressed={x.path === f?.path}
                  title={x.path}
                  onClick={() => v.select(x)}
                >
                  <span className={styles.fileName}>{dir ? x.path.slice(dir.length + 1) : x.path}</span>
                  {!x.seen && <span className={styles.mark}>新</span>}
                </button>
              ))}
            </aside>
          )}
          <section className={styles.preview} aria-label="评语内容">
            {f?.subject && <div className={styles.commit}>老师提交时写的说明：{f.subject}</div>}
            <FeedbackBody v={v} />
          </section>
        </div>

        <div className={styles.foot}>
          <span className={styles.hint}>
            <IconInfo size={14} className={styles.hintIcon} />
            只读：这里显示的是作业库{hasWeb ? '（GitHub 上）' : ''}里的版本，查看不会改动你电脑上的文件；刷新时作业库的更新会合并到你的作业文件夹，合并后在文件栏里也能找到它。
          </span>
          {f && hasWeb && (
            <Button icon={<IconExternal size={14} />} onClick={() => v.openWeb(f.path)}>
              在 GitHub 上查看
            </Button>
          )}
          {v.canOpenAssignment && (
            <Button icon={<IconFolderOpen size={14} />} onClick={v.openAssignment}>
              打开作业
            </Button>
          )}
          <Button type="primary" onClick={v.close}>
            关闭
          </Button>
        </div>
      </div>
    </Modal>
  )
}
