import { useEffect, type RefObject } from 'react'
import { backdropLuma, cssColorLuma, nextTone, type GlassTone } from '@shared/backdrop'
import { LENS, lensFilterMarkup, lensKey, lensMap, lensSize } from '../components/wallpaper/liquidLens'
import { api } from '../lib/api'

/** 每个选了液态的区域对应哪些元素（和 wallpaper.css 里液态的规则一致） */
const REGION_SELECTORS: Record<string, string> = {
  rail: '[data-glass=rail]',
  header: '[data-glass=header]',
  cards: '[data-glass=cards], [data-glass=content] :is(.ant-card, .ant-collapse, .ant-table)'
}
/** 这些地方里的变动不用重新找玻璃（编辑器打字、终端输出时不多做事；滤镜自己的增删也不算） */
const QUIET = '.vditor, .cm-editor, .xterm, .liquid-glass-defs'
/** 页面变了之后多久重新找一次玻璃；玻璃大小停止变化多久之后才重算位移图（展开收起、拖窗口的动画里不算中间的大小） */
const SCAN_DELAY = 150
const RESIZE_SETTLE = 150
/** 多久量一次玻璃后面有多亮（动态壁纸会变）；玻璃刚出现、大小刚变时过一小会儿先量一次 */
const TONE_INTERVAL = 2000
const TONE_SOON = 400

const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * 液态玻璃（「常规」）的透镜（逻辑部分；滤镜放在 defs 这个 <svg> 里，见 components/wallpaper/LiquidGlassFilter）：
 * 显示壁纸、有区域选了液态（<html data-wallpaper data-liquid>）时，找出这些区域的玻璃，按每块的大小和圆角做一个透镜滤镜
 * （同样大小的共用一个），写到元素的 --liquid-lens 上，wallpaper.css 的 backdrop-filter 用它。
 * 玻璃大小停止变化后重算（变化中先用旧的），圆角变了（滑块、预设）跟着重算；页面换了（新的卡片）重新找；不再是液态的拿掉；
 * 没人用的滤镜删掉。没有液态时不看页面的变动。
 * 自动变色（issue #43）：每隔一会儿量一下每块玻璃后面有多亮（主进程截窗口，见 shared/backdrop.ts），写在 data-glass-tone 上——
 * 后面暗就用深色的样子（底色变暗、字变浅），亮就用浅色的样子，和应用是浅色还是深色无关；中间有死区，不会来回闪
 */
export function useLiquidLens(defs: RefObject<SVGSVGElement | null>): void {
  useEffect(() => {
    const svg = defs.current
    if (!svg) return
    const root = document.documentElement
    /** 滤镜（按大小和圆角）和用它的玻璃有几块 */
    const filters = new Map<string, { el: SVGFilterElement; users: number }>()
    /** 跟踪着的玻璃 → 它现在用的滤镜（还没量到大小时 null） */
    const tracked = new Map<HTMLElement, string | null>()
    /** 玻璃的大小（ResizeObserver 给的 border-box，带小数） */
    const sizes = new Map<HTMLElement, [number, number]>()
    let resizeTimer = 0
    let scanTimer = 0
    let toneTimer = 0
    let toneSoon = 0
    let sampling = false
    let watching = false

    const build = (key: string, w: number, h: number, r: number): void => {
      const map = lensMap(w, h, r, LENS)
      const canvas = document.createElement('canvas')
      canvas.width = map.width
      canvas.height = map.height
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const img = ctx.createImageData(map.width, map.height)
      img.data.set(map.data)
      ctx.putImageData(img, 0, 0)
      const f = document.createElementNS(SVG_NS, 'filter') as SVGFilterElement
      f.id = key
      for (const [k, v] of Object.entries({ x: '0', y: '0', width: String(w), height: String(h) })) f.setAttribute(k, v)
      f.setAttribute('filterUnits', 'userSpaceOnUse')
      f.setAttribute('primitiveUnits', 'userSpaceOnUse')
      f.setAttribute('color-interpolation-filters', 'sRGB')
      f.innerHTML = lensFilterMarkup(canvas.toDataURL(), w, h)
      svg.appendChild(f)
      filters.set(key, { el: f, users: 0 })
    }
    const unuse = (key: string | null | undefined): void => {
      const f = key ? filters.get(key) : undefined
      if (!f || --f.users > 0) return
      f.el.remove()
      filters.delete(key!)
    }
    /** 按这块玻璃现在的大小和圆角挑（必要时做）一个滤镜；一样的什么都不做 */
    const apply = (el: HTMLElement): void => {
      const size = sizes.get(el)
      if (!size || !size[0] || !size[1]) return
      const r = Math.round(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0)
      const key = lensKey(size[0], size[1], r)
      if (tracked.get(el) === key) return
      const [w, h] = lensSize(size[0], size[1])
      if (!filters.has(key)) build(key, w, h, r)
      const f = filters.get(key)
      if (!f) return
      f.users++
      unuse(tracked.get(el))
      tracked.set(el, key)
      el.style.setProperty('--liquid-lens', `url(#${key})`)
    }
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const box = e.borderBoxSize?.[0]
        const el = e.target as HTMLElement
        sizes.set(el, box ? [box.inlineSize, box.blockSize] : [el.offsetWidth, el.offsetHeight])
      }
      // 停止变化之后才算（变化中一直往后推）
      clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        for (const el of tracked.keys()) apply(el)
        sampleSoon()
      }, RESIZE_SETTLE)
    })
    /** 量一下每块玻璃后面有多亮，定深浅 */
    const sampleTones = async (): Promise<void> => {
      if (!watching || sampling || document.visibilityState === 'hidden') return
      const els = [...tracked.keys()].filter((el) => el.isConnected)
      if (!els.length) return
      sampling = true
      try {
        const rects = els.map((el) => {
          const r = el.getBoundingClientRect()
          return { x: r.left, y: r.top, width: r.width, height: r.height }
        })
        const lumas = await api.app.sampleBackdrop(rects)
        if (!lumas) return
        const themeTone: GlassTone = root.dataset.theme === 'dark' ? 'dark' : 'light'
        els.forEach((el, i) => {
          const measured = lumas[i]
          if (measured == null || !tracked.has(el)) return
          // 量到的是玻璃底色和后面混在一起的：按底色倒推后面有多亮
          const tint = cssColorLuma(getComputedStyle(el).backgroundColor)
          const behind = tint ? backdropLuma(measured, tint[0], tint[1]) : measured
          const tone = nextTone(behind, (el.dataset.glassTone as GlassTone | undefined) ?? themeTone)
          // 和应用的深浅一样时不写（什么都不变）；相反时写上，CSS 换另一套样子
          if (tone === themeTone) delete el.dataset.glassTone
          else if (el.dataset.glassTone !== tone) el.dataset.glassTone = tone
        })
      } catch (err) {
        console.error('[liquid] 量玻璃后面的亮度失败:', err)
      } finally {
        sampling = false
      }
    }
    const sampleSoon = (): void => {
      clearTimeout(toneSoon)
      toneSoon = window.setTimeout(() => void sampleTones(), TONE_SOON)
    }
    const release = (el: HTMLElement): void => {
      unuse(tracked.get(el))
      tracked.delete(el)
      sizes.delete(el)
      ro.unobserve(el)
      el.style.removeProperty('--liquid-lens')
      delete el.dataset.glassTone
    }
    const mo = new MutationObserver((records) => {
      if (records.every((r) => r.target instanceof Element && !!r.target.closest(QUIET))) return
      scheduleScan()
    })
    const scheduleScan = (): void => {
      if (!scanTimer) scanTimer = window.setTimeout(scan, SCAN_DELAY)
    }
    /** 现在该是液态的玻璃：新出现的跟上，还在的按现在的圆角重挑，不再是的拿掉；有液态时才看页面的变动 */
    function scan(): void {
      scanTimer = 0
      const regions = root.dataset.wallpaper === 'true' ? (root.dataset.liquid ?? '').split(/\s+/).filter((r) => r in REGION_SELECTORS) : []
      if (regions.length && !watching) {
        mo.observe(document.body, { childList: true, subtree: true })
        toneTimer = window.setInterval(() => void sampleTones(), TONE_INTERVAL)
      }
      if (!regions.length && watching) {
        mo.disconnect()
        clearInterval(toneTimer)
      }
      watching = regions.length > 0
      const want = new Set<HTMLElement>()
      for (const r of regions) document.querySelectorAll<HTMLElement>(REGION_SELECTORS[r]).forEach((el) => want.add(el))
      for (const el of [...tracked.keys()]) if (!want.has(el)) release(el)
      for (const el of want) {
        if (tracked.has(el)) apply(el)
        else {
          // 大小由 ResizeObserver 一开始的那一次给，到时候再挑滤镜
          tracked.set(el, null)
          ro.observe(el)
        }
      }
    }
    // 玻璃设置一改 ThemeRoot 就重写 data-liquid（圆角滑块、预设也是），这时也重新挑
    const rootMo = new MutationObserver(scheduleScan)
    rootMo.observe(root, { attributes: true, attributeFilter: ['data-liquid', 'data-wallpaper'] })
    scan()
    return () => {
      mo.disconnect()
      rootMo.disconnect()
      ro.disconnect()
      clearTimeout(resizeTimer)
      clearTimeout(scanTimer)
      clearTimeout(toneSoon)
      clearInterval(toneTimer)
      for (const el of tracked.keys()) {
        el.style.removeProperty('--liquid-lens')
        delete el.dataset.glassTone
      }
      tracked.clear()
      sizes.clear()
      for (const f of filters.values()) f.el.remove()
      filters.clear()
    }
  }, [defs])
}
