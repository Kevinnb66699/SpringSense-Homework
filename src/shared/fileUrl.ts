/** 自定义协议：渲染进程通过 hwfile://repo/<courseId>/<path> 读取课程仓库里的文件（图片/PDF/视频预览） */
export const FILE_SCHEME = 'hwfile'

const encodePath = (path: string): string =>
  path
    .split('/')
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
    .join('/')

export function toFileUrl(courseId: string, path: string): string {
  return `${FILE_SCHEME}://repo/${encodeURIComponent(courseId)}/${encodePath(path)}`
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

/** 同学文件（图片 / PDF）在应用里预览的大小上限；更大的请到 GitHub 网页上看 */
export const CLASSMATE_PREVIEW_MAX = 25 * 1024 * 1024
/** 同学的文本文件（Markdown、代码、数据）按文本读取的上限（和本地文件一样）；更大的不在应用里预览 */
export const CLASSMATE_TEXT_MAX = 5 * 1024 * 1024

/** 同学作业库里的文件（只读预览图片 / PDF）：hwfile://classmate/<courseId>/<同学的 GitHub 用户名>/<path>，由主进程从 GitHub 读取 */
export function toClassmateFileUrl(courseId: string, login: string, path: string): string {
  return `${FILE_SCHEME}://classmate/${encodeURIComponent(courseId)}/${encodeURIComponent(login)}/${encodePath(path)}`
}

/** 把同学文件的地址解析回 courseId、用户名与仓库内相对路径；不合法返回 null */
export function fromClassmateFileUrl(url: string): { courseId: string; login: string; path: string } | null {
  const prefix = `${FILE_SCHEME}://classmate/`
  if (!url.startsWith(prefix)) return null
  const [rawId, rawLogin, ...segs] = url.slice(prefix.length).split(/[?#]/)[0].split('/')
  if (!rawId || !rawLogin) return null
  try {
    return { courseId: decodeURIComponent(rawId), login: decodeURIComponent(rawLogin), path: segs.map((s) => decodeURIComponent(s)).join('/') }
  } catch {
    return null
  }
}

/** 备忘录里的图片（只存在这台电脑上）：hwfile://memo/<备忘的 id>/<文件名>，由主进程从 userData/memo-images 里读 */
export function toMemoImageUrl(memoId: string, name: string): string {
  return `${FILE_SCHEME}://memo/${encodeURIComponent(memoId)}/${encodeURIComponent(name)}`
}

/** 把备忘图片的地址解析回备忘的 id 和文件名；不合法（少了、多了一段）返回 null。名字对不对由主进程再查 */
export function fromMemoImageUrl(url: string): { memoId: string; name: string } | null {
  const prefix = `${FILE_SCHEME}://memo/`
  if (!url.startsWith(prefix)) return null
  const segs = url.slice(prefix.length).split(/[?#]/)[0].split('/')
  if (segs.length !== 2 || !segs[0] || !segs[1]) return null
  try {
    return { memoId: decodeURIComponent(segs[0]), name: decodeURIComponent(segs[1]) }
  } catch {
    return null
  }
}

/** 作业文件夹（顶层目录）：assignment-03/sub/a.md → assignment-03 */
export function topDirOf(path: string): string {
  return path.split('/').filter(Boolean)[0] ?? ''
}
