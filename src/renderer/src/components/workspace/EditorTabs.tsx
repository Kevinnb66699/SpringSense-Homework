import { Empty, Result, Spin, Tabs, Typography } from 'antd'
import { toFileUrl } from '@shared/fileUrl'
import { baseName, parentDir } from '../../hooks/fileKind'
import { isDirty, isTextTab, type EditorTab, type ValueGetter } from '../../hooks/useEditorTabs'
import CodeEditor from './CodeEditor'
import FilePreview from './FilePreview'
import MarkdownEditor from './MarkdownEditor'

interface Props {
  courseId: string
  tabs: EditorTab[]
  active: string | null
  onActivate(path: string): void
  onClose(path: string): void
  onChange(path: string, value: string): void
  /** Markdown 编辑器里刚有输入（内容稍后由 onChange 报告） */
  onEdited(path: string): void
  onSave(): void
  onOpenExternal(path: string): void
  registerGetter(path: string, getter: ValueGetter | null): void
  uploadImage(mdPath: string, file: File): Promise<string | null>
}

const SAVE_KEY = navigator.userAgent.includes('Mac') ? '⌘S' : 'Ctrl+S'

/** md 所在目录的 hwfile URL（以 / 结尾），让 md 里的相对路径图片能显示 */
function linkBaseOf(courseId: string, mdPath: string): string {
  const url = toFileUrl(courseId, parentDir(mdPath))
  return url.endsWith('/') ? url : url + '/'
}

/** 中栏：多标签编辑区 + 底部状态栏。未激活的标签保持挂载，切换时不丢失编辑状态 */
export default function EditorTabs(props: Props): React.JSX.Element {
  const { courseId, tabs, active } = props
  if (!tabs.length) {
    return (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Empty description="从左侧选择一个文件打开" />
      </div>
    )
  }
  const current = tabs.find((t) => t.path === active)

  const body = (t: EditorTab): React.ReactNode => {
    if (t.error) return <Result status="warning" title="无法打开这个文件" subTitle={t.error} />
    if (!t.kind) return <Spin style={{ margin: 'auto' }} />
    switch (t.kind) {
      case 'markdown':
        return (
          <MarkdownEditor
            key={t.revision}
            value={t.text}
            linkBase={linkBaseOf(courseId, t.path)}
            onChange={(v) => props.onChange(t.path, v)}
            onEdited={() => props.onEdited(t.path)}
            uploadImage={(file) => props.uploadImage(t.path, file)}
            registerGetter={(g) => props.registerGetter(t.path, g)}
          />
        )
      case 'text':
        return <CodeEditor key={t.revision} path={t.path} value={t.text} onChange={(v) => props.onChange(t.path, v)} />
      default:
        return (
          <FilePreview
            kind={t.kind}
            url={toFileUrl(courseId, t.path)}
            name={baseName(t.path)}
            size={t.size}
            onOpenExternal={() => props.onOpenExternal(t.path)}
          />
        )
    }
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <Tabs
        type="editable-card"
        size="small"
        hideAdd
        activeKey={active ?? undefined}
        onChange={props.onActivate}
        onEdit={(key, action) => {
          if (action === 'remove' && typeof key === 'string') props.onClose(key)
        }}
        tabBarStyle={{ margin: 0 }}
        items={tabs.map((t) => ({
          key: t.path,
          label: (
            <span title={t.path}>
              {isDirty(t) ? '● ' : ''}
              {baseName(t.path)}
            </span>
          )
        }))}
      />
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {tabs.map((t) => (
          <div
            key={t.path}
            style={{ position: 'absolute', inset: 0, display: t.path === active ? 'flex' : 'none', flexDirection: 'column' }}
          >
            {body(t)}
          </div>
        ))}
      </div>
      {current && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            gap: 12,
            padding: '2px 12px',
            fontSize: 12,
            borderTop: '1px solid #f0f0f0'
          }}
        >
          <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
            {current.path}
          </Typography.Text>
          {isTextTab(current) && (
            <Typography.Text type="secondary" style={{ fontSize: 12, flex: 'none' }}>
              {current.kind === 'markdown' && `${current.text.replace(/\s/g, '').length} 字 · `}
              {current.saving ? (
                '正在保存…'
              ) : isDirty(current) ? (
                <Typography.Link style={{ fontSize: 12 }} onClick={props.onSave}>
                  未保存（{SAVE_KEY} 保存）
                </Typography.Link>
              ) : (
                '已保存'
              )}
            </Typography.Text>
          )}
        </div>
      )}
    </div>
  )
}
