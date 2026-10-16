import { Tag } from 'antd'
import type { AssignmentInfo } from '@shared/types'
import { formatShortTime } from '../lib/time'

type Props = Pick<AssignmentInfo, 'status' | 'changedFiles' | 'lastSubmittedAt'>

export default function SubmissionStatusTag({ status, changedFiles, lastSubmittedAt }: Props): React.JSX.Element {
  switch (status) {
    case 'not_submitted':
      return <Tag>未开始</Tag>
    case 'editing':
      return <Tag color="processing">编辑中 · {changedFiles} 个文件未提交</Tag>
    case 'submitted':
      return <Tag color="success">已提交{lastSubmittedAt ? ` · ${formatShortTime(lastSubmittedAt)}` : ''}</Tag>
    case 'modified_after_submit':
      return <Tag color="warning">提交后有修改</Tag>
    case 'unpushed':
      return <Tag color="error">待推送 · 上次推送失败</Tag>
  }
}
