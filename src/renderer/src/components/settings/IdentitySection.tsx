import { useEffect, useState } from 'react'
import { Button, Card, Flex, Input, Typography } from 'antd'
import type { SettingsView } from '@shared/types'
import { useBusy } from './useBusy'

interface Props {
  identity: SettingsView['identity']
  onSave(identity: { name: string; email: string }): Promise<boolean>
}

export default function IdentitySection({ identity, onSave }: Props): React.JSX.Element {
  const [name, setName] = useState(identity.name ?? '')
  const [email, setEmail] = useState(identity.email ?? '')
  const [busy, run] = useBusy()
  useEffect(() => {
    setName(identity.name ?? '')
    setEmail(identity.email ?? '')
  }, [identity.name, identity.email])

  const changed = name.trim() !== (identity.name ?? '') || email.trim() !== (identity.email ?? '')
  return (
    <Card title="提交身份">
      <Flex vertical gap={12} style={{ maxWidth: 520 }}>
        <div>
          <Typography.Text>姓名</Typography.Text>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Typography.Text>邮箱</Typography.Text>
          <Input value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <Button
            type="primary"
            disabled={!changed || !name.trim() || !email.trim() || !!busy}
            loading={busy === 'save'}
            onClick={() => void run('save', () => onSave({ name: name.trim(), email: email.trim() }))}
          >
            保存
          </Button>
        </div>
        <Typography.Text type="secondary">会写在你的每一次提交记录里；连接 GitHub 时如果还没填写，会自动取自 GitHub 账号。</Typography.Text>
      </Flex>
    </Card>
  )
}
