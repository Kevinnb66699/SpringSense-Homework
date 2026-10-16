import { Alert, Button, Space, Spin, Typography } from 'antd'
import type { ConflictChoice, ConflictFile, FileContent } from '@shared/types'
import type { ConflictVersions } from '../../hooks/useConflictResolver'
import CodeEditor from '../workspace/CodeEditor'
import ContentView from '../workspace/ContentView'
import TextDiff from '../workspace/TextDiff'
import { conflictHighlight } from './conflictHighlight'
import type { ConflictLabels } from './labels'

interface Props {
  file: ConflictFile
  labels: ConflictLabels
  versions: ConflictVersions | null
  loading: boolean
  editing: boolean
  draft: string
  /** 正在执行操作（按钮转圈/禁用） */
  busy: boolean
  onDraftChange(value: string): void
  onChoose(choice: ConflictChoice): void
  onStartEdit(): void
  onCancelEdit(): void
  onSaveEdit(): void
}

function Side({ title, path, content }: { title: string; path: string; content: FileContent }): React.JSX.Element {
  return (
    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <Typography.Text strong style={{ padding: '4px 0' }}>
        {title}
      </Typography.Text>
      <div style={{ flex: 1, minHeight: 0, display: 'flex', border: '1px solid #f0f0f0' }}>
        <ContentView path={path} content={content} />
      </div>
    </div>
  )
}

/** 单个冲突文件的处理区：两个版本对比、保留我的 / 采用传入的 / 手动编辑 */
export default function ConflictFileView(props: Props): React.JSX.Element {
  const { file, labels, versions } = props

  if (props.editing) {
    return (
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <Alert
          type="info"
          showIcon
          title="编辑文件，删掉 <<<<<<< / ======= / >>>>>>> 标记行并保留你想要的内容，然后标记为已解决。"
        />
        <div style={{ flex: 1, minHeight: 0, display: 'flex', border: '1px solid #f0f0f0' }}>
          <CodeEditor path={file.path} value={props.draft} onChange={props.onDraftChange} extensions={conflictHighlight} />
        </div>
        <Space>
          <Button type="primary" loading={props.busy} onClick={props.onSaveEdit}>
            保存并标记为已解决
          </Button>
          <Button disabled={props.busy} onClick={props.onCancelEdit}>
            取消
          </Button>
        </Space>
      </div>
    )
  }

  if (props.loading) return <Spin style={{ display: 'block', marginTop: 48 }} />
  if (!versions) return <Typography.Text type="danger">无法读取这个文件的内容</Typography.Text>

  if (file.resolved) {
    return (
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <Alert type="success" showIcon title="这个文件已处理，下面是现在的内容" />
        {versions.working ? (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', border: '1px solid #f0f0f0' }}>
            <ContentView path={file.path} content={versions.working} />
          </div>
        ) : (
          <Typography.Text type="secondary">这个文件已被删除</Typography.Text>
        )}
      </div>
    )
  }

  const { mine, incoming, working } = versions
  const canEdit = !file.binary && working?.kind === 'text'
  // 共同祖先里没有、只有一方有：是那一方新增或被跟着移过来的文件，不是另一方删除了它 → 只提供保留
  const onlySide: ConflictChoice | null = file.baseExists
    ? null
    : file.mineExists && !file.incomingExists
      ? 'mine'
      : !file.mineExists && file.incomingExists
        ? 'incoming'
        : null
  const note = onlySide
    ? onlySide === 'mine'
      ? labels.onlyMine
      : labels.onlyIncoming
    : !file.incomingExists
      ? labels.incomingDeleted
      : !file.mineExists
        ? labels.mineDeleted
        : null

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
      {note && <Alert type={onlySide ? 'info' : 'warning'} showIcon title={note} />}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 12 }}>
        {mine?.kind === 'text' && incoming?.kind === 'text' ? (
          <TextDiff path={file.path} left={mine.content} right={incoming.content} leftTitle={labels.mine} rightTitle={labels.incoming} />
        ) : (
          <>
            {mine && <Side title={labels.mine} path={file.path} content={mine} />}
            {incoming && <Side title={labels.incoming} path={file.path} content={incoming} />}
          </>
        )}
      </div>
      <Space wrap>
        {onlySide ? (
          <Button type="primary" disabled={props.busy} onClick={() => props.onChoose(onlySide)}>
            保留这个文件
          </Button>
        ) : (
          <>
            <Button type="primary" disabled={props.busy} onClick={() => props.onChoose('mine')}>
              {labels.keepMine}
              {file.mineExists ? '' : '（删除此文件）'}
            </Button>
            <Button type="primary" disabled={props.busy} onClick={() => props.onChoose('incoming')}>
              {labels.takeIncoming}
              {file.incomingExists ? '' : '（删除此文件）'}
            </Button>
          </>
        )}
        {canEdit && (
          <Button disabled={props.busy} onClick={props.onStartEdit}>
            手动编辑
          </Button>
        )}
      </Space>
    </div>
  )
}
