import { Button, Flex, Popover, Typography } from 'antd'
import { ExclamationCircleOutlined, ReloadOutlined } from '@ant-design/icons'
import { formatShortTime } from '../lib/time'

export interface RefreshFailure {
  courseId: string
  courseName: string
  error: string
  detail?: string
}

interface Props {
  running: boolean
  lastAt: string | null
  /** 部分失败时的标题，如"2 门课同步失败" */
  failureTitle?: string
  failures: RefreshFailure[]
  onRefresh(): void
}

/** 全局刷新：空闲显示上次刷新时间；运行中转圈；有失败时显示警告图标，点开列出失败课程 */
export default function RefreshButton({ running, lastAt, failureTitle, failures, onRefresh }: Props): React.JSX.Element {
  const showWarning = !running && failures.length > 0
  return (
    <Flex align="center" gap={8}>
      {showWarning && (
        <Popover
          trigger="click"
          placement="bottomRight"
          title={failureTitle ?? `${failures.length} 门课同步失败`}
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
            </Flex>
          }
        >
          <Button type="text" danger icon={<ExclamationCircleOutlined />} aria-label="查看同步失败的课程" />
        </Popover>
      )}
      <Typography.Text type="secondary">
        {running ? '正在刷新…' : lastAt ? `上次刷新 ${formatShortTime(lastAt)}` : '尚未刷新'}
      </Typography.Text>
      <Button icon={<ReloadOutlined spin={running} />} disabled={running} onClick={onRefresh}>
        刷新
      </Button>
    </Flex>
  )
}
