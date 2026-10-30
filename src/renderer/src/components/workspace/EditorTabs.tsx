import { useEffect, useRef, useState } from 'react'
import { Spin } from 'antd'
import type { AssignmentInfo } from '@shared/types'
import { toFileUrl } from '@shared/fileUrl'
import { baseName, extOf, formatSize, parentDir } from '../../hooks/fileKind'
import { isDirty, isTextTab, type EditorTab, type ValueGetter } from '../../hooks/useEditorTabs'
import { cx } from '../../ui/format'
import { fileKindOf, type FileKind } from '../../ui/gitStatus'
import { IconAlertTriangle, IconCheck, IconFile, IconFileText, IconImage, IconPlaySquare, IconTable, IconX } from '../../ui/icons'
import CodeEditor, { type CursorInfo } from './CodeEditor'
import { languageName } from './codeLanguage'
import FilePreview, { type PreviewMeta } from './FilePreview'
import { IconCode, IconFileEmpty } from './icons'
import MarkdownEditor from './MarkdownEditor'
import ReadmeView from './ReadmeView'
import styles from './EditorTabs.module.css'

interface Props {
  courseId: string
  /** 作业文件夹 */
  dir: string
  info: AssignmentInfo
  tabs: EditorTab[]
  active: string | null
  onActivate(path: string): void
  onClose(path: string): void
  onChange(path: string, value: string): void
  /** Markdown 编辑器里刚有输入（内容稍后由 onChange 报告） */
  onEdited(path: string): void
  onSave(): void
  onOpenExternal(path: string): void
  onReveal(path: string): void
  /** 点了 Markdown 里指向仓库里文件的链接（仓库内路径） */
  onOpenFile(path: string): void
  registerGetter(path: string, getter: ValueGetter | null): void
  uploadImage(mdPath: string, file: File): Promise<string | null>
  /** 文件大小（来自文件树），状态栏用 */
  sizeOf(path: string): number | undefined
}

type TabMeta = PreviewMeta & { cursor?: CursorInfo }

const SAVE_KEY = navigator.userAgent.includes('Mac') ? '⌘S' : 'Ctrl+S'
const README_RE = /^readme\.(md|markdown)$/i

const TAB_ICON: Record<FileKind, (p: { size?: number; className?: string }) => React.JSX.Element> = {
  markdown: IconFileText,
  table: IconTable,
  image: IconImage,
  code: IconCode,
  pdf: IconFileText,
  media: IconPlaySquare,
  other: IconFile
}

/** md 所在目录的 hwfile URL（以 / 结尾），让 md 里的相对路径图片能显示 */
function linkBaseOf(courseId: string, mdPath: string): string {
  const url = toFileUrl(courseId, parentDir(mdPath))
  return url.endsWith('/') ? url : url + '/'
}

/** 01:05 / 1:02:03 */
function formatDuration(sec: number): string {
  const s = Math.round(sec)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  return h ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`
}

/** 中栏：标签栏 + 编辑区 + 底部状态栏。未激活的标签保持挂载，切换时不丢失编辑状态 */
export default function EditorTabs(props: Props): React.JSX.Element {
  const { courseId, dir, info, tabs, active } = props
  // 作业 README 默认只读预览，点「编辑」后才进入编辑器
  const [editing, setEditing] = useState<Set<string>>(() => new Set())
  const [meta, setMeta] = useState<Record<string, TabMeta>>({})
  const patchMeta = (path: string, m: TabMeta): void => setMeta((all) => ({ ...all, [path]: { ...all[path], ...m } }))
  // 标签多到需要横向滚动时，把当前标签滚进可见范围
  const barRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    barRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, tabs.length])

  const isReadme = (t: EditorTab): boolean =>
    t.kind === 'markdown' && parentDir(t.path) === dir && README_RE.test(baseName(t.path))
  const previewing = (t: EditorTab): boolean => isReadme(t) && !editing.has(t.path) && !isDirty(t)

  if (!tabs.length) {
    return (
      <section className={styles.editor} aria-label="编辑区">
        <div className={styles.none}>
          <IconFileEmpty size={36} className={styles.noneIcon} />
          从左边选一个文件打开
        </div>
      </section>
    )
  }

  const current = tabs.find((t) => t.path === active)

  const body = (t: EditorTab): React.ReactNode => {
    if (t.error)
      return (
        <div className={styles.center}>
          <IconAlertTriangle size={28} className={styles.errorIcon} />
          <span className={styles.centerTitle}>无法打开这个文件</span>
          <span className={styles.centerText}>{t.error}</span>
        </div>
      )
    if (!t.kind)
      return (
        <div className={styles.center}>
          <Spin />
        </div>
      )
    switch (t.kind) {
      case 'markdown':
        if (previewing(t))
          return (
            <ReadmeView
              markdown={t.text}
              linkBase={linkBaseOf(courseId, t.path)}
              docPath={t.path}
              onOpenFile={props.onOpenFile}
              publishedAt={info.publishedAt}
              deadline={info.deadline}
              deadlineText={info.deadlineText}
              recognized={info.deadlineSource === 'ai' || info.deadlineSource === 'regex'}
              onEdit={() => setEditing((s) => new Set(s).add(t.path))}
            />
          )
        return (
          <MarkdownEditor
            key={t.revision}
            value={t.text}
            linkBase={linkBaseOf(courseId, t.path)}
            docPath={t.path}
            onOpenFile={props.onOpenFile}
            assetsDir={`${dir}/assets/`}
            onChange={(v) => props.onChange(t.path, v)}
            onEdited={() => props.onEdited(t.path)}
            uploadImage={(file) => props.uploadImage(t.path, file)}
            registerGetter={(g) => props.registerGetter(t.path, g)}
          />
        )
      case 'text':
        return (
          <CodeEditor
            key={t.revision}
            path={t.path}
            value={t.text}
            onChange={(v) => props.onChange(t.path, v)}
            onCursor={(cursor) => patchMeta(t.path, { cursor })}
          />
        )
      default:
        return (
          <FilePreview
            kind={t.kind}
            url={toFileUrl(courseId, t.path)}
            name={baseName(t.path)}
            size={t.size ?? props.sizeOf(t.path)}
            onOpenExternal={() => props.onOpenExternal(t.path)}
            onReveal={() => props.onReveal(t.path)}
            onMeta={(m) => patchMeta(t.path, m)}
          />
        )
    }
  }

  /** 状态栏左边：保存状态；预览类文件显示文件信息 */
  const statusLeft = (t: EditorTab): React.ReactNode => {
    if (t.error || !t.kind) return null
    if (previewing(t)) return <span>预览中 · 点「编辑」可以修改</span>
    if (isTextTab(t)) {
      if (t.saving) return <span>正在保存…</span>
      if (isDirty(t))
        return (
          <button type="button" className={styles.unsaved} onClick={props.onSave} title="点击保存">
            <span className={styles.unsavedDot} aria-hidden="true" />
            未保存（{SAVE_KEY} 保存）
          </button>
        )
      return (
        <span className={styles.saved}>
          <IconCheck size={13} className={styles.savedIcon} />
          已保存
        </span>
      )
    }
    const m = meta[t.path] ?? {}
    const size = t.size ?? props.sizeOf(t.path)
    const parts = [
      extOf(t.path).toUpperCase() || '文件',
      m.width && m.height ? `${m.width} × ${m.height}` : null,
      m.duration && Number.isFinite(m.duration) ? formatDuration(m.duration) : null,
      size !== undefined ? formatSize(size) : null
    ].filter(Boolean)
    return <span>{parts.join(' · ')}</span>
  }

  const statusRight = (t: EditorTab): React.ReactNode => {
    if (t.error || !t.kind) return null
    if (t.kind === 'markdown')
      return (
        <>
          <span>{t.text.replace(/\s/g, '').length} 字</span>
          <span>Markdown</span>
        </>
      )
    if (t.kind === 'text') {
      const c = meta[t.path]?.cursor
      const table = fileKindOf(t.path) === 'table'
      return (
        <>
          {c && (
            <span>
              第 {c.line} 行，第 {c.col} 列
            </span>
          )}
          {table && <span>共 {c?.lines ?? t.text.split('\n').length} 行</span>}
          <span>{languageName(t.path)} · UTF-8</span>
        </>
      )
    }
    return null
  }

  return (
    <section className={styles.editor} aria-label="编辑区">
      <div ref={barRef} role="tablist" aria-label="打开的文件" className={styles.tabs}>
        {tabs.map((t) => {
          const on = t.path === active
          const dirty = isDirty(t)
          const name = baseName(t.path)
          const kind = fileKindOf(name)
          const Icon = TAB_ICON[kind]
          return (
            <div key={t.path} className={cx(styles.tab, on && styles.tabOn, dirty && styles.tabDirty)}>
              <button
                type="button"
                role="tab"
                aria-selected={on}
                title={t.path}
                className={styles.tabBtn}
                onClick={() => props.onActivate(t.path)}
                onAuxClick={(e) => e.button === 1 && props.onClose(t.path)}
              >
                <Icon size={15} className={cx(styles.tabIcon, styles[`kind_${kind}`])} />
                <span className={styles.tabName}>{name}</span>
              </button>
              {dirty && <span role="img" aria-label="未保存" title={`未保存（${SAVE_KEY} 保存）`} className={styles.dot} />}
              <button type="button" className={styles.close} aria-label={`关闭 ${name}`} title="关闭" onClick={() => props.onClose(t.path)}>
                <IconX size={13} />
              </button>
            </div>
          )
        })}
      </div>
      <div className={styles.body}>
        {tabs.map((t) => (
          <div key={t.path} className={styles.pane} style={{ display: t.path === active ? 'flex' : 'none' }}>
            {body(t)}
          </div>
        ))}
      </div>
      {current && (
        <div className={styles.status}>
          {statusLeft(current)}
          <span className={styles.grow} />
          {statusRight(current)}
        </div>
      )}
    </section>
  )
}
