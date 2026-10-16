import { useEffect, useState } from 'react'
import { Alert, Button, Card, Flex, Input, Space, Typography } from 'antd'
import type { SettingsView } from '@shared/types'
import { useBusy } from './useBusy'

interface Props {
  deepseek: SettingsView['deepseek']
  /** apiKey: undefined = 不变，null = 清除 */
  onSave(opts: { apiKey?: string | null; model?: string }): Promise<boolean>
  /** 失败（抛错）时返回 null */
  onTest(): Promise<{ ok: boolean; message: string } | null>
}

export default function DeepseekSection({ deepseek, onSave, onTest }: Props): React.JSX.Element {
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState(deepseek.model)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [busy, run] = useBusy()
  useEffect(() => setModel(deepseek.model), [deepseek.model])

  const newModel = model.trim() && model.trim() !== deepseek.model ? model.trim() : undefined
  const changed = !!apiKey.trim() || !!newModel
  const save = async (): Promise<void> => {
    setResult(null)
    const ok = await run('save', () => onSave({ apiKey: apiKey.trim() || undefined, model: newModel }))
    if (ok) setApiKey('')
  }

  return (
    <Card title="DeepSeek（识别截止时间）">
      <Flex vertical gap={12} style={{ maxWidth: 520 }}>
        <div>
          <Typography.Text>API Key</Typography.Text>
          <Input.Password
            value={apiKey}
            placeholder={deepseek.hasKey ? '已保存（留空则不修改）' : '粘贴 DeepSeek API Key'}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </div>
        <div>
          <Typography.Text>模型</Typography.Text>
          <Input value={model} placeholder="deepseek-chat" onChange={(e) => setModel(e.target.value)} />
        </div>
        <Space wrap>
          <Button type="primary" disabled={!changed || !!busy} loading={busy === 'save'} onClick={() => void save()}>
            保存
          </Button>
          <Button
            disabled={!deepseek.hasKey || !!busy}
            loading={busy === 'test'}
            onClick={() => {
              setResult(null)
              void run('test', onTest).then(setResult)
            }}
          >
            测试
          </Button>
          {deepseek.hasKey && (
            <Button
              danger
              disabled={!!busy}
              loading={busy === 'clear'}
              onClick={() => {
                setResult(null)
                void run('clear', () => onSave({ apiKey: null }))
              }}
            >
              清除 Key
            </Button>
          )}
        </Space>
        {result && <Alert type={result.ok ? 'success' : 'error'} showIcon title={result.message} />}
        <Typography.Text type="secondary">用于从作业说明里识别截止时间和提交要求。未配置时用规则识别截止时间，准确度较低。</Typography.Text>
      </Flex>
    </Card>
  )
}
