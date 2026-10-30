import { api } from '../../lib/api'
import type { Feedback } from '../../lib/feedback'
import { findAnchor, scrollToAnchor, type LinkTarget } from './markdownLinks'

const BLOCKED_LINK = '这个链接不能在应用里打开'

interface FollowOptions {
  /** 在这里找 #锚点（这个文档的渲染结果） */
  root: HTMLElement | null
  /** 打开仓库里的文件（仓库内路径）；不传时提示打不开 */
  onOpenFile?(path: string): void
  feedback: Pick<Feedback, 'warning' | 'error'>
}

/**
 * 点了 Markdown 里的链接（resolveLink 的结果）：网页、邮件交给系统打开，#锚点 在文档里滚过去，仓库里的文件交给 onOpenFile；
 * 打不开的给一句提示，不会什么都不发生。应用窗口本身从不跳转
 */
export function followLink(target: LinkTarget | null, opts: FollowOptions): void {
  if (!target) return
  switch (target.kind) {
    case 'external':
      api.app.openExternal(target.url).catch((err) => opts.feedback.error(err, '打开链接失败'))
      return
    case 'anchor': {
      const el = opts.root && findAnchor(opts.root, target.id)
      if (el) scrollToAnchor(el)
      else opts.feedback.warning('文档里找不到这个链接指向的位置')
      return
    }
    case 'file':
      if (opts.onOpenFile) opts.onOpenFile(target.path)
      else opts.feedback.warning(BLOCKED_LINK)
      return
    default:
      opts.feedback.warning(BLOCKED_LINK)
  }
}
