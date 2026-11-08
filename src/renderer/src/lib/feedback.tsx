import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { App } from 'antd'
import dayjs from 'dayjs'
import { create } from 'zustand'
import ErrorDetailDialog, { type ErrorDetailDialogProps } from '../ui/ErrorDetailDialog'
import { IconCheck, IconUndo, IconX } from '../ui/icons'
import { useSettings } from '../store/settings'
import { ApiError } from './api'

/** 轻提示停留时间（秒）：成功 3、警告 5、错误 8；警告和错误可以手动关 */
const DURATION = { success: 3, warning: 5, error: 8 } as const
type ToastType = keyof typeof DURATION

export interface ToastOptions {
  /** 提示里的一个按钮（如「去提交」「查看详情」），点了之后提示收起 */
  action?: { label: string; onClick(): void }
  /** 停留秒数，默认按类型 */
  duration?: number
  /** 提示到时间收起了：如「撤销」不再能点之后做的事（点了按钮、点 ✕ 关掉、被后来的提示挤掉时不会调用） */
  onClose?(): void
  /** 同一个 key 的提示只有一条：新的出来时还显示着的那条收起（各有出来、收起的动画，不在原地换字）；dismiss(key) 收起它 */
  key?: string
}

export interface ErrorOptions {
  /** 出错的课程：错误详情里显示课程标签 */
  courseId?: string
  courseName?: string
  /** 课程标签后面的说明，如「物理 I · assignment-03」 */
  context?: string
  /** 错误详情里的小提示 */
  tip?: string
  /** 错误详情的主按钮（重试推送 / 重试同步…）；不传时认证类错误给「去设置」 */
  retry?: { label: string; onClick(): unknown }
  /** 直接打开错误详情（用户已经点了「查看详情」），不再弹轻提示 */
  openDetail?: boolean
}

export interface ConfirmOptions {
  title: string
  content: React.ReactNode
  okText?: string
  cancelText?: string
  danger?: boolean
  /** 会被影响的东西：灰底框里的一行标题 + 一行说明（如提交说明 + 时间 · 文件数 · sha） */
  subject?: { title: React.ReactNode; meta?: React.ReactNode }
  /** 图标；不传时按标题猜（撤回 → undo，移除 / 删除 / 废纸篓 → trash，其它 → warning） */
  icon?: 'warning' | 'undo' | 'trash'
}

export interface Feedback {
  success(text: React.ReactNode, opts?: ToastOptions): void
  warning(text: React.ReactNode, opts?: ToastOptions): void
  /** 一句话的错误提示；带 git 原始输出（ApiError.detail）时附「查看详情」打开错误详情弹窗 */
  error(err: unknown, title?: string, opts?: ErrorOptions): void
  /** 危险操作确认：焦点默认在「取消」，Esc 取消，点遮罩不关 */
  confirm(opts: ConfirmOptions): Promise<boolean>
  /** 收起 key 的那条提示（见 ToastOptions.key；已经收起了就什么都不做） */
  dismiss(key: string): void
}

// ---------------- 错误详情 ----------------

type DetailEntry = Omit<ErrorDetailDialogProps, 'open' | 'onClose' | 'primary' | 'defaultTechOpen'> & {
  retry?: ErrorOptions['retry']
  /** 认证类错误没有重试按钮时，主按钮是「去设置」 */
  goSettings?: boolean
}

const useErrorDetail = create<{ entry: DetailEntry | null; open: boolean }>()(() => ({ entry: null, open: false }))

const DEFAULT_TITLE = '操作失败'

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function kindOf(text: string): DetailEntry['kind'] {
  if (/认证|Token|权限|SSH|publickey|密钥/i.test(text)) return 'auth'
  // 「网络共享盘」说的是文件夹在哪里（git 不信任这个文件夹），不是连不上网
  if (/网络(?!共享)|超时|连不上|resolve host|unable to access|timed out/i.test(text)) return 'network'
  return 'error'
}

function gitLabel(): string | null {
  const g = useSettings.getState().view?.git
  if (!g) return null
  if (g.source === 'system') return g.systemVersion ? `系统 Git ${g.systemVersion}` : '系统 Git'
  return g.bundledVersion ? `内置 Git ${g.bundledVersion}` : '内置 Git'
}

/** 把错误整理成错误详情弹窗的内容；detail 形如「$ git push …\n<输出>」 */
function detailEntry(err: unknown, title: string | undefined, opts: ErrorOptions = {}): DetailEntry {
  const text = errorText(err)
  const detail = err instanceof ApiError ? err.detail : undefined
  let command: string | undefined
  let output = detail
  if (detail?.startsWith('$ ')) {
    const i = detail.indexOf('\n')
    command = i < 0 ? detail : detail.slice(0, i)
    output = i < 0 ? undefined : detail.slice(i + 1)
  }
  const kind = kindOf(`${text}\n${detail ?? ''}`)
  return {
    title: title ?? DEFAULT_TITLE,
    message: text,
    tip: opts.tip ?? (kind === 'network' ? '可以先用浏览器打开 github.com，看看能不能访问。' : undefined),
    courseId: opts.courseId,
    courseName: opts.courseName,
    context: opts.context,
    command,
    output,
    meta: [dayjs().format('YYYY-MM-DD HH:mm:ss'), gitLabel()].filter(Boolean).join(' · '),
    kind,
    retry: opts.retry,
    goSettings: !opts.retry && kind === 'auth'
  }
}

/** 直接打开错误详情弹窗（看板横幅、刷新弹层里的「查看详情 / 详情」） */
export function openErrorDetail(err: unknown, title?: string, opts?: ErrorOptions): void {
  useErrorDetail.setState({ entry: detailEntry(err, title, opts), open: true })
}

/** 错误详情弹窗的挂载点，放在路由里面一次（App.tsx） */
export function FeedbackHost(): React.JSX.Element | null {
  const { entry, open } = useErrorDetail()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  if (!entry) return null
  const close = (): void => useErrorDetail.setState({ open: false })
  const { retry, goSettings, ...props } = entry
  const primary = retry
    ? {
        label: retry.label,
        loading: busy,
        onClick: async () => {
          setBusy(true)
          try {
            await retry.onClick()
          } finally {
            setBusy(false)
            close()
          }
        }
      }
    : goSettings
      ? {
          label: '去设置',
          onClick: () => {
            close()
            navigate('/settings')
          }
        }
      : undefined
  return <ErrorDetailDialog {...props} open={open} primary={primary} onClose={close} />
}

// ---------------- 图标 ----------------

function IconBang({ size = 13 }: { size?: number }): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" aria-hidden="true">
      <path d="M12 6v8" />
      <path d="M12 18.5h.01" />
    </svg>
  )
}

function IconTriangle(): React.JSX.Element {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  )
}

function IconTrash(): React.JSX.Element {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </svg>
  )
}

const TOAST_ICON: Record<ToastType, React.ReactNode> = {
  success: <IconCheck size={13} strokeWidth={3} />,
  warning: <IconBang />,
  error: <IconX size={12} strokeWidth={3.2} />
}

function confirmIcon(o: ConfirmOptions): React.ReactNode {
  const icon = o.icon ?? (/撤回/.test(o.title) ? 'undo' : /移除|删除|废纸篓/.test(o.title) ? 'trash' : 'warning')
  return icon === 'undo' ? <IconUndo size={18} strokeWidth={2.2} /> : icon === 'trash' ? <IconTrash /> : <IconTriangle />
}

// ---------------- useFeedback ----------------

let toastSeq = 0
/** 带 key 的提示（见 ToastOptions.key）：每个 key 现在显示着的是哪一条 */
const keyedToasts = new Map<string, string>()

/** 统一的用户反馈：轻提示（成功 / 警告 / 错误）、错误详情、危险操作确认 */
export function useFeedback(): Feedback {
  const { message, modal } = App.useApp()
  return useMemo(() => {
    const toast = (type: ToastType, text: React.ReactNode, opts: ToastOptions = {}): void => {
      const key = `ss-toast-${++toastSeq}`
      if (opts.key) {
        const old = keyedToasts.get(opts.key)
        if (old) message.destroy(old)
        keyedToasts.set(opts.key, key)
      }
      const close = (): void => message.destroy(key)
      void message.open({
        key,
        type,
        duration: opts.duration ?? DURATION[type],
        onClose: opts.onClose,
        className: 'ss-toast-notice',
        icon: <span className={`ss-toast-icon ss-toast-icon-${type}`}>{TOAST_ICON[type]}</span>,
        content: (
          <span className="ss-toast" role={type === 'error' ? 'alert' : 'status'}>
            <span className="ss-toast-text">{text}</span>
            {opts.action && (
              <button
                type="button"
                className="ss-toast-action"
                onClick={() => {
                  close()
                  opts.action?.onClick()
                }}
              >
                {opts.action.label}
              </button>
            )}
            {type !== 'success' && (
              <button type="button" className="ss-toast-close" aria-label="关闭提示" onClick={close}>
                <IconX size={14} strokeWidth={2.2} />
              </button>
            )}
          </span>
        )
      })
    }

    return {
      success: (text, opts) => toast('success', text, opts),
      warning: (text, opts) => toast('warning', text, opts),
      error(err, title, opts = {}) {
        if (opts.openDetail) return openErrorDetail(err, title, opts)
        const text = errorText(err)
        const shown = title && title !== DEFAULT_TITLE && title !== text && !text.startsWith(title) ? `${title}：${text}` : text
        const detail = err instanceof ApiError ? err.detail : undefined
        toast('error', shown, detail ? { action: { label: '查看详情', onClick: () => openErrorDetail(err, title, opts) } } : {})
      },
      confirm: (o) =>
        new Promise((resolve) => {
          modal.confirm({
            className: 'ss-confirm',
            width: o.subject ? 460 : 440,
            icon: <span className={`ss-confirm-icon${o.danger ? ' ss-confirm-icon-danger' : ''}`}>{confirmIcon(o)}</span>,
            title: o.title,
            content: (
              <>
                {o.subject && (
                  <div className="ss-confirm-subject">
                    <div className="ss-confirm-subject-title">{o.subject.title}</div>
                    {o.subject.meta && <div className="ss-confirm-subject-meta">{o.subject.meta}</div>}
                  </div>
                )}
                <div className="ss-confirm-text">{o.content}</div>
              </>
            ),
            okText: o.okText ?? '确定',
            cancelText: o.cancelText ?? '取消',
            okButtonProps: { danger: o.danger },
            autoFocusButton: 'cancel',
            maskClosable: false,
            keyboard: true,
            onOk: () => resolve(true),
            onCancel: () => resolve(false)
          })
        }),
      dismiss(key) {
        const shown = keyedToasts.get(key)
        if (shown) message.destroy(shown)
        keyedToasts.delete(key)
      }
    }
  }, [message, modal])
}
