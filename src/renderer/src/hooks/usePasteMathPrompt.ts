import { useEffect, useState, useSyncExternalStore } from 'react'
import { getMarkdownPrefs, setMarkdownPrefs } from './useMarkdownPrefs'

/** 粘贴的 AI 回答里的公式：convert = 换成 $ 写法，keep = 保留原样 */
export type PasteMathChoice = 'convert' | 'keep'

/** 正在问的一次粘贴 */
export interface PasteMathRequest {
  /** 要转换的公式有几个 */
  count: number
  /** 光标在已有的公式里：转换 = 只放公式原文（去掉 \( \)、\[ \]），保留原样 = 连分隔符一起粘贴 */
  inMath: boolean
}

let current: (PasteMathRequest & { resolve(choice: PasteMathChoice | null): void }) | null = null
const listeners = new Set<() => void>()
const emit = (): void => {
  for (const fn of listeners) fn()
}
const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
const snapshot = (): PasteMathRequest | null => current

function settle(choice: PasteMathChoice | null): void {
  const req = current
  current = null
  emit()
  req?.resolve(choice)
}

/** 设置里记着的：每次问（ask）还是直接转换 / 保留原样 */
export const pasteMathPref = (): 'ask' | PasteMathChoice => getMarkdownPrefs().pasteMath

/**
 * 弹窗问这次粘贴的公式要不要转换（PasteMathConfirm 显示）：选了返回选的，取消（Esc）返回 null。
 * 还在问上一次时（按理不会：弹窗开着时焦点不在编辑器里）上一次算取消
 */
export function askPasteMath(count: number, inMath: boolean): Promise<PasteMathChoice | null> {
  if (current) settle(null)
  return new Promise((resolve) => {
    current = { count, inMath, resolve }
    emit()
  })
}

/**
 * 粘贴公式的确认弹窗（逻辑部分）：开着没有、问的是什么（关上后还是上一次的，弹窗淡出时内容不变）、「以后不再询问」勾没勾，选了 / 取消
 */
export function usePasteMathPrompt(): {
  open: boolean
  request: PasteMathRequest | null
  remember: boolean
  setRemember(v: boolean): void
  choose(choice: PasteMathChoice): void
  cancel(): void
} {
  const request = useSyncExternalStore(subscribe, snapshot)
  const [remember, setRemember] = useState(false)
  // 弹窗没了（离开作业：点了截止提醒、菜单栏里的作业）时还在问的那次算取消，不留到下一个作业里再弹出来
  useEffect(
    () => () => {
      if (current) settle(null)
    },
    []
  )
  // 每次新问时「以后不再询问」先不勾
  const [shown, setShown] = useState<PasteMathRequest | null>(null)
  if (request && request !== shown) {
    setShown(request)
    setRemember(false)
  }
  return {
    open: !!request,
    request: request ?? shown,
    remember,
    setRemember,
    choose(choice) {
      if (remember) setMarkdownPrefs({ pasteMath: choice })
      settle(choice)
    },
    cancel: () => settle(null)
  }
}
