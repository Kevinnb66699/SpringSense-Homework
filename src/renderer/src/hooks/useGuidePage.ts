import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { GUIDE_MODULES, SHORTCUTS } from '../guide/content'
import { searchGuide, type GuideSearchResult } from '../guide/search'
import type { GuideModule, Shortcut } from '../guide/types'
import { useTourStore } from '../store/tour'

const reduceMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** 页面里模块、小节的锚点（GuidePage 给每个模块和小节都加了这个 id） */
export const moduleAnchor = (id: string): string => `guide-${id}`

export interface GuidePageControl {
  modules: GuideModule[]
  shortcuts: Shortcut[]
  query: string
  setQuery(q: string): void
  /** 在搜（有输入的词）：没对上的模块、小节、快捷键收起来 */
  searching: boolean
  result: GuideSearchResult
  /** 一共有几个小节（没在搜时显示） */
  sectionCount: number
  /** 最近一次什么都没找到的词（「没有找到」收起的动画里还是它，不变成空的） */
  missed: string
  pageRef: React.RefObject<HTMLDivElement | null>
  /** 目录：滚到这个模块（平滑，减少动态效果时直接到） */
  scrollTo(moduleId: string): void
  /** 「重新看一遍引导」：回到看板，从头放 */
  restartTour(): void
}

/** 使用指南页的逻辑（样子在 pages/GuidePage）：搜索、目录跳转、从顶栏「?」过来时滚到那一页的部分、重新看引导 */
export function useGuidePage(): GuidePageControl {
  const location = useLocation()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const deferred = useDeferredValue(query)
  const result = useMemo(() => searchGuide(GUIDE_MODULES, SHORTCUTS, deferred), [deferred])
  const searching = result.terms.length > 0
  const pageRef = useRef<HTMLDivElement>(null)
  const missed = useRef('')
  if (searching && result.count === 0) missed.current = deferred.trim()

  // 从顶栏「?」的「打开完整使用指南」过来：直接滚到那一页的部分（模块或小节，不平滑，一打开就在那里）
  const from = (location.state as { anchor?: string } | null)?.anchor
  useEffect(() => {
    if (!from) return
    const id = requestAnimationFrame(() => document.getElementById(moduleAnchor(from))?.scrollIntoView({ block: 'start' }))
    return () => cancelAnimationFrame(id)
  }, [from, location.key])

  // 换了搜的词：回到最上面看第一条（收起来的部分在动画里，平滑滚上去）
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    pageRef.current?.parentElement?.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' })
  }, [deferred])

  return {
    modules: GUIDE_MODULES,
    shortcuts: SHORTCUTS,
    query,
    setQuery,
    searching,
    result,
    sectionCount: GUIDE_MODULES.reduce((n, m) => n + m.sections.length, 0),
    missed: missed.current,
    pageRef,
    scrollTo: (id) => document.getElementById(moduleAnchor(id))?.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' }),
    restartTour: () => {
      useTourStore.getState().request('manual')
      navigate('/')
    }
  }
}
