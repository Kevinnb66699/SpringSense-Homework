import { Alert, Button, Card, Flex, Input, Modal, Progress, Spin, Tag, Typography } from 'antd'
import { CheckCircleFilled } from '@ant-design/icons'
import { parseRepoUrl } from '@shared/githubUrl'
import type { GitProtocol } from '@shared/types'
import type { AddCoursesFlow, Candidate } from './useAddCourses'

interface Props {
  flow: AddCoursesFlow
  hasToken: boolean
  /** SSH 是否已选定密钥（mode 不是 default） */
  sshConfigured: boolean
  onGoSettings(): void
}

const PROTO_LABEL: Record<GitProtocol, string> = { https: 'HTTPS', ssh: 'SSH' }

function InspectCard({ c, onChange }: { c: Candidate; onChange: AddCoursesFlow['updateCandidate'] }): React.JSX.Element {
  const upstreamInvalid = !!c.upstreamUrl.trim() && !parseRepoUrl(c.upstreamUrl)
  const parent = c.inspect?.isFork && c.inspect.upstreamUrl ? parseRepoUrl(c.inspect.upstreamUrl) : null
  return (
    <Card
      size="small"
      title={
        <Flex gap={8} align="center">
          <Tag>{PROTO_LABEL[c.parsed.protocol]}</Tag>
          {c.parsed.owner} / {c.parsed.repo}
        </Flex>
      }
    >
      {c.inspecting ? (
        <Flex gap={8} align="center">
          <Spin size="small" />
          <Typography.Text type="secondary">正在检测课程库…</Typography.Text>
        </Flex>
      ) : c.inspect?.alreadyAdded ? (
        <Typography.Text type="secondary">这门课已经添加过了，将跳过</Typography.Text>
      ) : (
        <Flex vertical gap={8}>
          {parent && <Alert type="success" showIcon title={`这是从 ${parent.owner}/${parent.repo} fork 来的，已自动设为课程库`} />}
          {c.inspect?.warning && <Alert type="warning" showIcon title={c.inspect.warning} />}
          {c.inspectError && <Alert type="error" showIcon title={c.inspectError} />}
          <div>
            <Typography.Text>课程库链接（老师的仓库）</Typography.Text>
            <Input
              value={c.upstreamUrl}
              status={upstreamInvalid ? 'error' : undefined}
              placeholder="例如 https://github.com/SpringSense-Innovation-Institute/2026-PHY1"
              onChange={(e) => onChange(c.id, { upstreamUrl: e.target.value })}
            />
            {upstreamInvalid && <Typography.Text type="danger">无法识别的仓库链接</Typography.Text>}
          </div>
          <div>
            <Typography.Text>显示名称（可选）</Typography.Text>
            <Input value={c.name} placeholder={c.parsed.repo} onChange={(e) => onChange(c.id, { name: e.target.value })} />
          </div>
        </Flex>
      )}
    </Card>
  )
}

/** 添加课程弹窗（分三步）：粘贴链接 → 确认课程库 → 下载到本地 */
export default function AddCourseModal({ flow, hasToken, sshConfigured, onGoSettings }: Props): React.JSX.Element {
  const anyHttps = flow.rows.some((r) => r.parsed?.protocol === 'https')
  const anySsh = flow.rows.some((r) => r.parsed?.protocol === 'ssh')

  const footer =
    flow.step === 'input' ? (
      <>
        <Button onClick={flow.close}>取消</Button>
        <Button type="primary" disabled={!flow.canNext} onClick={flow.next}>
          下一步
        </Button>
      </>
    ) : flow.step === 'inspect' ? (
      <>
        <Button onClick={flow.back}>上一步</Button>
        <Button type="primary" disabled={!flow.canStart} onClick={flow.start}>
          开始添加
        </Button>
      </>
    ) : (
      <Button type="primary" disabled={flow.running} onClick={flow.close}>
        完成
      </Button>
    )

  return (
    <Modal
      open={flow.open}
      title="添加课程"
      width={640}
      footer={footer}
      closable={!flow.running}
      mask={{ closable: false }}
      onCancel={flow.close}
    >
      {flow.step === 'input' && (
        <Flex vertical gap={12}>
          <Typography.Text type="secondary">粘贴你自己的作业库（fork 出来的仓库）链接，一行一个，可以一次添加多门课。</Typography.Text>
          <Input.TextArea
            autoFocus
            value={flow.text}
            autoSize={{ minRows: 3, maxRows: 8 }}
            placeholder={'https://github.com/你的用户名/2026-PHY1\ngit@github.com:你的用户名/2026-Math1.git'}
            onChange={(e) => flow.setText(e.target.value)}
          />
          {flow.rows.length > 0 && (
            <Flex vertical gap={4}>
              {flow.rows.map((r, i) =>
                r.parsed ? (
                  <Typography.Text key={i} type={r.skip ? 'secondary' : undefined}>
                    <Tag>{PROTO_LABEL[r.parsed.protocol]} 链接</Tag>
                    {r.parsed.owner} / {r.parsed.repo}
                    {r.skip && ` · ${r.skip}`}
                  </Typography.Text>
                ) : (
                  <Typography.Text key={i} type="danger" ellipsis>
                    格式不对：{r.line}
                  </Typography.Text>
                )
              )}
            </Flex>
          )}
          {anyHttps && !hasToken && (
            <Alert
              type="warning"
              showIcon
              title="HTTPS 链接需要 GitHub Token 才能下载私有仓库，你还没有设置 Token"
              action={<Button size="small" onClick={onGoSettings}>去设置</Button>}
            />
          )}
          {anySsh && !sshConfigured && (
            <Alert
              type="info"
              showIcon
              title="SSH 链接将使用电脑上默认的 SSH 配置；如果还没有配置过 SSH 密钥，请先到设置里选择或生成"
              action={<Button size="small" onClick={onGoSettings}>去设置</Button>}
            />
          )}
        </Flex>
      )}

      {flow.step === 'inspect' && (
        <Flex vertical gap={12}>
          {flow.candidates.map((c) => (
            <InspectCard key={c.id} c={c} onChange={flow.updateCandidate} />
          ))}
        </Flex>
      )}

      {flow.step === 'adding' && (
        <Flex vertical gap={16}>
          {flow.candidates.map((c) => {
            const p = flow.progress[c.id]
            return (
              <div key={c.id}>
                <Typography.Text strong>{c.name.trim() || c.parsed.repo}</Typography.Text>
                <div>
                  {(!p || p.state === 'waiting') && <Typography.Text type="secondary">等待中</Typography.Text>}
                  {p?.state === 'skipped' && <Typography.Text type="secondary">已经添加过，跳过</Typography.Text>}
                  {p?.state === 'running' && (
                    <>
                      <Typography.Text type="secondary">{p.message}</Typography.Text>
                      {p.percent !== undefined && <Progress percent={p.percent} size="small" />}
                    </>
                  )}
                  {p?.state === 'done' && (
                    <Typography.Text type="success">
                      <CheckCircleFilled /> 已添加{p.assignments !== undefined && `，发现 ${p.assignments} 个作业`}
                    </Typography.Text>
                  )}
                  {p?.state === 'failed' && (
                    <>
                      <Typography.Text type="danger">添加失败：{p.error}</Typography.Text>
                      {p.detail && (
                        <details>
                          <summary>技术详情</summary>
                          <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 200, overflow: 'auto' }}>{p.detail}</pre>
                        </details>
                      )}
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </Flex>
      )}
    </Modal>
  )
}
