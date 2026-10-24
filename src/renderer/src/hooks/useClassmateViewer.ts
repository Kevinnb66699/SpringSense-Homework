import { useEffect, useState } from 'react'
import type { ClassmateFolder, FileContent } from '@shared/types'
import { CLASSMATE_PREVIEW_MAX, toClassmateFileUrl } from '@shared/fileUrl'
import { api } from '../lib/api'
import { baseName, errorText, isMarkdownPath, parentDir, previewKindOf } from './fileKind'

export interface Loaded<T> {
  loading: boolean
  data?: T
  error?: string
}

/** 打开同学的文件夹时先看哪个文件：他自己写的 Markdown（不是 README），其次 README，再其次第一个 */
export function firstFileOf(folder: ClassmateFolder): string | null {
  const md = folder.files.filter((f) => isMarkdownPath(f.path))
  const own = md.find((f) => !/^readme\./i.test(baseName(f.path)))
  return (own ?? md[0] ?? folder.files[0])?.path ?? null
}

/**
 * 怎么预览同学的一个文件：text = 读内容（Markdown / 代码 / 纯文本）；image、pdf = 用 hwfile://classmate/… 地址显示；
 * external = 不能在应用里预览（视频、太大的文件等），到 GitHub 网页上看
 */
export function classmatePreviewKind(path: string, size: number): 'text' | 'image' | 'pdf' | 'external' {
  const kind = previewKindOf(path)
  if (kind === 'image' || kind === 'pdf') return size > CLASSMATE_PREVIEW_MAX ? 'external' : kind
  return kind ? 'external' : 'text'
}

/**
 * 只读查看同学的作业：选一位同学 → 读他这个作业文件夹下的文件列表 → 选一个文件预览。
 * target 为 null 表示弹窗关闭。文件内容都由主进程从 GitHub 读取，这里只拿到结果。
 */
export function useClassmateViewer(target: { courseId: string; dir: string } | null) {
  const courseId = target?.courseId ?? null
  const dir = target?.dir ?? null
  const [login, setLogin] = useState<string | null>(null)
  const [folder, setFolder] = useState<Loaded<ClassmateFolder> | null>(null)
  const [path, setPath] = useState<string | null>(null)
  const [content, setContent] = useState<Loaded<FileContent> | null>(null)
  // 「重试」读取文件列表
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    setLogin(null)
  }, [courseId, dir])

  useEffect(() => {
    setPath(null)
    if (!courseId || !dir || !login) {
      setFolder(null)
      return
    }
    let cancelled = false
    setFolder({ loading: true })
    api.classmates
      .files(courseId, login, dir)
      .then((data) => {
        if (cancelled) return
        setFolder({ loading: false, data })
        setPath(firstFileOf(data))
      })
      .catch((err) => !cancelled && setFolder({ loading: false, error: errorText(err) }))
    return () => {
      cancelled = true
    }
  }, [courseId, dir, login, attempt])

  const file = path ? folder?.data?.files.find((f) => f.path === path) : undefined
  const kind = file ? classmatePreviewKind(file.path, file.size) : null

  useEffect(() => {
    if (!courseId || !login || !path || kind !== 'text') {
      setContent(null)
      return
    }
    let cancelled = false
    setContent({ loading: true })
    api.classmates
      .read(courseId, login, path)
      .then((data) => !cancelled && setContent({ loading: false, data }))
      .catch((err) => !cancelled && setContent({ loading: false, error: errorText(err) }))
    return () => {
      cancelled = true
    }
  }, [courseId, login, path, kind])

  const repo = folder?.data
  return {
    login,
    select: setLogin,
    folder,
    retry: () => setAttempt((n) => n + 1),
    path,
    open: setPath,
    file,
    kind,
    content,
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
