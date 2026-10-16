import { useState } from 'react'
import { Button, Card, Dropdown, Flex, Skeleton, Tag, Tooltip, Typography } from 'antd'
import type { MenuProps } from 'antd'
import { EllipsisOutlined, WarningOutlined } from '@ant-design/icons'
import type { AssignmentInfo } from '@shared/types'
import CourseTag from './CourseTag'
import DeadlineCountdown from './DeadlineCountdown'
import SubmissionStatusTag from './SubmissionStatusTag'

export type AssignmentCardAction = 'editDeadline' | 'clearDeadline' | 'reextract' | 'toggleArchived' | 'toggleHidden'

const SOURCE_LABEL = { ai: 'AI 提取', manual: '手动设置', regex: '规则识别' } as const

interface Props {
  item: AssignmentInfo
  /** 配置了 DeepSeek 才能重新 AI 提取 */
  canReextract: boolean
  /** 正在重新提取（显示骨架） */
  extracting?: boolean
  onOpen(): void
  onAction(action: AssignmentCardAction): void
}

const stop = (e: React.MouseEvent): void => e.stopPropagation()

export default function AssignmentCard({ item, canReextract, extracting, onOpen, onAction }: Props): React.JSX.Element {
  const [showReq, setShowReq] = useState(false)
  const pending = extracting || item.extraction === 'pending'

  const menu: MenuProps = {
    items: [
      { key: 'editDeadline', label: '修改截止时间' },
      ...(item.deadlineSource === 'manual' ? [{ key: 'clearDeadline', label: '清除手动截止时间' }] : []),
      { key: 'reextract', label: '重新 AI 提取', disabled: !canReextract || pending },
      { type: 'divider' as const },
      { key: 'toggleArchived', label: item.archived ? '取消归档' : '归档' },
      { key: 'toggleHidden', label: item.hidden ? '恢复显示' : '隐藏（这不是作业）' }
    ],
    onClick: ({ key, domEvent }) => {
      domEvent.stopPropagation()
      onAction(key as AssignmentCardAction)
    }
  }

  return (
    <Card hoverable size="small" onClick={onOpen} style={{ opacity: item.hidden ? 0.6 : 1 }}>
      <Flex vertical gap={8}>
        <Flex justify="space-between" align="center" gap={8}>
          <Flex align="center" gap={8} wrap style={{ minWidth: 0 }}>
            <CourseTag courseId={item.courseId} name={item.courseName} />
            <Typography.Text type="secondary" ellipsis>
              {item.dir}
            </Typography.Text>
            {item.archived && <Tag>已归档</Tag>}
            {item.hidden && <Tag>已隐藏</Tag>}
          </Flex>
          <Dropdown menu={menu} trigger={['click']} placement="bottomRight">
            <Button type="text" size="small" icon={<EllipsisOutlined />} onClick={stop} aria-label="更多操作" />
          </Dropdown>
        </Flex>

        {pending ? (
          <Skeleton.Input active size="small" block />
        ) : (
          <Typography.Title level={5} style={{ margin: 0 }}>
            {item.title}
          </Typography.Title>
        )}

        <Flex align="center" gap={8} wrap>
          <DeadlineCountdown deadline={item.deadline} />
          {item.deadlineSource && (
            <Tooltip title={item.deadlineText ? `原文：${item.deadlineText}` : undefined}>
              <Tag variant="filled">{SOURCE_LABEL[item.deadlineSource]}</Tag>
            </Tooltip>
          )}
        </Flex>

        {pending ? (
          <Skeleton active title={false} paragraph={{ rows: 1 }} />
        ) : (
          item.summary && (
            <Typography.Paragraph type="secondary" ellipsis={{ rows: 2 }} style={{ margin: 0 }}>
              {item.summary}
            </Typography.Paragraph>
          )
        )}

        {item.extraction === 'failed' && !pending && (
          <Flex align="center" gap={4}>
            <Tooltip title={item.extractionError}>
              <Typography.Text type="warning">
                <WarningOutlined /> AI 提取失败
              </Typography.Text>
            </Tooltip>
            <Button
              type="link"
              size="small"
              disabled={!canReextract}
              onClick={(e) => {
                e.stopPropagation()
                onAction('reextract')
              }}
            >
              重试
            </Button>
          </Flex>
        )}

        {item.requirements.length > 0 && (
          <div onClick={stop}>
            <Button type="link" size="small" style={{ padding: 0 }} onClick={() => setShowReq(!showReq)}>
              {showReq ? '收起提交要求' : `提交要求（${item.requirements.length}）`}
            </Button>
            {showReq && (
              <ul style={{ margin: '4px 0 0', paddingInlineStart: 20 }}>
                {item.requirements.map((r, i) => (
                  <li key={i}>
                    <Typography.Text>{r}</Typography.Text>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div>
          <SubmissionStatusTag status={item.status} changedFiles={item.changedFiles} lastSubmittedAt={item.lastSubmittedAt} />
        </div>
      </Flex>
    </Card>
  )
}
