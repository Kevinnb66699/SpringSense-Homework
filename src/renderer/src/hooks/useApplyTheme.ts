import { useFeedback } from '../lib/feedback'
import { TRIAL_SECONDS, useCustomCss } from '../store/customCss'
import { UNDO_SECONDS } from './useCustomCssPanel'

/**
 * 「套用」一个主题（内置主题、主题工坊）：自定义 CSS 换成它、开关打开。css 是函数时先等它（主题工坊的要先从主进程拿，拿的时候再查一遍能不能用）；成功返回 true。
 * 内置主题：提示里能「撤销」（放回原来的 CSS 和开关，同「恢复默认」）。
 * trial（主题工坊的主题，别人写的 CSS）：先试用，TRIAL_SECONDS 秒内不点「保留」就自动撤销（界面被它弄得点不了时的退路，提示条在 ThemeTrialBar）
 */
export function useApplyTheme(): (name: string, css: string | (() => Promise<string>), opts?: { trial?: boolean }) => Promise<boolean> {
  const fb = useFeedback()
  return async (name, css, opts = {}) => {
    try {
      const text = typeof css === 'string' ? css : await css()
      if (opts.trial) {
        await useCustomCss.getState().applyTheme(text, { name, onTimeout: () => fb.warning(`${TRIAL_SECONDS} 秒内没有点「保留」，已撤销「${name}」`) })
        return true
      }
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
