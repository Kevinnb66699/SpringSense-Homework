import { createContext, useContext } from 'react'
export const AccentContext = createContext('#3355c8')
export const useAccent = (): string => useContext(AccentContext)
export function mixColor(a: string, b: string, amount: number): string {
  return '#' + [1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - amount) + parseInt(b.slice(i, i + 2), 16) * amount).toString(16).padStart(2, '0')).join('')
}
export function onAccent(color: string): string {
  const linear = [1, 3, 5].map(i => { const v = parseInt(color.slice(i, i + 2), 16) / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 })
  const lum = .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2]
  return (lum + .05) / .05 > 1.05 / (lum + .05) ? '#111111' : '#ffffff'
}
