import { Alert, Button, Space, Typography } from 'antd'
import { ArrowLeftOutlined, FolderOpenOutlined, ReloadOutlined } from '@ant-design/icons'
import type { AssignmentInfo } from '@shared/types'
import CourseTag from '../CourseTag'
import DeadlineCountdown from '../DeadlineCountdown'
import SubmissionStatusTag from '../SubmissionStatusTag'

interface Props {
  info: AssignmentInfo
  inConflict: boolean
  onBack(): void
  onReveal(): void
  onRefresh(): void
  onGoConflict(): void
}

/** 工作区顶部：返回、课程/标题/截止时间/提交状态、在 Finder 中打开、刷新；冲突时显示横幅 */
export default function WorkspaceHeader({ info, inConflict, onBack, onReveal, onRefresh, onGoConflict }: Props): React.JSX.Element {
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px', flexWrap: 'wrap' }}>
        <Button type="text" icon={<ArrowLeftOutlined />} onClick={onBack}>
          返回看板
        </Button>
        <CourseTag courseId={info.courseId} name={info.courseName} />
        <Typography.Title level={5} style={{ margin: 0 }} ellipsis={{ tooltip: info.dir }}>
          {info.title}
        </Typography.Title>
        <DeadlineCountdown deadline={info.deadline} />
        <SubmissionStatusTag status={info.status} changedFiles={info.changedFiles} lastSubmittedAt={info.lastSubmittedAt} />
        <Space style={{ marginInlineStart: 'auto' }}>
          <Button icon={<FolderOpenOutlined />} onClick={onReveal}>
            在 Finder 中打开
          </Button>
          <Button icon={<ReloadOutlined />} onClick={onRefresh}>
            刷新
          </Button>
        </Space>
      </div>
      {inConflict && (
        <Alert
          type="warning"
          showIcon
          banner
          title="拉取更新时有文件和你的修改冲突，解决之前不能提交"
          action={
            <Button size="small" onClick={onGoConflict}>
              去解决
            </Button>
          }
        />
      )}
    </div>
  )
}
