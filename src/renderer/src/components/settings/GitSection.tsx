import { Card, Flex, Radio, Typography } from 'antd'
import type { GitSource, SettingsView } from '@shared/types'
import { useBusy } from './useBusy'

interface Props {
  git: SettingsView['git']
  onChange(source: GitSource): Promise<boolean>
}

export default function GitSection({ git, onChange }: Props): React.JSX.Element {
  const [busy, run] = useBusy()
  const system = git.systemPath ? [git.systemPath, git.systemVersion].filter(Boolean).join(' · ') : '未检测到'
  return (
    <Card title="Git">
      <Flex vertical gap={12}>
        <Radio.Group
          value={git.source}
          disabled={!!busy}
          onChange={(e) => void run('source', () => onChange(e.target.value as GitSource))}
          options={[
            { value: 'bundled', label: `内置 Git（推荐${git.bundledVersion ? `，${git.bundledVersion}` : ''}）` },
            { value: 'system', label: `系统 Git（${system}）` }
          ]}
        />
        <Typography.Text type="secondary">内置 Git 只在本应用内使用，不会影响电脑上已安装的 git。</Typography.Text>
      </Flex>
    </Card>
  )
}
