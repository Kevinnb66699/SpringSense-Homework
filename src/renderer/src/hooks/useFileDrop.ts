import { useEffect, useRef, useState } from 'react'

const hasFiles = (e: React.DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files')

/** 松手的位置对应的文件夹：最近的带 data-drop-dir 的元素（文件夹行 = 这个文件夹，文件行 = 它所在的文件夹），空白处 = rootDir */
export function dirAt(target: EventTarget | null, rootDir: string): string {
  const el = (target as HTMLElement | null)?.closest?.<HTMLElement>('[data-drop-dir]')
  return el?.dataset.dropDir ?? rootDir
}

/**
 * 从 Finder 把文件拖进文件树：target 是现在松手会复制到的文件夹（没在拖文件时为 null），
 * handlers 绑定到树的滚动区域上；松手时 onDrop(文件夹, 文件)
 */
export function useFileDrop(rootDir: string, onDrop: (dir: string, files: File[]) => void) {
  const [target, setTarget] = useState<string | null>(null)
  // 拖进子元素时先收到子元素的 dragenter，再收到外层的 dragleave：计数到 0 才算真的拖出去了
  const depth = useRef(0)
  return {
    target,
    handlers: {
      onDragEnter(e: React.DragEvent<HTMLElement>) {
        if (!hasFiles(e)) return
        e.preventDefault()
        depth.current++
        setTarget(dirAt(e.target, rootDir))
      },
      onDragOver(e: React.DragEvent<HTMLElement>) {
        if (!hasFiles(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setTarget(dirAt(e.target, rootDir))
      },
      onDragLeave(e: React.DragEvent<HTMLElement>) {
        if (!hasFiles(e)) return
        depth.current = Math.max(0, depth.current - 1)
        if (!depth.current) setTarget(null)
      },
      onDrop(e: React.DragEvent<HTMLElement>) {
        if (!hasFiles(e)) return
        e.preventDefault()
        depth.current = 0
        setTarget(null)
        const files = Array.from(e.dataTransfer.files)
        if (files.length) onDrop(dirAt(e.target, rootDir), files)
      }
    }
  }
}

/**
 * 焦点在 ref 里（文件树）时粘贴（⌘V / Ctrl+V）：onPaste(文件夹, 剪贴板里的文件)。文件夹和拖进来一样算：
 * 焦点在文件夹行 = 这个文件夹，在文件行 = 它所在的文件夹，在空白处等其它地方 = rootDir。
 * 焦点不在可编辑的地方时浏览器把粘贴事件发给 <html>，或者发给之前留着光标的编辑器，所以在 window 的捕获阶段听，
 * 并且不再往下传（不会同时粘贴进编辑器）
 */
export function usePasteFiles(ref: React.RefObject<HTMLElement | null>, rootDir: string, onPaste: (dir: string, files: File[]) => void): void {
  const latest = useRef(onPaste)
  latest.current = onPaste
  useEffect(() => {
    const handler = (e: ClipboardEvent): void => {
      const pane = ref.current
      const active = document.activeElement
      if (!pane || !active || !pane.contains(active)) return
      e.preventDefault()
      e.stopPropagation()
      latest.current(dirAt(active, rootDir), Array.from(e.clipboardData?.files ?? []))
    }
    window.addEventListener('paste', handler, true)
    return () => window.removeEventListener('paste', handler, true)
  }, [ref, rootDir])
}
