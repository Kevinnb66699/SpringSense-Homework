import { useEffect, useState } from 'react'

function read(names: string[]): Record<string, string> {
  const style = getComputedStyle(document.documentElement)
  return Object.fromEntries(names.map((n) => [n, style.getPropertyValue(n).trim()]))
}

function same(a: Record<string, string>, b: Record<string, string>): boolean {
  for (const k in b) if (a[k] !== b[k]) return false
  return true
}

/**
 * 这些 CSS 变量现在的值（<html> 上算出来的）：深浅色、外观设置（ThemeRoot 改 <html> 的 style、data-*）、自定义 CSS（css 变了）变了都跟着变。
 * 等下一帧再读：自定义 CSS 的 <style> 是在别的组件的 effect 里换的
 */
export function useCssVariableValues(names: string[], css: string): Record<string, string> {
  const [values, setValues] = useState(() => read(names))
  useEffect(() => {
    let frame = 0
    const update = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const next = read(names)
        setValues((prev) => (same(prev, next) ? prev : next))
      })
    }
    update()
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme', 'data-wallpaper', 'data-liquid'] })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [names, css])
  return values
}
