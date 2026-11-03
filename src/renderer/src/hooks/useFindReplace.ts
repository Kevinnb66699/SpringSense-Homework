import { useEffect, useRef, useState } from 'react'
import type Vditor from 'vditor'
import { isMod } from '../components/workspace/editorKeys'
import { compileQuery, escapeRe, indexAtOrAfter, ownsFindKey, type Match, type Pos } from '../components/workspace/findReplace'
import { createVditorFind, type FindEngine } from '../components/workspace/vditorFind'
import { useOpenMotion, type OpenMotion } from './useOpenMotion'

/** 查找栏的状态和操作（FindBar 显示它） */
export interface FindReplace {
  open: boolean
  /** 展开了替换那一行 */
  replaceOpen: boolean
  query: string
  replacement: string
  caseSensitive: boolean
  regex: boolean
  /** 正则写得不对时的说明 */
  error: string | null
  total: number
  /** 当前是第几处（从 0 开始），没有是 -1 */
  current: number
  /** 刚全部替换完：「已替换 3 处」 */
  notice: string | null
  /** 第几次全部替换（每次都重新显示「已替换 n 处」，处数一样也是） */
  noticeId: number
  /** 查找栏打开 / 关上的动画（关上时放完才拿掉；样子在 FindBar.module.css） */
  barMotion: OpenMotion
  /** 替换那一行展开 / 收起的动画（收起时放完才拿掉） */
  replaceMotion: OpenMotion
  barRef: React.RefObject<HTMLDivElement | null>
  findRef: React.RefObject<HTMLInputElement | null>
  replaceRef: React.RefObject<HTMLInputElement | null>
  setQuery(query: string): void
  setReplacement(text: string): void
  toggleCase(): void
  toggleRegex(): void
  toggleReplace(): void
  next(): void
  prev(): void
  replace(): void
  replaceAll(): void
  /** 关闭（× 按钮）：焦点回到编辑区，选中当前匹配 */
  close(): void
}

/** 打字找：停顿这么久再找；编辑区的字变了：停顿这么久再重新找 */
const QUERY_DELAY = 80
const CHANGE_DELAY = 150

/** 上一次查找的字和选项：所有 Markdown 编辑器共用（和 VS Code、macOS 一样，换个文件按 ⌘F 还是它） */
const last = { query: '', replacement: '', caseSensitive: false, regex: false }
/** 文件从磁盘重新载入时编辑器整个重建（换了 key）：开着的查找栏交给新的编辑器，同一次渲染里接上，接不上的下一轮丢掉 */
const handoff = new Map<string, { replaceOpen: boolean }>()

/**
 * Markdown 编辑器的查找、替换（VS Code 的习惯）：⌘F（Windows 上 Ctrl+F）打开查找栏，选中的一行字预填进去；⌥⌘F 连替换一起打开；
 * 打字时就找（从光标、或者上一次跳到 / 替换的那一处往后），↵ / ⇧↵ 下一个 / 上一个（到头了从另一头接着）；替换输入框里 ↵ 替换当前这处；
 * Esc 关闭，焦点回到编辑区并选中当前匹配。替换后在查找栏里按 ⌘Z 撤销的是替换（在输入框里打了字、重新打开之后是撤销输入框里的字）。
 * host：Vditor 挂在里面的元素；vditor：初始化好的 Vditor（还没好是 null）；docPath：这个 md 的路径（重新载入时接上查找栏）
 */
export function useFindReplace(host: React.RefObject<HTMLElement | null>, vditor: Vditor | null, docPath: string): FindReplace {
  const [open, setOpen] = useState(false)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [query, setQueryState] = useState(last.query)
  const [replacement, setReplacementState] = useState(last.replacement)
  const [caseSensitive, setCaseSensitive] = useState(last.caseSensitive)
  const [regex, setRegex] = useState(last.regex)
  const [error, setError] = useState<string | null>(null)
  const [total, setTotal] = useState(0)
  const [current, setCurrent] = useState(-1)
  const [notice, setNotice] = useState<string | null>(null)
  const [noticeId, setNoticeId] = useState(0)
  const [focusReq, setFocusReq] = useState<{ field: 'find' | 'replace' } | null>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const findRef = useRef<HTMLInputElement>(null)
  const replaceRef = useRef<HTMLInputElement>(null)
  /**
   * 下一次 open / replaceOpen 变了不放动画（用过一次就清掉）：bar——重新载入时接过来的查找栏直接开着（编辑器整个重建了，不重放打开的动画）；
   * row——⌥⌘F 连替换一起打开时替换那一行跟着查找栏出来，不再单独展开
   */
  const [still, setStill] = useState({ bar: false, row: false })
  const barMotion = useOpenMotion(open, still.bar)
  const replaceMotion = useOpenMotion(replaceOpen, still.row)
  useEffect(() => {
    if (still.bar || still.row) setStill({ bar: false, row: false })
  }, [still])

  // 按键、定时器里用的最新值（设置时马上改，不等重新渲染）
  const opts = useRef({ open: false, replaceOpen: false, query: last.query, replacement: last.replacement, caseSensitive: last.caseSensitive, regex: last.regex })
  const engine = useRef<FindEngine | null>(null)
  const matches = useRef<Match[]>([])
  const index = useRef(-1)
  /** 打开查找栏时编辑器里的光标，跳到 / 替换了一处之后是那里：打字找、换选项的时候从这里往后找第一处 */
  const anchor = useRef<Pos | null>(null)
  /** 当前匹配的位置：编辑区的字变了之后还找它 */
  const curPos = useRef<Pos | null>(null)
  /** 替换之后还没在输入框里打过字：这时查找栏里的 ⌘Z 撤销的是替换 */
  const replaced = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** 等着的重新查找（flush 时马上做）；kind：打字的那次优先，字变了的不顶掉它 */
  const pending = useRef<{ kind: 'query' | 'doc'; run: () => void } | null>(null)

  const later = (kind: 'query' | 'doc', ms: number, run: () => void): void => {
    clearTimeout(timer.current)
    pending.current = { kind, run }
    timer.current = setTimeout(() => {
      pending.current = null
      run()
    }, ms)
  }
  const flush = (): void => {
    const p = pending.current
    if (p) p.run()
  }

  /** 当前匹配换成第 i 处（-1 没有）并画出来 */
  const show = (i: number, reveal: boolean): void => {
    const m = matches.current[i]
    index.current = m ? i : -1
    curPos.current = m ? { block: m.block, offset: m.start } : null
    setCurrent(index.current)
    engine.current?.paint(matches.current, index.current, reveal)
  }

  /** 重新找一遍：当前匹配是 from 处或后面的第一处 */
  const refresh = (from: Pos | null, reveal: boolean): void => {
    clearTimeout(timer.current)
    pending.current = null
    const eng = engine.current
    if (!eng || !opts.current.open) return
    const re = compileQuery(opts.current.query, opts.current)
    setError(re && !(re instanceof RegExp) ? re.error : null)
    matches.current = re instanceof RegExp ? eng.search(re) : []
    setTotal(matches.current.length)
    show(indexAtOrAfter(matches.current, from), reveal)
  }

  const setQuery = (q: string): void => {
    opts.current.query = last.query = q
    setQueryState(q)
    setNotice(null)
    replaced.current = false
    later('query', QUERY_DELAY, () => refresh(anchor.current, true))
  }
  const setReplacement = (text: string): void => {
    opts.current.replacement = last.replacement = text
    setReplacementState(text)
    replaced.current = false
  }
  const toggle = (key: 'caseSensitive' | 'regex'): void => {
    const on = !opts.current[key]
    opts.current[key] = last[key] = on
    if (key === 'regex') setRegex(on)
    else setCaseSensitive(on)
    setNotice(null)
    refresh(anchor.current, true)
  }

  /** ⌘F / ⌥⌘F。fromEditor：在编辑区里按的（光标、选中的字从这里取） */
  const openBar = (withReplace: boolean, fromEditor: boolean): void => {
    const eng = engine.current
    const o = opts.current
    if (!eng) return
    const fresh = fromEditor || !o.open
    if (fresh) {
      anchor.current = eng.caret()
      // 上一次查找的字和选项（在别的 Markdown 编辑器里找的也是）
      Object.assign(o, last)
      setQueryState(last.query)
      setReplacementState(last.replacement)
      setCaseSensitive(last.caseSensitive)
      setRegex(last.regex)
      const seed = fromEditor ? eng.selectedText() : null
      if (seed) {
        // 正则模式下选中的字按字面找（和 VS Code 一样）
        o.query = last.query = o.regex ? escapeRe(seed) : seed
        setQueryState(o.query)
      }
      replaced.current = false
    }
    if (withReplace) {
      if (!o.open) setStill({ bar: false, row: true })
      o.replaceOpen = true
      setReplaceOpen(true)
    }
    if (fresh) {
      o.open = true
      setOpen(true)
      setNotice(null)
      refresh(anchor.current, true)
    }
    // 替换：查找框里已经有字时直接填替换成什么
    setFocusReq({ field: withReplace && o.query ? 'replace' : 'find' })
  }

  const close = (toEditor: boolean): void => {
    if (!opts.current.open) return
    // 刚打完字马上 Esc：先按打的字找（选中的是它的匹配，不是上一次的）
    if (toEditor) flush()
    clearTimeout(timer.current)
    pending.current = null
    opts.current.open = false
    setOpen(false)
    setNotice(null)
    replaced.current = false
    const m = matches.current[index.current]
    matches.current = []
    engine.current?.clear()
    if (toEditor) engine.current?.focusEditor(m ?? null)
  }

  const step = (d: 1 | -1): void => {
    flush()
    const n = matches.current.length
    if (!n) return
    setNotice(null)
    show(index.current < 0 ? (d > 0 ? 0 : n - 1) : (index.current + d + n) % n, true)
    engine.current?.pulse()
    anchor.current = curPos.current
  }

  const replaceOne = (): void => {
    flush()
    const eng = engine.current
    const m = matches.current[index.current]
    if (!eng || !m) return
    setNotice(null)
    const pos = eng.replace([m], opts.current.replacement, opts.current.regex)
    replaced.current = true
    if (pos) anchor.current = pos
    refresh(pos, true)
    engine.current?.pulse()
  }

  const replaceAll = (): void => {
    flush()
    const eng = engine.current
    const list = matches.current
    if (!eng || !list.length) return
    eng.replace(list, opts.current.replacement, opts.current.regex)
    replaced.current = true
    refresh(anchor.current, false)
    setNotice(`已替换 ${list.length} 处`)
    setNoticeId((n) => n + 1)
  }

  const undo = (redo: boolean): void => {
    setNotice(null)
    engine.current?.undo(redo)
    refresh(curPos.current, true)
  }

  // 按键处理用的最新函数
  const act = useRef({ openBar, close, step, replaceOne, undo })
  act.current = { openBar, close, step, replaceOne, undo }

  // 重新载入（编辑器换了 key 重建）：接上旧编辑器开着的查找栏（在下面接上编辑器之前）
  useEffect(() => {
    const h = handoff.get(docPath)
    if (h) {
      handoff.delete(docPath)
      opts.current.open = true
      opts.current.replaceOpen = h.replaceOpen
      setStill({ bar: true, row: true })
      setOpen(true)
      setReplaceOpen(h.replaceOpen)
    }
    return () => {
      if (!opts.current.open) return
      handoff.set(docPath, { replaceOpen: opts.current.replaceOpen })
      setTimeout(() => handoff.delete(docPath), 0)
    }
  }, [docPath])

  /** 编辑区上面被查找栏挡住多高：按栏的布局算，打开时滑进来的动画（transform）不算，刚打开就是最后的位置 */
  const inset = (): number => {
    const bar = barRef.current
    const h = host.current
    const parent = bar?.offsetParent
    return bar && h && parent ? Math.max(0, parent.getBoundingClientRect().top + bar.offsetTop + bar.offsetHeight - h.getBoundingClientRect().top) : 0
  }

  // 编辑器好了（或重建了）：接上查找；查找栏开着（重新载入时接过来的）就在新的内容里重新找。编辑区的字变了，停顿后重新找，当前匹配尽量不变
  useEffect(() => {
    const h = host.current
    if (!vditor || !h) return
    const eng = createVditorFind(h, vditor, inset)
    engine.current = eng
    const off = eng.onChange(() => {
      if (opts.current.open && pending.current?.kind !== 'query') later('doc', CHANGE_DELAY, () => refresh(curPos.current, false))
    })
    if (opts.current.open) {
      eng.space(inset())
      refresh(anchor.current, false)
    }
    return () => {
      off()
      eng.destroy()
      engine.current = null
    }
  }, [vditor, host])

  // 查找栏开着时编辑区上面多留出它挡住的高度（VS Code 的 addExtraSpaceOnTop）：第一行里的匹配也能滚到查找栏下面（重新载入时在上面接上编辑器时留）。
  // 刚打开（第一次找时查找栏还没画出来）、展开 / 收起替换（栏的高度变了）之后，当前匹配重新滚进来。
  // 替换那一行的高度有过渡：放完（replaceMotion.moving 变回 false）再按最后的高度留一次、滚一次
  useEffect(() => {
    const eng = engine.current
    if (!eng) return
    eng.space(open ? inset() : 0)
    if (open) eng.paint(matches.current, index.current, true)
  }, [open, replaceOpen, replaceMotion.moving])

  // 打开后把焦点放进输入框，选中里面的字
  useEffect(() => {
    if (!focusReq) return
    const el = (focusReq.field === 'replace' ? replaceRef : findRef).current
    el?.focus()
    el?.select()
  }, [focusReq])

  // 按键（捕获阶段，先于 Vditor 和 editorKeys.ts）：⌘F、⌥⌘F 不交给 Vditor；别的只在查找栏开着时管
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // 输入法正在输入时（拼音还没上屏）的回车、Esc 不管
      if (e.isComposing || e.keyCode === 229) return
      const h = host.current
      const eng = engine.current
      const t = e.target as Node | null
      if (!h || !eng || !t) return
      const inBar = !!barRef.current?.contains(t)
      const inEditor = h.contains(t)
      // 焦点在别处：在文件树、标签、按钮上（或者 body）时看得见的那个编辑器管，在输入框、终端里时不管（见 ownsFindKey）
      if (!inBar && !inEditor && !(eng.visible() && ownsFindKey(t as HTMLElement, h))) return
      const stop = (): void => {
        e.preventDefault()
        e.stopPropagation()
      }
      const mod = isMod(e)
      if (mod && !e.shiftKey && e.code === 'KeyF') {
        stop()
        act.current.openBar(e.altKey, inEditor)
        return
      }
      if (!opts.current.open) return
      if (e.key === 'Escape' && !mod && !e.shiftKey && !e.altKey) {
        // 在编辑区里按 Esc 也关掉查找栏，焦点、光标不动（Esc 照样交给 Vditor）；焦点掉到了 body 上（点了查找栏的空白处）时也关掉，回到编辑区
        const atBody = t === h.ownerDocument?.body
        if (inBar) stop()
        if (inBar || inEditor || atBody) act.current.close(inBar || atBody)
        return
      }
      if (!inBar) return
      const field = t === findRef.current || t === replaceRef.current
      if (mod && !e.altKey && e.code === 'KeyZ') {
        if (field && !replaced.current) return
        stop()
        act.current.undo(e.shiftKey)
        return
      }
      if (e.key === 'Enter' && !mod && !e.altKey) {
        if (t === findRef.current) {
          stop()
          act.current.step(e.shiftKey ? -1 : 1)
        } else if (t === replaceRef.current && !e.shiftKey) {
          stop()
          act.current.replaceOne()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [host])

  useEffect(() => () => clearTimeout(timer.current), [])

  return {
    open,
    replaceOpen,
    query,
    replacement,
    caseSensitive,
    regex,
    error,
    total,
    current,
    notice,
    noticeId,
    barMotion,
    replaceMotion,
    barRef,
    findRef,
    replaceRef,
    setQuery,
    setReplacement,
    toggleCase: () => toggle('caseSensitive'),
    toggleRegex: () => toggle('regex'),
    toggleReplace: () => {
      opts.current.replaceOpen = !opts.current.replaceOpen
      setReplaceOpen(opts.current.replaceOpen)
      // 收起时焦点在替换框里：放到查找框（不然替换框没了，焦点掉到 body 上）
      const r = replaceRef.current
      if (!opts.current.replaceOpen && r && r.ownerDocument.activeElement === r) setFocusReq({ field: 'find' })
    },
    next: () => step(1),
    prev: () => step(-1),
    replace: replaceOne,
    replaceAll,
    close: () => close(true)
  }
}
