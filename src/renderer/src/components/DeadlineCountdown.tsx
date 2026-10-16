import { useEffect, useState } from 'react'
import { Space, Typography } from 'antd'
import { beijingHint, formatCountdown, formatDeadline, urgencyOf } from '../lib/time'

const COLORS = { none: undefined, normal: undefined, soon: '#d48806', urgent: '#cf1322', overdue: '#8c8c8c' } as const

/** 截止时间 + 倒计时，每分钟刷新 */
export default function DeadlineCountdown({ deadline }: { deadline: string | null }): React.JSX.Element {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60e3)
    return () => clearInterval(t)
  }, [])
  if (!deadline) return <Typography.Text type="secondary">未注明截止时间</Typography.Text>
  const u = urgencyOf(deadline, now)
  const hint = beijingHint(deadline)
  return (
    <Space size={6}>
      <Typography.Text>{formatDeadline(deadline, now)}</Typography.Text>
      {hint && <Typography.Text type="secondary">（{hint}）</Typography.Text>}
      <Typography.Text strong={u === 'urgent'} style={{ color: COLORS[u] }}>
        {formatCountdown(deadline, now)}
      </Typography.Text>
    </Space>
  )
}
