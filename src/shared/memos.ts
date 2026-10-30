// 备忘录：主进程和界面共用的常量和排序
import type { Memo } from './types'

/** 标题最多多少字 */
export const MEMO_TITLE_MAX = 200
/** 内容最多多少字 */
export const MEMO_CONTENT_MAX = 20000

const time = (iso: string | null | undefined): number => (iso ? Date.parse(iso) || 0 : 0)

/**
 * 列表的顺序：没完成的在前，按新建的先后（早的在前，新记的接在最后；设了提醒也不挪地方），已完成的在后（最近改过的在前）。
 * 时间一样的照原来的先后（文件里的顺序就是新建的顺序）
 */
export function sortMemos(list: readonly Memo[]): Memo[] {
  return [...list].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1
    if (a.done) return time(b.updatedAt) - time(a.updatedAt)
    return time(a.createdAt) - time(b.createdAt)
  })
}
