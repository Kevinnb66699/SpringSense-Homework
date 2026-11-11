import { useState } from 'react'
import { useCustomCss } from '../store/customCss'
import { BUILTIN_THEMES, type BuiltinTheme } from '../theme/builtinThemes'
import { useApplyTheme } from './useApplyTheme'
import { useThemeSwatches } from './useThemeWorkshop'

/** 自定义 CSS 页的「内置主题」：每个主题的预览颜色、是不是正用着（自定义 CSS 就是它、开关开着）、「套用」（能撤销） */
export function useBuiltinThemes() {
  const css = useCustomCss((s) => s.css)
  const enabled = useCustomCss((s) => s.enabled)
  const loaded = useCustomCss((s) => s.loaded)
  const swatches = useThemeSwatches()
  const applyTheme = useApplyTheme()
  const [busy, setBusy] = useState<string | null>(null)
  return {
    themes: BUILTIN_THEMES.map((t) => ({ theme: t, swatches: swatches(t.preview), active: loaded && enabled && css === t.css, busy: busy === t.id })),
    loaded,
    apply: async (t: BuiltinTheme): Promise<void> => {
      if (busy) return
      setBusy(t.id)
      try {
        await applyTheme(t.name, t.css)
      } finally {
        setBusy(null)
      }
    }
  }
}
