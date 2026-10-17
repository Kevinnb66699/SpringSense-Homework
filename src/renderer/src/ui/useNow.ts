import { useEffect, useState } from 'react'

/** 传了 fixed 就用它（方便截图和测试）；否则每分钟刷新一次当前时间，让倒计时跟着走 */
export function useNow(fixed?: Date): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (fixed) return
    const t = setInterval(() => setNow(new Date()), 60e3)
    return () => clearInterval(t)
  }, [fixed])
  return fixed ?? now
}
