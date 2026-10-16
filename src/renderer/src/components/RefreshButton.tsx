import { Button, Flex, Popover, Typography } from 'antd'
import { ExclamationCircleOutlined, InfoCircleOutlined, ReloadOutlined } from '@ant-design/icons'
import type { RefreshState } from '@shared/types'
import { formatShortTime } from '../lib/time'

export interface RefreshFailure {
  courseId: string
  courseName: string
  error: string
  detail?: string
}

/** 同步成功但需要告诉用户的补充说明（SyncResult.notice） */
export interface RefreshNotice {
  courseId: string
  courseName: string
  notice: string
}

interface Props {
  running: boolean
  progress?: RefreshState['progress']
  lastAt: string | null
  /** 部分失败时的标题，如"2 门课同步失败" */
  failureTitle?: string
  failures: RefreshFailure[]
  notices: RefreshNotice[]
  onRefresh(): void
}

/** 全局刷新：空闲显示上次刷新时间；运行中转圈并显示进度；有失败或提示时显示图标，点开列出详情 */
export default function RefreshButton({ running, progress, lastAt, failureTitle, failures, notices, onRefresh }: Props): React.JSX.Element {
  const hasFailures = failures.length > 0
  const showPopover = !running && (hasFailures || notices.length > 0)
  const runningText = progress && progress.done < progress.total ? `正在同步 ${progress.done}/${progress.total} 门课` : '正在刷新…'
  return (
    <Flex align="center" gap={8}>
      {showPopover && (
        <Popover
          trigger="click"
          placement="bottomRight"
          title={hasFailures ? (failureTitle ?? `${failures.length} 门课同步失败`) : '同步提示'}
          content={
            <Flex vertical gap={12} style={{ maxWidth: 420 }}>
              {failures.map((f) => (
                <div key={f.courseId}>
                  <Typography.Text strong>{f.courseName}</Typography.Text>
                  <Typography.Paragraph type="danger" style={{ marginBottom: 0 }}>
                    {f.error}
                  </Typography.Paragraph>
                  {f.detail && (
                    <details>
                      <summary>技术详情</summary>
                      <Typography.Paragraph copyable={{ text: f.detail }} style={{ marginBottom: 0 }}>
                        <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 200, overflow: 'auto' }}>{f.detail}</pre>
                      </Typography.Paragraph>
                    </details>
                  )}
                </div>
              ))}
              {notices.map((n) => (
                <div key={`${n.courseId}-notice`}>
                  <Typography.Text strong>{n.courseName}</Typography.Text>
                  <Typography.Paragraph style={{ marginBottom: 0 }}>{n.notice}</Typography.Paragraph>
                </div>
              ))}
            </Flex>
          }
        >
          {hasFailures ? (
            <Button type="text" danger icon={<ExclamationCircleOutlined />} aria-label="查看同步失败的课程" />
          ) : (
            <Button type="text" icon={<InfoCircleOutlined />} aria-label="查看同步提示" />
          )}
        </Popover>
      )}
      <Typography.Text type="secondary">
        {running ? runningText : lastAt ? `上次刷新 ${formatShortTime(lastAt)}` : '尚未刷新'}
      </Typography.Text>
      <Button icon={<ReloadOutlined spin={running} />} disabled={running} onClick={onRefresh}>
        刷新
      </Button>
    </Flex>
  )
}
