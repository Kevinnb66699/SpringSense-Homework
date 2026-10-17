import { theme, type ThemeConfig } from 'antd'
import light from './theme.light.json'
import dark from './theme.dark.json'

/** 浅色主题：<ConfigProvider theme={lightTheme}> */
export const lightTheme = light as ThemeConfig

/** 深色主题：在 antd 深色算法上覆盖「纸与墨」的夜间配色；同时在 <html> 上设置 data-theme="dark" */
export const darkTheme: ThemeConfig = { ...(dark as ThemeConfig), algorithm: theme.darkAlgorithm }

export { default as courseColors } from './courseColors.json'
