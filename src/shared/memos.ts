// 备忘录：主进程和界面共用的常量和排序
import type { Memo } from './types'

/** 标题最多多少字 */
export const MEMO_TITLE_MAX = 200
/** 内容最多多少字 */
export const MEMO_CONTENT_MAX = 20000
/** 一条备忘最多几张图片 */
export const MEMO_IMAGES_MAX = 20
/** 一张图片最大多少字节 */
export const MEMO_IMAGE_MAX_BYTES = 20 * 1024 * 1024

const time = (iso: string | null | undefined): number => (iso ? Date.parse(iso) || 0 : 0)

/** 打勾的时间：旧版本打的勾没有 doneAt，按最后改的时间算 */
export const doneTime = (m: Memo): number => time(m.doneAt ?? m.updatedAt)

/**
 * 列表的顺序：没完成的在前，按新建的先后（早的在前，新记的接在最后；设了提醒也不挪地方），已完成的在后（最近完成的在前）。
 * 时间一样的照原来的先后（文件里的顺序就是新建的顺序）
 */
export function sortMemos(list: readonly Memo[]): Memo[] {
  return [...list].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1
    if (a.done) return doneTime(b) - doneTime(a)
    return time(a.createdAt) - time(b.createdAt)
  })
}

/** 提示里的图片名：去掉换行等看不见的字符，太长的截短；没有名字（截图）的叫「这张图片」 */
export function memoImageLabel(name: unknown): string {
  const clean = typeof name === 'string' ? name.replace(/[\0-\x1f\x7f]+/g, ' ').trim() : ''
  if (!clean || /^image\.(png|jpe?g|gif|webp)$/i.test(clean)) return '这张图片'
  return `「${clean.length > 40 ? `${clean.slice(0, 40)}…` : clean}」`
}

/** 大小：往上取一位小数，刚过 20MB 的显示 20.1 而不是 20.0 */
const mb = (n: number): string => (Math.ceil((n / 1024 / 1024) * 10) / 10).toFixed(1)

/** 图片太大了 */
export function memoImageTooBig(name: unknown, size: number): string {
  return `${memoImageLabel(name)}有 ${mb(size)} MB，一张图片最多 ${MEMO_IMAGE_MAX_BYTES / 1024 / 1024} MB，没有加上`
}

/** 这条备忘的图片满了：skipped = 有几张因此没加上 */
export function memoImagesFull(skipped: number): string {
  return `一条备忘最多 ${MEMO_IMAGES_MAX} 张图片，有 ${skipped} 张没有加上`
}
