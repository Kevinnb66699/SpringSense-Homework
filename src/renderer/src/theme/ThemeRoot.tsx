import { useEffect, useState } from 'react'
import { App as AntApp, ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { darkTheme, lightTheme } from '.'

const DARK_QUERY = '(prefers-color-scheme: dark)'

/** 跟随系统外观切换浅色/深色：antd 用 ThemeConfig，自定义组件用 <html data-theme> 下的 CSS 变量 */
export default function ThemeRoot({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [dark, setDark] = useState(() => window.matchMedia(DARK_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia(DARK_QUERY)
    const onChange = (): void => setDark(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])
  return (
    <ConfigProvider theme={dark ? darkTheme : lightTheme} locale={zhCN} button={{ autoInsertSpace: false }}>
      {/* 轻提示在顶栏下方 12px，最多 3 条 */}
      <AntApp message={{ top: 68, maxCount: 3 }}>{children}</AntApp>
    </ConfigProvider>
  )
}
