import { Alert, Button, Flex } from 'antd'
import type { ConflictState, CourseStatus } from '@shared/types'
import { shortCourseName } from '../CourseTag'

interface Props {
  /** 只会显示处于冲突 / 同步失败状态、或有待恢复暂存修改的课程 */
  statuses: CourseStatus[]
  syncing: string[]
  restoring: string[]
  onResolve(courseId: string): void
  onRetry(courseId: string): void
  onShowDetail(status: CourseStatus): void
  onRestoreStash(courseId: string): void
}

function conflictText(name: string, c: ConflictState): string {
  const left = c.files.filter((f) => !f.resolved).length
  const when = c.kind === 'stash' ? '恢复你未提交的修改时' : c.source === 'origin' ? '合并远端作业库的提交时' : '拉取课程更新时'
  return left > 0 ? `${name} ${when}有 ${left} 个文件冲突` : `${name} 的冲突文件已全部处理，还差最后一步完成合并`
}

/** 看板顶部横幅：冲突课程（去解决）、同步失败课程（重试 / 查看详情）、有待恢复暂存修改的课程（恢复） */
export default function CourseBanners({
  statuses,
  syncing,
  restoring,
  onResolve,
  onRetry,
  onShowDetail,
  onRestoreStash
}: Props): React.JSX.Element | null {
  const banners = statuses.flatMap((s) => {
    const name = shortCourseName(s.course.name)
    // 冲突（含恢复暂存时的冲突）先去冲突页解决
    if (s.state.kind === 'conflict')
      return [
        <Alert
          key={s.course.id}
          type="warning"
          showIcon
          title={conflictText(name, s.state.conflict)}
          action={
            <Button size="small" type="primary" onClick={() => onResolve(s.course.id)}>
              去解决
            </Button>
          }
        />
      ]
    // 同步进行中会临时暂存修改，只在空闲（ok / error）时提示
    const stash =
      s.stashPending && (s.state.kind === 'ok' || s.state.kind === 'error')
        ? [
            <Alert
              key={`${s.course.id}-stash`}
              type="warning"
              showIcon
              title={`${name} 有被自动暂存、尚未恢复的修改`}
              action={
                <Button size="small" type="primary" loading={restoring.includes(s.course.id)} onClick={() => onRestoreStash(s.course.id)}>
                  恢复暂存的修改
                </Button>
              }
            />
          ]
        : []
    if (s.state.kind === 'error')
      return [
        <Alert
          key={s.course.id}
          type="error"
          showIcon
          title={`${name} 同步失败：${s.state.message}`}
          action={
            <Flex gap={8}>
              <Button size="small" loading={syncing.includes(s.course.id)} onClick={() => onRetry(s.course.id)}>
                重试
              </Button>
              {s.state.detail && (
                <Button size="small" type="text" onClick={() => onShowDetail(s)}>
                  查看详情
                </Button>
              )}
            </Flex>
          }
        />,
        ...stash
      ]
    return stash
  })
  if (banners.length === 0) return null
  return (
    <Flex vertical gap={8} style={{ marginBottom: 16 }}>
      {banners}
    </Flex>
  )
}
