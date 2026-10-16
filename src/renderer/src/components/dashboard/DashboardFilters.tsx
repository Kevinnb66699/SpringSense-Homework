import { Flex, Switch, Tag, Typography } from 'antd'
import { shortCourseName } from '../CourseTag'

interface Props {
  courses: { id: string; name: string }[]
  /** 空 = 全部 */
  selected: string[]
  showHidden: boolean
  onSelectedChange(ids: string[]): void
  onShowHiddenChange(show: boolean): void
}

/** 课程筛选（多选 Tag）+ "显示已隐藏的项目"开关 */
export default function DashboardFilters({ courses, selected, showHidden, onSelectedChange, onShowHiddenChange }: Props): React.JSX.Element {
  const toggle = (id: string, checked: boolean): void =>
    onSelectedChange(checked ? [...selected, id] : selected.filter((x) => x !== id))
  return (
    <Flex align="center" gap={16} wrap>
      <Flex align="center" gap={4} wrap>
        <Tag.CheckableTag checked={selected.length === 0} onChange={() => onSelectedChange([])}>
          全部
        </Tag.CheckableTag>
        {courses.map((c) => (
          <Tag.CheckableTag key={c.id} checked={selected.includes(c.id)} onChange={(checked) => toggle(c.id, checked)}>
            {shortCourseName(c.name)}
          </Tag.CheckableTag>
        ))}
      </Flex>
      <Flex align="center" gap={6}>
        <Switch size="small" checked={showHidden} onChange={onShowHiddenChange} />
        <Typography.Text type="secondary">显示已隐藏的项目</Typography.Text>
      </Flex>
    </Flex>
  )
}
