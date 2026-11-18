import { useEffect, useState } from 'react'
import type { ClassmateFolder, FileContent } from '@shared/types'
import { CLASSMATE_PREVIEW_MAX, CLASSMATE_TEXT_MAX, toClassmateFileUrl } from '@shared/fileUrl'
import { api } from '../lib/api'
import { baseName, errorText, extOf, isMarkdownPath, parentDir, previewKindOf } from './fileKind'

export interface Loaded<T> {
  loading: boolean
  data?: T
  error?: string
}

/** 数据文件：同学常把几 MB 的数据集也提交了，打开文件夹时不先看它们 */
const DATA_EXTS = new Set(['csv', 'tsv', 'json', 'jsonl', 'txt', 'log'])
/**
 * 常见的二进制文件（Office 文档、压缩包、模型 / 数组、编译产物）：按扩展名看不出来（当成文本，读了才知道不能预览），
 * 打开文件夹时不自动打开。不认识的扩展名还是当成代码（课上有 Lean、MATLAB 等）
 */
const BINARY_EXTS = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip', 'rar', '7z', 'gz', 'tar', 'pkl', 'npy', 'npz', 'h5', 'pt', 'pth', 'safetensors', 'pyc', 'o', 'a', 'so', 'dll', 'exe', 'bin', 'class', 'jar'])

/**
 * 打开同学的文件夹时先看哪个文件：他改过的 Markdown，其次他改过的代码，再其次他改过的数据文件（csv、json 等），再其次他改过的图片 / PDF；
 * 都没有（或查不到他改了什么）时看 README，最后第一个能预览的。老师放在作业文件夹里的题目、代码不当成他的作业；
 * 不能在应用里预览的（太大的文件、视频、压缩包、Office 文档等）不自动打开
 */
export function firstFileOf(folder: ClassmateFolder): string | null {
  const ok = folder.files.filter((f) => !BINARY_EXTS.has(extOf(f.path)) && ['text', 'image', 'pdf'].includes(classmatePreviewKind(f.path, f.size)))
  const mine = ok.filter((f) => f.changed)
  const text = mine.filter((f) => classmatePreviewKind(f.path, f.size) === 'text')
  const pick =
    mine.find((f) => isMarkdownPath(f.path)) ??
    text.find((f) => !DATA_EXTS.has(extOf(f.path))) ??
    text[0] ??
    mine[0] ??
    ok.find((f) => /^readme\./i.test(baseName(f.path))) ??
    ok[0]
  return pick?.path ?? null
}

/** 同学的这个文件在应用里预览的大小上限：图片 / PDF 25 MB，文本 5 MB */
export function classmateSizeLimit(path: string): number {
  const kind = previewKindOf(path)
  return kind === 'image' || kind === 'pdf' ? CLASSMATE_PREVIEW_MAX : CLASSMATE_TEXT_MAX
}

/**
 * 怎么预览同学的一个文件：text = 读内容（Markdown / 代码 / 纯文本）；image、pdf = 用 hwfile://classmate/… 地址显示；
 * large = 太大（超过 classmateSizeLimit），external = 不能在应用里预览（视频等），都到 GitHub 网页上看
 */
export function classmatePreviewKind(path: string, size: number): 'text' | 'image' | 'pdf' | 'large' | 'external' {
  const kind = previewKindOf(path)
  if (kind && kind !== 'image' && kind !== 'pdf') return 'external'
  if (size > classmateSizeLimit(path)) return 'large'
  return kind ?? 'text'
}

const MAX_KEY = 'ss.classmates.maximized'

function loadMaximized(): boolean {
  try {
    return localStorage.getItem(MAX_KEY) === '1'
  } catch {
    return false
  }
}

/** 同学列表、文件列表两栏的宽度（拖两栏右边的拖动条调整，记在本机）：默认、最窄、最宽（像素） */
export const CLASSMATE_COLUMNS = {
  people: { initial: 210, min: 150, max: 340 },
  files: { initial: 250, min: 180, max: 460 }
} as const
export type ClassmateColumn = keyof typeof CLASSMATE_COLUMNS
const WIDTH_KEY = 'ss.classmates.widths'

/** 拖到的宽度：取整、限在这一栏的最窄和最宽之间；不是数时用默认 */
export function clampColumn(col: ClassmateColumn, w: unknown): number {
  const { initial, min, max } = CLASSMATE_COLUMNS[col]
  return typeof w === 'number' && Number.isFinite(w) ? Math.max(min, Math.min(max, Math.round(w))) : initial
}

function loadWidths(): Record<ClassmateColumn, number> {
  let saved: Partial<Record<ClassmateColumn, unknown>> = {}
  try {
    saved = JSON.parse(localStorage.getItem(WIDTH_KEY) ?? '{}') ?? {}
  } catch {
    // 读不到、不是 JSON：用默认
  }
  return { people: clampColumn('people', saved.people), files: clampColumn('files', saved.files) }
}

/**
 * 只读查看同学的作业：选一位同学 → 读他这个作业文件夹下的文件列表 → 选一个文件预览。
 * target 为 null 表示弹窗关闭。文件内容都由主进程从 GitHub 读取，这里只拿到结果。
 * 选中的同学、文件列表、打开的文件、文件内容都记着属于哪位同学（key）：换同学的那一刻不会拿上一位同学的文件路径去读新同学的仓库
 */
export function useClassmateViewer(target: { courseId: string; dir: string } | null) {
  const courseId = target?.courseId ?? null
  const dir = target?.dir ?? null
  const scope = courseId && dir ? `${courseId}\0${dir}` : null
  const [picked, setPicked] = useState<{ scope: string; login: string } | null>(null)
  const login = scope && picked?.scope === scope ? picked.login : null
  const key = scope && login ? `${scope}\0${login}` : null
  const [folderOf, setFolderOf] = useState<{ key: string; value: Loaded<ClassmateFolder> } | null>(null)
  const [opened, setOpened] = useState<{ key: string; path: string | null } | null>(null)
  const [contentOf, setContentOf] = useState<{ key: string; value: Loaded<FileContent> } | null>(null)
  const [preparedOf, setPreparedOf] = useState<{ key: string; value: Loaded<{ size: number }> } | null>(null)
  // 「重试」读取文件列表 / 文件内容
  const [attempt, setAttempt] = useState(0)
  const [fileAttempt, setFileAttempt] = useState(0)
  // 放大查看（记在本机，下次打开还是这样）
  const [maximized, setMaximized] = useState(loadMaximized)
  // 两栏的宽度（记在本机）
  const [widths, setWidths] = useState(loadWidths)

  // 关掉弹窗再打开时从同学列表开始
  useEffect(() => {
    if (!scope) setPicked(null)
  }, [scope])

  useEffect(() => {
    if (!courseId || !dir || !login || !key) return
    let cancelled = false
    setFolderOf({ key, value: { loading: true } })
    api.classmates
      .files(courseId, login, dir)
      .then((data) => {
        if (cancelled) return
        setFolderOf({ key, value: { loading: false, data } })
        setOpened({ key, path: firstFileOf(data) })
      })
      .catch((err) => !cancelled && setFolderOf({ key, value: { loading: false, error: errorText(err) } }))
    return () => {
      cancelled = true
    }
  }, [courseId, dir, login, key, attempt])

  const folder: Loaded<ClassmateFolder> | null = key ? (folderOf?.key === key ? folderOf.value : { loading: true }) : null
  const path = key && opened?.key === key ? opened.path : null
  const file = path ? folder?.data?.files.find((f) => f.path === path) : undefined
  const kind = file ? classmatePreviewKind(file.path, file.size) : null
  const contentKey = key && file && kind === 'text' ? `${key}\0${file.path}\0${fileAttempt}` : null
  const content: Loaded<FileContent> | null = contentKey ? (contentOf?.key === contentKey ? contentOf.value : { loading: true }) : null
  const blobKey = key && file && (kind === 'image' || kind === 'pdf') ? `${key}\0${file.path}\0${fileAttempt}` : null
  const prepared: Loaded<{ size: number }> | null = blobKey ? (preparedOf?.key === blobKey ? preparedOf.value : { loading: true }) : null

  useEffect(() => {
    if (!courseId || !login || !path || !contentKey) return
    let cancelled = false
    setContentOf({ key: contentKey, value: { loading: true } })
    api.classmates
      .read(courseId, login, path)
      .then((data) => !cancelled && setContentOf({ key: contentKey, value: { loading: false, data } }))
      .catch((err) => !cancelled && setContentOf({ key: contentKey, value: { loading: false, error: errorText(err) } }))
    return () => {
      cancelled = true
      // 换了文件、关了弹窗：让主进程别再下载（几 MB 的文件在慢的网络上要好几分钟，会占着名额，让正在看的文件排在后面）
      api.classmates.cancel(courseId, login, path).catch(() => {})
    }
  }, [courseId, login, path, contentKey])

  // 图片 / PDF：先让主进程下载好（几 MB 的文件在慢的网络上要好几分钟），这期间显示进度说明，失败时可以重试；下载好了再显示预览
  useEffect(() => {
    if (!courseId || !login || !path || !blobKey) return
    let cancelled = false
    setPreparedOf({ key: blobKey, value: { loading: true } })
    api.classmates
      .prepare(courseId, login, path)
      .then((data) => !cancelled && setPreparedOf({ key: blobKey, value: { loading: false, data } }))
      .catch((err) => !cancelled && setPreparedOf({ key: blobKey, value: { loading: false, error: errorText(err) } }))
    return () => {
      cancelled = true
      api.classmates.cancel(courseId, login, path).catch(() => {})
    }
  }, [courseId, login, path, blobKey])

  const retryFile = (): void => setFileAttempt((n) => n + 1)
  const repo = folder?.data
  return {
    login,
    select: (l: string): void => {
      if (scope) setPicked({ scope, login: l })
    },
    folder,
    retry: () => setAttempt((n) => n + 1),
    path,
    /** 打开一个文件；再点一下读取失败的那个文件就是重试 */
    open: (p: string): void => {
      if (!key) return
      if (p === path && (content?.error || prepared?.error)) retryFile()
      else setOpened({ key, path: p })
    },
    file,
    kind,
    content,
    /** 图片 / PDF 下载好了没有（下载好了才显示预览） */
    prepared,
    retryFile,
    maximized,
    /** 放大查看 / 还原 */
    toggleMaximized: (): void => {
      setMaximized(!maximized)
      try {
        localStorage.setItem(MAX_KEY, maximized ? '0' : '1')
      } catch {
        // 存不了就算了，只影响下次打开时的大小
      }
    },
    /** 同学列表、文件列表的宽度（像素） */
    widths,
    /** 拖动条拖到的宽度（限在最窄和最宽之间），记下来 */
    setWidth: (col: ClassmateColumn, w: number): void => {
      const next = { ...widths, [col]: clampColumn(col, w) }
      if (next[col] === widths[col]) return
      setWidths(next)
      try {
        localStorage.setItem(WIDTH_KEY, JSON.stringify(next))
      } catch {
        // 存不了就算了，只影响下次打开时的宽度
      }
    },
    /** 图片 / PDF 的预览地址 */
    fileUrl: (p: string): string => (courseId && login ? toClassmateFileUrl(courseId, login, p) : ''),
    /** Markdown 里相对路径的前缀（同学的图片也从他的作业库读） */
    linkBase: (p: string): string => (courseId && login ? toClassmateFileUrl(courseId, login, parentDir(p)).replace(/\/?$/, '/') : ''),
    /** GitHub 网页上的这个文件 */
    webUrl: (p: string): string | null =>
      repo ? `https://github.com/${repo.repo}/blob/${encodeURIComponent(repo.branch)}/${p.split('/').map(encodeURIComponent).join('/')}` : null
  }
}

export type ClassmateViewer = ReturnType<typeof useClassmateViewer>
