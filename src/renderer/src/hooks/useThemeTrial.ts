import { useEffect, useRef, useState } from 'react'
import { useFeedback } from '../lib/feedback'
import { useCustomCss } from '../store/customCss'

/**
 * 试用主题工坊的主题时的提示条（样子在 components/appearance/ThemeTrialBar.tsx）：主题名、还剩几秒自动撤销、「保留」「撤销」。
 * 到时间自动撤销的计时器在 store 里（离开这一页也照样撤销）；这里只是倒数给人看。收起的动画放着时还显示上一次的名字
 */
export function useThemeTrial() {
  const trial = useCustomCss((s) => s.trial)
  const fb = useFeedback()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!trial) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(t)
  }, [trial])
  const last = useRef(trial)
  if (trial) last.current = trial
  const name = last.current?.name ?? ''
  return {
    open: !!trial,
    name,
    /** 还剩几秒自动撤销 */
    seconds: trial ? Math.max(0, Math.ceil((trial.until - now) / 1000)) : 0,
    keep: () =>
      void useCustomCss
        .getState()
        .keepTrial()
        .then(() => fb.success(`已保留「${name}」`))
        .catch((e) => fb.error(e, '没能保留')),
    revert: () => void useCustomCss.getState().revertTrial().catch((e) => fb.error(e, '撤销失败'))
  }
}
