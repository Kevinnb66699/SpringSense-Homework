// 备忘录里的图片文件：只存在这台电脑上（userData/memo-images/<备忘的 id>/<随机名>.<类型>），不进作业库。
// 文件名由这里起（随机 + 按内容认出来的类型，不用拿来的名字），memos.json 里每条备忘的 images 只记文件名；
// 界面用 hwfile://memo/<id>/<文件名> 显示（memos.ts 的 serveMemoImage 先查这条备忘列着这张，再从这里读）。
// 这里只管文件，不读 memos.json：哪些在用、什么时候删由 memos.ts 决定。都用同步的读写：和改 memos.json 之间不会插进别的操作
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MEMO_IMAGE_MAX_BYTES, memoImageLabel, memoImageTooBig } from '@shared/memos'
import type { AppContext } from './context'

export type MemoImageType = 'png' | 'jpg' | 'gif' | 'webp'

/** 能放图片的备忘 id（就是文件夹名）：应用新建的都是 UUID；手动改过 memos.json、不是这样的不能加图片（不能拿它拼路径） */
export const MEMO_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
/** 这里起的图片文件名；别的名字（Finder 的 .DS_Store、以后的版本放的东西）一律不读、不删 */
export const MEMO_IMAGE_RE = /^[A-Za-z0-9_-]{1,64}\.(png|jpg|gif|webp)$/

const MIME: Record<MemoImageType, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }
/** iPhone 照片（HEIC / HEIF）文件头里的品牌 */
const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs', 'mif1', 'msf1'])

export function memoImagesRoot(ctx: AppContext): string {
  return join(ctx.paths.userData, 'memo-images')
}

/** 按文件开头的几个字节认出是哪种图片（不看文件名，也不信渲染进程说的类型）；heic = iPhone 的照片格式；别的返回 null */
export function sniffImage(b: Uint8Array): MemoImageType | 'heic' | null {
  const ascii = (from: number, to: number): string => (b.length >= to ? String.fromCharCode(...b.subarray(from, to)) : '')
  if (b[0] === 0x89 && ascii(1, 8) === 'PNG\r\n\x1a\n') return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return 'gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp'
  if (ascii(4, 8) === 'ftyp' && HEIF_BRANDS.has(ascii(8, 12))) return 'heic'
  return null
}

/** 能不能存：能就是图片的类型，不能是给用户看的原因（name 是拿来的文件名，只用在提示里） */
export function checkMemoImage(name: unknown, data: Uint8Array): { type: MemoImageType } | { problem: string } {
  const label = memoImageLabel(name)
  if (data.length > MEMO_IMAGE_MAX_BYTES) return { problem: memoImageTooBig(name, data.length) }
  if (!data.length) return { problem: `${label}是空的，没有加上` }
  const type = sniffImage(data)
  if (type === 'heic') return { problem: `${label}是 HEIC 格式（iPhone 的照片），这里显示不了。请先在「照片」或「预览」里导出成 JPEG 再加` }
  if (!type) return { problem: `${label}不是 PNG、JPG、GIF 或 WebP 图片，没有加上` }
  return { type }
}

/** 存一张检查过的图片，返回起好的文件名 */
export function writeMemoImage(ctx: AppContext, memoId: string, type: MemoImageType, data: Uint8Array): string {
  if (!MEMO_ID_RE.test(memoId)) throw new Error(`备忘的 id 不能当文件夹名：${memoId}`)
  const dir = join(memoImagesRoot(ctx), memoId)
  mkdirSync(dir, { recursive: true })
  const name = `${randomBytes(8).toString('hex')}.${type}`
  writeFileSync(join(dir, name), data, { flag: 'wx' })
  return name
}

/** 删掉一张（name）或者这条备忘的全部图片；不在了也算删好了，删不掉只记日志（下次启动时再清理） */
export function removeMemoImages(ctx: AppContext, memoId: string, name?: string): void {
  if (!MEMO_ID_RE.test(memoId) || (name !== undefined && !MEMO_IMAGE_RE.test(name))) return
  const target = join(memoImagesRoot(ctx), memoId, ...(name === undefined ? [] : [name]))
  try {
    rmSync(target, { recursive: name === undefined, force: true })
  } catch (err) {
    console.error(`[memos] 删不掉图片 ${target}:`, err)
  }
}

/** 读一张图片给界面显示：只读这里起的名字、普通的文件和文件夹（不跟着符号链接走）；没有返回 null */
export function readMemoImage(ctx: AppContext, memoId: string, name: string): { data: Buffer; mime: string } | null {
  const m = MEMO_IMAGE_RE.exec(name)
  if (!m || !MEMO_ID_RE.test(memoId)) return null
  const dir = join(memoImagesRoot(ctx), memoId)
  const file = join(dir, name)
  try {
    if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile()) return null
    return { data: readFileSync(file), mime: MIME[m[1] as MemoImageType] }
  } catch {
    return null
  }
}

/**
 * 删掉不用了的图片：keep(id) = 这条备忘的文件夹要不要留，keep(id, name) = 这张要不要留。
 * 名字不是这里起的文件夹、文件不碰；文件夹本身是符号链接的也不进去
 */
export function sweepMemoImages(ctx: AppContext, keep: (memoId: string, name?: string) => boolean): void {
  const root = memoImagesRoot(ctx)
  let dirs: string[]
  try {
    dirs = readdirSync(root)
  } catch {
    return
  }
  for (const id of dirs) {
    if (!MEMO_ID_RE.test(id)) continue
    const dir = join(root, id)
    try {
      if (!lstatSync(dir).isDirectory()) continue
      if (!keep(id)) {
        rmSync(dir, { recursive: true, force: true })
        continue
      }
      for (const name of readdirSync(dir)) if (MEMO_IMAGE_RE.test(name) && !keep(id, name)) rmSync(join(dir, name), { force: true })
    } catch (err) {
      console.error(`[memos] 清理图片 ${dir} 出错:`, err)
    }
  }
}
