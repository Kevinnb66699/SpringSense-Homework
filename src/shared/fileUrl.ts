/** 自定义协议：渲染进程通过 hwfile://repo/<courseId>/<path> 读取课程仓库里的文件（图片/PDF/视频预览） */
export const FILE_SCHEME = 'hwfile'

export function toFileUrl(courseId: string, path: string): string {
  const encoded = path
    .split('/')
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
    .join('/')
  return `${FILE_SCHEME}://repo/${encodeURIComponent(courseId)}/${encoded}`
}

/** 把 hwfile URL 解析回 courseId 与仓库内相对路径；不合法返回 null */
export function fromFileUrl(url: string): { courseId: string; path: string } | null {
  const prefix = `${FILE_SCHEME}://repo/`
  if (!url.startsWith(prefix)) return null
  const rest = url.slice(prefix.length).split(/[?#]/)[0]
  const [rawId, ...segs] = rest.split('/')
  if (!rawId) return null
  try {
    return { courseId: decodeURIComponent(rawId), path: segs.map((s) => decodeURIComponent(s)).join('/') }
  } catch {
    return null
  }
}

/** 作业文件夹（顶层目录）：assignment-03/sub/a.md → assignment-03 */
export function topDirOf(path: string): string {
  return path.split('/').filter(Boolean)[0] ?? ''
}
