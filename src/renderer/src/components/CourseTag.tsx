import { Tag } from 'antd'

const PALETTE = ['#1677ff', '#13c2c2', '#722ed1', '#eb2f96', '#fa8c16', '#52c41a', '#2f54eb', '#a0d911']

/** 同一课程固定颜色（按 courseId 哈希） */
export function courseColor(courseId: string): string {
  let h = 0
  for (const ch of courseId) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return PALETTE[h % PALETTE.length]
}

/** 2026-PHY1 → PHY1 */
export function shortCourseName(name: string): string {
  return name.replace(/^\d{4}-/, '')
}

export default function CourseTag({ courseId, name }: { courseId: string; name: string }): React.JSX.Element {
  return (
    <Tag color={courseColor(courseId)} style={{ marginInlineEnd: 0 }}>
      {shortCourseName(name)}
    </Tag>
  )
}
