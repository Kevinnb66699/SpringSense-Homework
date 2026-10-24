// 备忘录：主进程和界面共用的常量和排序
import type { Memo } from './types'

/** 标题最多多少字 */
export const MEMO_TITLE_MAX = 200
/** 内容最多多少字 */
export const MEMO_CONTENT_MAX = 20000

const time = (iso: string | null | undefined): number => (iso ? Date.parse(iso) || 0 : 0)

/** 列表的顺序：没完成的在前（有提醒的按提醒时间，早的在前；没有提醒的新建的在前），已完成的在后（最近改过的在前） */
export function sortMemos(list: readonly Memo[]): Memo[] {
  return [...list].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1
    if (a.done) return time(b.updatedAt) - time(a.updatedAt) || a.title.localeCompare(b.title)
    if (!!a.remindAt !== !!b.remindAt) return a.remindAt ? -1 : 1
    return time(a.remindAt) - time(b.remindAt) || time(b.createdAt) - time(a.createdAt) || a.title.localeCompare(b.title)
  })
}
