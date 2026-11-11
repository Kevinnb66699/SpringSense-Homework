import { useFeedback } from '../lib/feedback'
import { useCustomCss } from '../store/customCss'
import { UNDO_SECONDS } from './useCustomCssPanel'

/**
 * 「套用」一个主题（内置主题、主题工坊）：自定义 CSS 换成它的 CSS、开关打开，提示里能「撤销」（放回原来的 CSS 和开关，同「恢复默认」）。
 * css 是函数时先等它（主题工坊的要先从主进程拿，拿的时候再查一遍能不能用）；成功返回 true
 */
export function useApplyTheme(): (name: string, css: string | (() => Promise<string>)) => Promise<boolean> {
  const fb = useFeedback()
  return async (name, css) => {
    try {
      const text = typeof css === 'string' ? css : await css()
      const previous = await useCustomCss.getState().applyTheme(text)
      fb.success(`已套用「${name}」：换掉了自定义 CSS`, {
        duration: UNDO_SECONDS,
        action: { label: '撤销', onClick: () => void useCustomCss.getState().restore(previous).catch((e) => fb.error(e, '撤销失败')) }
      })
      return true
    } catch (e) {
      fb.error(e, `没能套用「${name}」`)
      return false
    }
  }
}
