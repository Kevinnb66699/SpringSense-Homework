import { App, Typography } from 'antd'
import { ApiError } from './api'

/** 统一的用户反馈：成功提示、带"技术详情"的错误弹窗、危险操作确认 */
export function useFeedback(): {
  success(text: string): void
  warning(text: string): void
  error(err: unknown, title?: string): void
  confirm(opts: { title: string; content: React.ReactNode; okText?: string; danger?: boolean }): Promise<boolean>
} {
  const { message, modal } = App.useApp()
  return {
    success: (text) => void message.success(text),
    warning: (text) => void message.warning(text),
    error(err, title = '操作失败') {
      const text = err instanceof Error ? err.message : String(err)
      const detail = err instanceof ApiError ? err.detail : undefined
      if (!detail) {
        void message.error(text)
        return
      }
      modal.error({
        title,
        width: 560,
        content: (
          <>
            <Typography.Paragraph>{text}</Typography.Paragraph>
            <details>
              <summary>技术详情</summary>
              <Typography.Paragraph copyable={{ text: detail }}>
                <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 240, overflow: 'auto' }}>{detail}</pre>
              </Typography.Paragraph>
            </details>
          </>
        )
      })
    },
    confirm: ({ title, content, okText = '确定', danger }) =>
      new Promise((resolve) => {
        modal.confirm({
          title,
          content,
          okText,
          cancelText: '取消',
          okButtonProps: { danger },
          onOk: () => resolve(true),
          onCancel: () => resolve(false)
        })
      })
  }
}
