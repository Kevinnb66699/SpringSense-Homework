import { useSyncExternalStore } from 'react'

// ThemeRoot 把当前外观写在 <html data-theme>；第三方编辑器（CodeMirror / Vditor）据此切换深浅色
function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}

const isDark = (): boolean => document.documentElement.dataset.theme === 'dark'

/** 当前是否为深色外观 */
export function useDarkMode(): boolean {
  return useSyncExternalStore(subscribe, isDark, () => false)
}
