import { Button, Card, Descriptions, Flex, Progress, Space, Tag, Typography } from 'antd'
import { DeleteOutlined, EditOutlined, FolderOpenOutlined, LoadingOutlined, SyncOutlined } from '@ant-design/icons'
import type { CourseStatus } from '@shared/types'
import { formatShortTime } from '../../lib/time'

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
}

function SyncState({ status, onResolveConflict, onShowError }: Pick<Props, 'status' | 'onResolveConflict' | 'onShowError'>): React.JSX.Element {
  const { state } = status
  switch (state.kind) {
    case 'not_cloned':
      return <Typography.Text type="warning">尚未下载到本地，点击"立即同步"重新下载</Typography.Text>
    case 'busy':
      return (
        <Flex vertical style={{ maxWidth: 360 }}>
          <Typography.Text>
            <LoadingOutlined /> {state.message}
          </Typography.Text>
          {state.percent !== undefined && <Progress percent={state.percent} size="small" />}
        </Flex>
      )
    case 'conflict':
      return (
        <Space size={4}>
          <Typography.Text type="warning">有文件冲突</Typography.Text>
          <Button type="link" size="small" onClick={onResolveConflict}>
            去解决
          </Button>
        </Space>
      )
    case 'error':
      return (
        <Space size={4} wrap>
          <Typography.Text type="danger">同步失败：{state.message}</Typography.Text>
          {state.detail && (
            <Button type="link" size="small" onClick={onShowError}>
              查看详情
            </Button>
          )}
        </Space>
      )
    case 'ok':
      return (
        <Space size={4} wrap>
          <Typography.Text type="success">{status.lastSyncAt ? `已同步 · ${formatShortTime(status.lastSyncAt)}` : '已下载'}</Typography.Text>
          {status.behindUpstream > 0 && <Typography.Text type="warning">· 课程库有 {status.behindUpstream} 个新提交</Typography.Text>}
        </Space>
      )
  }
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
  onShowError
}: Props): React.JSX.Element {
  const { course } = status
  const busy = syncing || status.state.kind === 'busy'
  const local: string[] = []
  if (status.unpushedCommits > 0) local.push(`${status.unpushedCommits} 个提交未推送`)
  if (status.dirtyFiles > 0) local.push(`${status.dirtyFiles} 个文件未提交`)
  if (status.stashPending) local.push('有被自动暂存、尚未恢复的修改')
  // 冲突时先去解决冲突；同步中会临时暂存，不提供恢复
  const canRestore = status.stashPending && !busy && (status.state.kind === 'ok' || status.state.kind === 'error')

  return (
    <Card
      size="small"
      title={
        <Space size={8}>
          <span>{course.name}</span>
          {course.name !== course.repo && <Typography.Text type="secondary">{course.repo}</Typography.Text>}
        </Space>
      }
      extra={
        <Space size={4}>
          <Button size="small" icon={<SyncOutlined />} loading={busy} onClick={onSync}>
            立即同步
          </Button>
          <Button size="small" icon={<FolderOpenOutlined />} disabled={status.state.kind === 'not_cloned'} onClick={onReveal}>
            打开文件夹
          </Button>
          <Button size="small" icon={<EditOutlined />} disabled={busy} onClick={onEdit}>
            编辑
          </Button>
          <Button size="small" danger icon={<DeleteOutlined />} disabled={busy} onClick={onRemove}>
            移除
          </Button>
        </Space>
      }
    >
      <Descriptions
        size="small"
        column={1}
        items={[
          {
            key: 'origin',
            label: '我的作业库',
            children: (
              <Space size={8}>
                <Tag>{course.protocol === 'https' ? 'HTTPS' : 'SSH'}</Tag>
                <Typography.Text copyable>{course.originUrl}</Typography.Text>
              </Space>
            )
          },
          {
            key: 'upstream',
            label: '课程库',
            children: course.upstreamUrl ? (
              <Space size={8}>
                <Typography.Text copyable>{course.upstreamUrl}</Typography.Text>
                {course.upstreamSource && (
                  <Typography.Text type="secondary">{course.upstreamSource === 'auto' ? '自动识别（fork 来源）' : '手动填写'}</Typography.Text>
                )}
              </Space>
            ) : (
              <Typography.Text type="warning">未设置，无法获取老师发布的作业（点"编辑"填写）</Typography.Text>
            )
          },
          {
            key: 'local',
            label: '本地位置',
            children: (
              <Typography.Link type="secondary" onClick={onReveal} disabled={status.state.kind === 'not_cloned'}>
                {course.localPath}
              </Typography.Link>
            )
          },
          {
            key: 'state',
            label: '同步状态',
            children: (
              <Flex vertical>
                <SyncState status={status} onResolveConflict={onResolveConflict} onShowError={onShowError} />
                {local.length > 0 && (
                  <Space size={4} wrap>
                    <Typography.Text type="secondary">本地：{local.join('，')}</Typography.Text>
                    {canRestore && (
                      <Button type="link" size="small" loading={restoring} onClick={onRestoreStash}>
                        恢复暂存的修改
                      </Button>
                    )}
                  </Space>
                )}
              </Flex>
            )
          }
        ]}
      />
    </Card>
  )
}
