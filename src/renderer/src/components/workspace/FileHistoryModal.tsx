import { useState } from 'react'
import { Button, Empty, Modal, Popconfirm, Segmented, Spin, Tag, Typography } from 'antd'
import type { CommitInfo, FileContent } from '@shared/types'
import { baseName } from '../../hooks/fileKind'
import type { VersionKey, VersionState } from '../../hooks/useFileHistory'
import { formatShortTime } from '../../lib/time'
import ContentView from './ContentView'
import TextDiff from './TextDiff'

interface Props {
  path: string
  /** 当前工作区文件的 hwfile URL（二进制图片对比用） */
  currentUrl: string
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
  onRestore(): void
  onClose(): void
}

const itemStyle = (active: boolean): React.CSSProperties => ({
  padding: '8px 12px',
  cursor: 'pointer',
  borderRadius: 6,
  background: active ? '#e6f4ff' : undefined
})

/** 文件版本历史：左侧版本列表，右侧查看内容 / 与当前对比，可恢复到某个版本。父组件在需要时才渲染它 */
export default function FileHistoryModal(props: Props): React.JSX.Element {
  const { path, current, version, selected } = props
  const [mode, setMode] = useState<'view' | 'diff'>('view')

  const isWorking = selected === 'working'
  const canDiff = !isWorking && !!version?.content && !!current
  const showDiff = mode === 'diff' && canDiff
  const restoreNote =
    current === null
      ? '文件会恢复成这个版本的内容。'
      : props.uncommitted
        ? '当前文件有未提交的改动，恢复后会被这个版本替换（版本历史里找不回）。替换前会在应用数据目录的 backups 文件夹里保留一份备份。'
        : '当前内容会被替换（之后仍可在这里找回）。'

  const body = (): React.ReactNode => {
    if (isWorking) {
      if (current === undefined) return <Spin />
      if (current === null) return <Typography.Text type="secondary">工作区中没有这个文件（已删除）</Typography.Text>
      return <ContentView path={path} content={current} url={props.currentUrl} />
    }
    if (!version || version.loading) return <Spin />
    if (version.error) return <Typography.Text type="danger">{version.error}</Typography.Text>
    if (!version.content) return null
    if (showDiff && current) {
      if (version.content.kind === 'text' && current.kind === 'text')
        return <TextDiff path={path} left={version.content.content} right={current.content} leftTitle="所选版本" rightTitle="当前" />
      return (
        <div style={{ display: 'flex', gap: 12, height: '100%' }}>
          {[
            { title: '所选版本', content: version.content, url: undefined },
            { title: '当前', content: current, url: props.currentUrl }
          ].map((side) => (
            <div key={side.title} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
              <Typography.Text strong>{side.title}</Typography.Text>
              <div style={{ flex: 1, minHeight: 0 }}>
                <ContentView path={path} content={side.content} url={side.url} />
              </div>
            </div>
          ))}
        </div>
      )
    }
    return <ContentView path={path} content={version.content} />
  }

  return (
    <Modal
      open
      width={1100}
      title={`版本历史 · ${baseName(path)}`}
      onCancel={props.onClose}
      footer={[
        <Typography.Text key="hint" type="secondary" style={{ marginInlineEnd: 12 }}>
          恢复后会作为未提交的改动出现在「提交」面板，你可以检查后再提交
        </Typography.Text>,
        <Button key="close" onClick={props.onClose}>
          关闭
        </Button>,
        <Popconfirm
          key="restore"
          title="把文件恢复到这个版本？"
          description={<div style={{ maxWidth: 320 }}>{restoreNote}</div>}
          okText="恢复"
          cancelText="取消"
          onConfirm={props.onRestore}
          disabled={isWorking || !version?.content}
        >
          <Button type="primary" loading={props.restoring} disabled={isWorking || !version?.content}>
            恢复到此版本
          </Button>
        </Popconfirm>
      ]}
    >
      <div style={{ display: 'flex', gap: 16, height: '62vh' }}>
        <div style={{ width: 280, flex: 'none', overflow: 'auto' }}>
          <div style={itemStyle(isWorking)} onClick={() => props.onSelect('working')}>
            <Typography.Text strong>当前（工作区）</Typography.Text>
          </div>
          {props.loading ? (
            <Spin style={{ display: 'block', marginTop: 16 }} />
          ) : !props.commits.length ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这个文件还没有提交记录" />
          ) : (
            props.commits.map((c) => (
              <div key={c.sha} style={itemStyle(selected === c.sha)} onClick={() => props.onSelect(c.sha)}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Tag color={c.isMine ? 'blue' : undefined} style={{ marginInlineEnd: 0 }}>
                    {c.isMine ? '我' : '课程'}
                  </Tag>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {formatShortTime(c.date)}
                  </Typography.Text>
                </div>
                <Typography.Text ellipsis={{ tooltip: c.subject }} style={{ display: 'block' }}>
                  {c.subject}
                </Typography.Text>
              </div>
            ))
          )}
        </div>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {!isWorking && (
            <Segmented
              value={showDiff ? 'diff' : 'view'}
              onChange={(v) => setMode(v as 'view' | 'diff')}
              options={[
                { label: '查看内容', value: 'view' },
                { label: '与当前对比', value: 'diff', disabled: !canDiff }
              ]}
              style={{ alignSelf: 'flex-start' }}
            />
          )}
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>{body()}</div>
        </div>
      </div>
    </Modal>
  )
}
