import { useEffect, useMemo, useRef, useState } from 'react'
import { customCssBytes, formatKb } from '@shared/customCss'
import { canEditTheme, safeColor, themeCssError, themePreview, type ThemeFields, type ThemeItem, type ThemePreview, type ThemeSwatches } from '@shared/themes'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { withLeaving } from '../lib/leavingRows'
import { useCustomCss } from '../store/customCss'
import { useRefresh } from '../store/refresh'
import { useThemes } from '../store/themes'
import { useApplyTheme } from './useApplyTheme'
import { useDarkMode } from './useDarkMode'

const itemKey = (i: ThemeItem): number => i.number

/** 预览用的颜色：按应用现在的深浅挑一套，只留颜色的写法（不是颜色的当没写，界面上用现在的颜色） */
export function useThemeSwatches(): (preview: ThemePreview) => ThemeSwatches {
  const dark = useDarkMode()
  return (preview) => {
    const s = dark ? preview.dark : preview.light
    const ok = (v: string | null): string | null => (safeColor(v) ? v : null)
    return { paper: ok(s.paper), surface: ok(s.surface), primary: ok(s.primary), text: ok(s.text), rail: ok(s.rail) }
  }
}

/** 发布 / 更新的弹窗 */
export type ThemeForm = { mode: 'publish' } | { mode: 'edit'; item: ThemeItem }

/**
 * 外观壁纸 →「主题工坊」这一页的数据和操作（样子在 components/appearance/ThemeWorkshop.tsx）：
 * 第一次打开这一页时读列表；顶栏的「刷新」（和定时自动刷新）一开始也马上重新读（同作业广场，不另放刷新按钮）。
 * 套用（换掉自定义 CSS 先试用：不点「保留」到时间自动撤销）、点 👍、发布自己现在的自定义 CSS、发布的人或管理员更新 / 删除。
 * 列表的卡片：重新读到后不在了的先留着放完离开的动画（leave 时拿掉）
 */
export function useThemeWorkshop() {
  const store = useThemes()
  const css = useCustomCss((s) => s.css)
  const fb = useFeedback()
  const applyTheme = useApplyTheme()
  const swatches = useThemeSwatches()
  const [busy, setBusy] = useState<string[]>([])
  const [form, setForm] = useState<ThemeForm | null>(null)

  useEffect(() => {
    void useThemes.getState().load()
  }, [])
  // 顶栏的「刷新」开始了一次（store 里的计数，刷新很快结束也不会漏）：一起重新读
  const started = useRefresh((s) => s.started)
  const seenStart = useRef(started)
  useEffect(() => {
    if (started === seenStart.current) return
    seenStart.current = started
    void useThemes.getState().load(true)
  }, [started])

  const list = store.list
  const items = useMemo(() => list?.items ?? [], [list])
  const [rows, setRows] = useState(() => ({ src: items, rows: withLeaving<ThemeItem>([], items, itemKey) }))
  let current = rows
  if (rows.src !== items) {
    current = { src: items, rows: withLeaving(rows.rows, items, itemKey) }
    setRows(current)
  }
  const viewer = list?.viewer ?? null

  const run = async (key: string, fn: () => Promise<unknown>, failTitle: string): Promise<boolean> => {
    if (busy.includes(key)) return false
    setBusy((ks) => [...ks, key])
    try {
      await fn()
      return true
    } catch (err) {
      fb.error(err, failTitle)
      return false
    } finally {
      setBusy((ks) => ks.filter((k) => k !== key))
    }
  }
  const openExternal = (url: string): void => void api.app.openExternal(url).catch((err) => fb.error(err, '打开链接失败'))
  const minePreview = useMemo(() => ({ error: themeCssError(css), preview: themePreview(css), size: formatKb(customCssBytes(css)) }), [css])

  return {
    list,
    loading: store.loading,
    error: store.error,
    viewer,
    /** 卡片（含正在离开的） */
    rows: current.rows,
    /** 这一张离开的动画放完了 */
    leave: (n: number) => setRows((s) => ({ ...s, rows: s.rows.filter((r) => !(r.leaving && r.item.number === n)) })),
    swatches,
    busy: (key: string): boolean => busy.includes(key),
    /** 能更新、删除：发布的人或管理员 */
    canEdit: (item: ThemeItem): boolean => !!viewer && canEditTheme(viewer, item.author),
    /** 自己现在的自定义 CSS（发布、更新时用）：大小、不能发布的原因、预览的颜色 */
    mine: { size: minePreview.size, error: minePreview.error, swatches: swatches(minePreview.preview) },
    retry: () => void useThemes.getState().load(true),
    openRepo: () => list && openExternal(list.repoUrl),
    openItem: (item: ThemeItem) => openExternal(item.url),
    /** 套用：先从主进程拿 CSS（拿的时候再查一遍能不能用），换掉自定义 CSS 先试用（别人写的：不点「保留」到时间自动撤销，见 ThemeTrialBar） */
    apply: (item: ThemeItem) => run(`apply:${item.number}`, () => applyTheme(item.name, () => api.themes.css(item.number), { trial: true }), '没能套用'),
    like: (item: ThemeItem) =>
      run(`like:${item.number}`, async () => useThemes.getState().put(await api.themes.like(item.number, !item.liked)), item.liked ? '没能取消 👍' : '没能点 👍'),
    form,
    openPublish: () => setForm({ mode: 'publish' }),
    openEdit: (item: ThemeItem) => setForm({ mode: 'edit', item }),
    closeForm: () => setForm(null),
    /** 发布 / 更新（replaceCss：更新时把 CSS 换成自己现在的）；成功后关掉弹窗 */
    submit: async (f: ThemeForm, fields: ThemeFields, replaceCss: boolean): Promise<void> => {
      const ok =
        f.mode === 'publish'
          ? await run(
              'publish',
              async () => {
                const item = await api.themes.publish({ ...fields, css })
                useThemes.getState().put(item, true)
                fb.success(`已把「${item.name}」发布到主题工坊`)
              },
              '没能发布'
            )
          : await run(
              `edit:${f.item.number}`,
              async () => {
                useThemes.getState().put(await api.themes.edit(f.item.number, { ...fields, ...(replaceCss ? { css } : {}) }))
                fb.success('已更新，大家下次打开主题工坊时看到的就是新的')
              },
              '没能更新'
            )
      if (ok) setForm(null)
    },
    remove: async (item: ThemeItem): Promise<void> => {
      const ok = await fb.confirm({
        title: '从主题工坊删掉这个主题？',
        content: '删掉后大家在主题工坊里看不到它了。已经套用了的同学不受影响（套用是复制了一份）。',
        okText: '删除',
        danger: true,
        subject: { title: item.name, meta: `@${item.author}` }
      })
      if (!ok) return
      await run(
        `close:${item.number}`,
        async () => {
          await api.themes.close(item.number)
          useThemes.getState().markRemoved(item.number)
          fb.success('已从主题工坊删掉')
        },
        '没能删除'
      )
    }
  }
}
