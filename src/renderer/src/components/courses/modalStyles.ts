import type { ModalProps } from 'antd'

// antd Modal 的内边距用内联样式覆盖（CSS Modules 的单个类压不过 antd 的选择器）

/** 标题区 + 内容区 + 浅底页脚（编辑课程、添加课程） */
export function panelModalStyles(pad: number, header: string, body: string): NonNullable<ModalProps['styles']> {
  return {
    container: { padding: 0, overflow: 'hidden' },
    header: { padding: header, margin: 0 },
    body: { padding: body },
    footer: {
      margin: 0,
      padding: `14px ${pad}px`,
      borderTop: '1px solid var(--ss-divider)',
      background: 'var(--ss-surface-muted)'
    },
    close: { top: 16, insetInlineEnd: 14, width: 32, height: 32 }
  }
}

/** 危险操作确认：左边红色图标，标题和正文都往右缩进 */
export const dangerModalStyles: NonNullable<ModalProps['styles']> = {
  container: { position: 'relative', padding: 0 },
  header: { padding: '22px 24px 0 74px', margin: 0 },
  body: { padding: '10px 24px 0 74px' },
  footer: { margin: 0, padding: '20px 24px' }
}
