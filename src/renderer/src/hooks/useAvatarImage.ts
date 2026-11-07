import { useEffect, useState } from 'react'

/**
 * GitHub 头像图片的加载状态（导航栏左下角、设置里的 GitHub 账号卡片共用）：
 * src 为 null 时不放图片（没有地址、或这个地址加载失败了），只显示首字母；loaded 之前图片透明，看到的也是首字母。
 * 加载失败的地址记下来：换了账号（地址变了）自动重新加载；网络恢复、回到这个窗口时再试一次。
 */
export function useAvatarImage(url: string | null | undefined): { src: string | null; loaded: boolean; onLoad(): void; onError(): void } {
  const [broken, setBroken] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<string | null>(null)
  useEffect(() => {
    const retry = (): void => setBroken(null)
    window.addEventListener('online', retry)
    window.addEventListener('focus', retry)
    return () => {
      window.removeEventListener('online', retry)
      window.removeEventListener('focus', retry)
    }
  }, [])
  const src = url && url !== broken ? url : null
  return {
    src,
    loaded: !!src && src === loaded,
    onLoad: () => setLoaded(src),
    onError: () => setBroken(src)
  }
}
