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

/**
 * 打开同学的文件夹时先看哪个文件：他改过的 Markdown，其次他改过的代码 / 文本，再其次他改过的其它文件；
 * 都没有（或查不到他改了什么）时看 README，最后第一个。老师放在作业文件夹里的题目、代码不当成他的作业
 */
export function firstFileOf(folder: ClassmateFolder): string | null {
  const mine = folder.files.filter((f) => f.changed)
  const pick =
    mine.find((f) => isMarkdownPath(f.path)) ??
    mine.find((f) => classmatePreviewKind(f.path, f.size) === 'text') ??
    mine[0] ??
    folder.files.find((f) => /^readme\./i.test(baseName(f.path))) ??
    folder.files[0]
  return pick?.path ?? null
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
  // 「重试」读取文件列表 / 文件内容
  const [attempt, setAttempt] = useState(0)
  const [fileAttempt, setFileAttempt] = useState(0)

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
    }
  }, [courseId, login, path, contentKey])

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
      if (p === path && content?.error) retryFile()
      else setOpened({ key, path: p })
    },
    file,
    kind,
    content,
    retryFile,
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
