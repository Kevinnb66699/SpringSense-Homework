import { useState } from 'react'
import { Button, Card, Flex, Input, Space, Typography } from 'antd'
import { GithubOutlined } from '@ant-design/icons'
import type { SettingsView } from '@shared/types'
import { useBusy } from './useBusy'

interface Props {
  github: SettingsView['github']
  onSaveToken(token: string): Promise<boolean>
  onImportGh(): Promise<boolean>
  onDisconnect(): Promise<boolean>
}

export default function GithubSection({ github, onSaveToken, onImportGh, onDisconnect }: Props): React.JSX.Element {
  const [token, setToken] = useState('')
  const [busy, run] = useBusy()

  return (
    <Card title="GitHub 账号">
      <Flex vertical gap={12}>
        {github.hasToken ? (
          <Flex vertical>
            <Typography.Text strong>
              <GithubOutlined /> 已连接 @{github.login}
            </Typography.Text>
            <Typography.Text type="secondary">
              权限：{github.scopes.length > 0 ? github.scopes.join(', ') : '（未知）'}
              {github.tokenSource && ` · 来源：${github.tokenSource === 'gh' ? 'GitHub CLI' : '手动填写'}`}
            </Typography.Text>
          </Flex>
        ) : (
          <Typography.Text type="secondary">未连接</Typography.Text>
        )}
        <Space.Compact style={{ maxWidth: 520 }}>
          <Input.Password
            value={token}
            placeholder={github.hasToken ? '输入新的 Token 以替换' : '粘贴 GitHub Personal Access Token'}
            onChange={(e) => setToken(e.target.value)}
          />
          <Button
            type="primary"
            disabled={!token.trim() || !!busy}
            loading={busy === 'save'}
            onClick={() => void run('save', () => onSaveToken(token.trim())).then((ok) => ok && setToken(''))}
          >
            保存并验证
          </Button>
        </Space.Compact>
        <Space wrap>
          <Button disabled={!!busy} loading={busy === 'gh'} onClick={() => void run('gh', onImportGh)}>
            从 GitHub CLI (gh) 一键导入
          </Button>
          {github.hasToken && (
            <Button danger disabled={!!busy} loading={busy === 'clear'} onClick={() => void run('clear', onDisconnect)}>
              断开
            </Button>
          )}
        </Space>
        <Typography.Text type="secondary">HTTPS 链接的课程用它拉取和推送；Token 加密保存在本机。</Typography.Text>
      </Flex>
    </Card>
  )
}
