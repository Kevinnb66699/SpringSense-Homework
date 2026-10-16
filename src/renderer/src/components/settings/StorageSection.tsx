import { Button, Card, Flex, Typography } from 'antd'
import { FolderOpenOutlined } from '@ant-design/icons'

interface Props {
  reposRoot: string
  /** 没有可定位的课程目录时不提供 */
  onReveal?: () => void
}

export default function StorageSection({ reposRoot, onReveal }: Props): React.JSX.Element {
  return (
    <Card title="存储位置">
      <Flex align="center" gap={12} wrap>
        <Typography.Text type="secondary">课程文件保存在</Typography.Text>
        <Typography.Text copyable code>
          {reposRoot}
        </Typography.Text>
        {onReveal && (
          <Button size="small" icon={<FolderOpenOutlined />} onClick={onReveal}>
            在 Finder 中打开
          </Button>
        )}
      </Flex>
    </Card>
  )
}
