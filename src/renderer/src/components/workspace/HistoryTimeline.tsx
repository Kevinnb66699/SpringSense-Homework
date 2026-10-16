import { Button, Empty, Spin, Tag, Timeline, Typography } from 'antd'
import { RollbackOutlined } from '@ant-design/icons'
import type { CommitInfo } from '@shared/types'
import { formatShortTime } from '../../lib/time'

interface Props {
  commits: CommitInfo[]
  loading: boolean
  error: string | null
  /** 正在撤回的提交 sha */
  reverting: string | null
  onRevert(commit: CommitInfo): void
}

/** 右栏「历史」：与作业文件夹有关的提交，区分课程发布与我的提交 */
export default function HistoryTimeline({ commits, loading, error, reverting, onRevert }: Props): React.JSX.Element {
  if (loading) return <Spin style={{ display: 'block', margin: 24 }} />
  if (error) return <Typography.Text type="danger" style={{ display: 'block', padding: 12 }}>{error}</Typography.Text>
  if (!commits.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有与这个作业有关的提交" />

  return (
    <div style={{ padding: '16px 12px 0' }}>
      <Timeline
        items={commits.map((c) => ({
          key: c.sha,
          color: !c.isMine ? 'gray' : c.isMerge ? 'gray' : 'blue',
          content: (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                {!c.isMine ? <Tag>课程发布</Tag> : c.isMerge ? <Tag>合并</Tag> : <Tag color="blue">我的提交</Tag>}
                {!c.pushed && <Tag color="orange">未推送</Tag>}
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {formatShortTime(c.date)}
                </Typography.Text>
              </div>
              <Typography.Text>{c.subject}</Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {c.isMine ? '' : `${c.authorName} · `}
                {c.shortSha} · 改动 {c.files.length} 个文件
              </Typography.Text>
              {c.isMine && !c.isMerge && (
                <div>
                  <Button
                    size="small"
                    type="link"
                    style={{ padding: 0 }}
                    icon={<RollbackOutlined />}
                    loading={reverting === c.sha}
                    disabled={!!reverting && reverting !== c.sha}
                    onClick={() => onRevert(c)}
                  >
                    撤回此次提交
                  </Button>
                </div>
              )}
            </div>
          )
        }))}
      />
    </div>
  )
}
