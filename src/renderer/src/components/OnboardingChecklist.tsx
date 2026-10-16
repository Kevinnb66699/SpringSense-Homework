import { Button, Card, Flex, Typography } from 'antd'
import { CheckCircleFilled } from '@ant-design/icons'

interface Props {
  githubLogin: string | null
  hasCourses: boolean
  deepseekConfigured: boolean
  onConnectGithub(): void
  onAddCourse(): void
  onConfigureDeepseek(): void
}

/** 首次使用引导：连接 GitHub → 添加课程 → 配置 DeepSeek（可选） */
export default function OnboardingChecklist({
  githubLogin,
  hasCourses,
  deepseekConfigured,
  onConnectGithub,
  onAddCourse,
  onConfigureDeepseek
}: Props): React.JSX.Element {
  const steps = [
    {
      title: '连接 GitHub',
      desc: githubLogin ? `已连接 @${githubLogin}` : 'HTTPS 链接的课程需要 GitHub Token；SSH 链接的课程需要 SSH 密钥',
      done: !!githubLogin,
      action: githubLogin ? '查看设置' : '去连接',
      onClick: onConnectGithub
    },
    {
      title: '添加课程',
      desc: '粘贴你 fork 出来的作业库链接，应用会自动下载并找到老师的课程库',
      done: hasCourses,
      action: '添加课程',
      onClick: onAddCourse
    },
    {
      title: '配置 DeepSeek（可选）',
      desc: '用于从作业说明里识别截止时间和提交要求；不配置时用规则识别，准确度较低',
      done: deepseekConfigured,
      action: deepseekConfigured ? '查看设置' : '去配置',
      onClick: onConfigureDeepseek
    }
  ]
  const next = steps.findIndex((s) => !s.done)
  return (
    <Card title="开始使用" style={{ maxWidth: 640, margin: '40px auto' }}>
      <Flex vertical gap={20}>
        {steps.map((s, i) => (
          <Flex key={s.title} align="center" gap={16}>
            <div style={{ width: 28, textAlign: 'center', fontSize: 20 }}>
              {s.done ? <CheckCircleFilled style={{ color: '#52c41a' }} /> : <Typography.Text strong>{i + 1}</Typography.Text>}
            </div>
            <Flex vertical style={{ flex: 1 }}>
              <Typography.Text strong>{s.title}</Typography.Text>
              <Typography.Text type="secondary">{s.desc}</Typography.Text>
            </Flex>
            <Button type={i === next ? 'primary' : 'default'} onClick={s.onClick}>
              {s.action}
            </Button>
          </Flex>
        ))}
      </Flex>
    </Card>
  )
}
