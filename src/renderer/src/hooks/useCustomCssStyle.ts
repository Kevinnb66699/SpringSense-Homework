import { useEffect, useRef } from 'react'
import { activeCss, useCustomCss } from '../store/customCss'
import { useFeedback } from '../lib/feedback'

/** 页面上放自定义 CSS 的 <style> 的 id */
export const CUSTOM_CSS_STYLE_ID = 'ss-custom-css'
export const SKIPPED_TEXT = '按住了 ⌥：这次没有加载自定义 CSS，可以在 外观壁纸 → 自定义 CSS 里改'

/**
 * 自定义 CSS 用到整个应用上：一个 <style> 放在 <body> 最后——在所有自带的样式（<head> 里的打包样式、antd、CodeMirror、Vditor 加的）后面，
 * 同样的选择器以它为准。启动时读一次；这次启动按住了 ⌥ 时不加载，弹一条提示
 */
export function useCustomCssStyle(): void {
  const load = useCustomCss((s) => s.load)
  const css = useCustomCss(activeCss)
  const skipped = useCustomCss((s) => s.skipped)
  const fb = useFeedback()
  const told = useRef(false)
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (!skipped || told.current) return
    told.current = true
    fb.warning(SKIPPED_TEXT, { duration: 10 })
  }, [skipped, fb])
  useEffect(() => {
    let el = document.getElementById(CUSTOM_CSS_STYLE_ID) as HTMLStyleElement | null
    if (!css) {
      el?.remove()
      return
    }
    if (!el) {
      el = document.createElement('style')
      el.id = CUSTOM_CSS_STYLE_ID
    }
    if (el.textContent !== css) el.textContent = css
    // 之后加到 <body> 里的弹窗、轻提示不是样式表，不影响谁说了算：只在第一次放进去
    if (!el.isConnected) document.body.appendChild(el)
  }, [css])
  useEffect(() => () => document.getElementById(CUSTOM_CSS_STYLE_ID)?.remove(), [])
}
