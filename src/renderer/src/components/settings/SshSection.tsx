import { useEffect, useState } from 'react'
import { Alert, Button, Card, Flex, Radio, Select, Space, Typography } from 'antd'
import type { SettingsView, SshKeyInfo, SshMode } from '@shared/types'
import { useBusy } from './useBusy'

type CheckResult = { ok: boolean; message: string; settingsUrl?: string }

interface Props {
  ssh: SettingsView['ssh']
  keys: SshKeyInfo[]
  onUseKey(privatePath: string | null): Promise<boolean>
  onGenerate(): Promise<boolean>
  /** 失败（抛错）时返回 null */
  onUpload(): Promise<CheckResult | null>
  onTest(): Promise<CheckResult | null>
  onOpenUrl(url: string): void
}

const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p

export default function SshSection({ ssh, keys, onUseKey, onGenerate, onUpload, onTest, onOpenUrl }: Props): React.JSX.Element {
  // "使用已有密钥"在选中具体密钥前只是界面状态
  const [mode, setMode] = useState<SshMode>(ssh.mode)
  const [result, setResult] = useState<CheckResult | null>(null)
  const [busy, run] = useBusy()
  useEffect(() => setMode(ssh.mode), [ssh.mode])

  const changeMode = async (m: SshMode): Promise<void> => {
    setMode(m)
    setResult(null)
    if (m === 'existing') return
    const ok = await run('mode', () => (m === 'default' ? onUseKey(null) : onGenerate()))
    if (!ok) setMode(ssh.mode)
  }

  return (
    <Card title="SSH 密钥（SSH 链接的课程使用）">
      <Flex vertical gap={12}>
        <Radio.Group
          value={mode}
          disabled={!!busy}
          onChange={(e) => void changeMode(e.target.value as SshMode)}
          options={[
            { value: 'default', label: '使用系统默认 SSH 配置' },
            { value: 'existing', label: '使用已有密钥' },
            { value: 'generated', label: '生成应用专用密钥' }
          ]}
        />
        {mode === 'existing' && (
          <Select
            style={{ maxWidth: 520 }}
            placeholder={keys.length > 0 ? '选择 ~/.ssh 下的密钥' : '没有找到 ~/.ssh 下的密钥'}
            value={ssh.mode === 'existing' ? ssh.keyPath : undefined}
            disabled={!!busy}
            onChange={(path: string) => {
              setResult(null)
              void run('mode', () => onUseKey(path))
            }}
            options={keys.map((k) => ({
              value: k.privatePath,
              label: [baseName(k.privatePath), k.type, k.comment].filter(Boolean).join(' · ')
            }))}
          />
        )}
        {busy === 'mode' && <Typography.Text type="secondary">正在保存…</Typography.Text>}
        {ssh.publicKey && (
          <div>
            <Typography.Text type="secondary">公钥{ssh.keyPath && `（${ssh.keyPath}.pub）`}</Typography.Text>
            <Typography.Paragraph
              copyable={{ text: ssh.publicKey }}
              style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all', marginBottom: 0 }}
            >
              {ssh.publicKey}
            </Typography.Paragraph>
          </div>
        )}
        <Space wrap>
          <Button
            disabled={!ssh.publicKey || !!busy}
            loading={busy === 'upload'}
            onClick={() => void run('upload', onUpload).then(setResult)}
          >
            上传到 GitHub
          </Button>
          <Button disabled={!!busy} loading={busy === 'test'} onClick={() => void run('test', onTest).then(setResult)}>
            测试连接
          </Button>
        </Space>
        {result && (
          <Alert
            type={result.ok ? 'success' : 'error'}
            showIcon
            title={result.message}
            action={
              result.settingsUrl && (
                <Button size="small" onClick={() => onOpenUrl(result.settingsUrl!)}>
                  打开 GitHub SSH 设置页
                </Button>
              )
            }
          />
        )}
        <Typography.Text type="secondary">上传公钥需要 Token 有 admin:public_key 权限；没有权限时可以复制公钥，在 GitHub 网页上手动添加。</Typography.Text>
      </Flex>
    </Card>
  )
}
