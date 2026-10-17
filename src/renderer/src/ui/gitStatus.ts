import type { FileGitStatus } from './types'

/** 改动标记：M 已修改（橙）、A/U 新文件（绿）、D 已删除（红）、! 冲突（红）、R 重命名（橙） */
export const GIT_MARKS: Record<FileGitStatus, { letter: string; label: string; tone: 'warning' | 'success' | 'danger' }> = {
  modified: { letter: 'M', label: '已修改', tone: 'warning' },
  added: { letter: 'A', label: '新文件（已添加）', tone: 'success' },
  untracked: { letter: 'U', label: '新文件', tone: 'success' },
  deleted: { letter: 'D', label: '已删除', tone: 'danger' },
  conflicted: { letter: '!', label: '有冲突', tone: 'danger' },
  renamed: { letter: 'R', label: '已重命名', tone: 'warning' }
}

export type FileKind = 'markdown' | 'table' | 'image' | 'code' | 'pdf' | 'media' | 'other'

const EXT: Record<string, FileKind> = {
  md: 'markdown',
  markdown: 'markdown',
  csv: 'table',
  tsv: 'table',
  xlsx: 'table',
  xls: 'table',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  py: 'code',
  js: 'code',
  ts: 'code',
  tsx: 'code',
  jsx: 'code',
  ipynb: 'code',
  c: 'code',
  cpp: 'code',
  h: 'code',
  java: 'code',
  json: 'code',
  sh: 'code',
  pdf: 'pdf',
  mp4: 'media',
  mov: 'media',
  webm: 'media',
  mp3: 'media',
  wav: 'media'
}

export function fileKindOf(name: string): FileKind {
  const i = name.lastIndexOf('.')
  return i < 0 ? 'other' : (EXT[name.slice(i + 1).toLowerCase()] ?? 'other')
}

export function isImagePath(path: string): boolean {
  return fileKindOf(path) === 'image'
}
