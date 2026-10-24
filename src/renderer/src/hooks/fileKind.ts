// 工作区用到的路径与文件类型小工具（纯函数）。路径均为仓库内 posix 相对路径。
import type { FileNode } from '@shared/types'

export type PreviewKind = 'image' | 'pdf' | 'video' | 'audio'
/** 编辑区标签的内容类型；binary = 其它二进制文件 */
export type TabKind = 'markdown' | 'text' | PreviewKind | 'binary'

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'])
const VIDEO = new Set(['mp4', 'webm', 'mov'])
const AUDIO = new Set(['mp3', 'wav'])

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/** a/b/c.md → a/b；顶层文件 → '' */
export function parentDir(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name
}

/** path 等于 base 或位于 base 之下 */
export function isUnder(path: string, base: string): boolean {
  return path === base || path.startsWith(base + '/')
}

/** 文件树里 path 对应的节点 */
export function findNode(root: FileNode | null, path: string): FileNode | undefined {
  if (!root) return undefined
  if (root.path === path) return root
  for (const c of root.children ?? []) {
    if (path === c.path || path.startsWith(c.path + '/')) return findNode(c, path)
  }
  return undefined
}

export function extOf(path: string): string {
  const name = baseName(path)
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i + 1).toLowerCase() : ''
}

export function isMarkdownPath(path: string): boolean {
  const ext = extOf(path)
  return ext === 'md' || ext === 'markdown'
}

export function isImagePath(path: string): boolean {
  return IMAGE.has(extOf(path))
}

/** 按扩展名直接预览（不读取内容）的类型；其它文件需要读取后才知道是文本还是二进制 */
export function previewKindOf(path: string): PreviewKind | null {
  const ext = extOf(path)
  if (IMAGE.has(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (VIDEO.has(ext)) return 'video'
  if (AUDIO.has(ext)) return 'audio'
  return null
}

export function imageMimeOf(path: string): string {
  const ext = extOf(path)
  if (ext === 'svg') return 'image/svg+xml'
  if (ext === 'jpg') return 'image/jpeg'
  return `image/${ext || 'png'}`
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
