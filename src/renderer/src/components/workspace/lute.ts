// 编辑器、预览用的 Lute（Markdown 引擎）：先加载打过中文标点补丁的那份（#35，scripts/lute-cjk.mjs 构建时生成到 public/lute/，跟着热更新发布），
// 加载不了（文件缺了、执行出错）就用 Vditor 自带的，编辑器照样能用，只是 `**重点：**说明` 这种又显示成星号。
// Vditor 自己加载 Lute 时，看到 id 为 vditorLuteScript 的 <script> 就不再加载——但它不等那个脚本加载完就接着用 Lute。
// 所以 id 等加载完才加上（和 Vditor 一样），new Vditor（useLute）、Vditor.md2html（md2html）之前都先等 loadLute()；
// 别处直接用的 window.Lute（markdownBlocks.ts 的 Sanitize）都在编辑器打开之后
import { useEffect, useState } from 'react'
import Vditor from 'vditor'

const ID = 'vditorLuteScript'
const PATCHED = './lute/lute.min.js'
const STOCK = './vditor/dist/js/lute/lute.min.js'

let loading: Promise<void> | null = null
let loaded = false

/** 加载 src：加载完、有 Lute 了返回 true（给它加上 id）；加载不了、没有 Lute 返回 false（去掉它） */
function addLute(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = document.createElement('script')
    s.src = src
    s.onload = () => {
      const ok = typeof (window as { Lute?: { New?: unknown } }).Lute?.New === 'function'
      if (ok) s.id = ID
      else s.remove()
      resolve(ok)
    }
    s.onerror = () => {
      s.remove()
      resolve(false)
    }
    document.head.appendChild(s)
  })
}

/** 加载 Lute（只加载一次）；都加载不了时也照样返回，让 Vditor 自己去加载、报错 */
export function loadLute(): Promise<void> {
  loading ??= (async () => {
    if (!document.getElementById(ID) && !(await addLute(PATCHED))) {
      console.warn('[lute] 加载不了打过补丁的 Lute，改用 Vditor 自带的')
      await addLute(STOCK)
    }
    loaded = true
  })()
  return loading
}

/** Lute 加载好了没有：new Vditor 之前要等它 */
export function useLute(): boolean {
  const [ready, setReady] = useState(loaded)
  useEffect(() => {
    if (!ready) void loadLute().then(() => setReady(true))
  }, [ready])
  return ready
}

/** Vditor.md2html，先等 Lute 加载好 */
export function md2html(markdown: string, options: Parameters<typeof Vditor.md2html>[1]): Promise<string> {
  return loadLute().then(() => Vditor.md2html(markdown, options))
}
