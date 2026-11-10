import { useMemo, useRef, useState } from 'react'
import type { EditorView } from '@codemirror/view'
import { CUSTOM_CSS_MAX_BYTES, customCssBytes, formatKb } from '@shared/customCss'
import { useFeedback } from '../lib/feedback'
import { activeCss, useCustomCss, type SavedCss } from '../store/customCss'
import { CSS_VARIABLE_GROUPS, CSS_VARIABLES, declaration, declarationInsert, variableMatches } from '../theme/cssVariables'
import { useCssVariableValues } from './useCssVariableValues'

/** 「恢复默认」「导入」后的「撤销」能点多久（秒） */
const UNDO_SECONDS = 8
const NAMES = CSS_VARIABLES.map((v) => v.name)

/** 外观壁纸 →「自定义 CSS」这一页的数据和操作（样子在 components/appearance/CustomCssPanel.tsx） */
export function useCustomCssPanel() {
  const s = useCustomCss()
  const fb = useFeedback()
  const view = useRef<EditorView | null>(null)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const values = useCssVariableValues(NAMES, activeCss(s))
  const groups = useMemo(
    () => CSS_VARIABLE_GROUPS.map((g) => ({ ...g, vars: g.vars.map((v) => ({ ...v, shown: variableMatches(query, v.name, v.desc) })) })),
    [query]
  )
  const shownCount = groups.reduce((n, g) => n + g.vars.filter((v) => v.shown).length, 0)

  const run = async (action: () => Promise<void>, title: string): Promise<void> => {
    setBusy(true)
    try {
      await action()
    } catch (e) {
      fb.error(e, title)
    } finally {
      setBusy(false)
    }
  }
  const undo = (previous: SavedCss) => ({ label: '撤销', onClick: () => void s.restore(previous).catch((e) => fb.error(e, '撤销失败')) })

  return {
    loaded: s.loaded,
    css: s.css,
    enabled: s.enabled,
    skipped: s.skipped,
    error: s.error,
    busy,
    /** 「12.3 KB / 200 KB」 */
    size: `${formatKb(customCssBytes(s.css))} / ${CUSTOM_CSS_MAX_BYTES / 1024} KB`,
    /** 已经是默认的（没写 CSS、开关开着）：「恢复默认」点不了 */
    isDefault: !s.css && s.enabled,
    groups,
    shownCount,
    query,
    setQuery,
    values,
    edit: s.edit,
    resume: s.resume,
    onView(v: EditorView | null) {
      view.current = v
    },
    setEnabled: (enabled: boolean) => void s.setEnabled(enabled).catch((e) => fb.error(e, '开关没保存')),
    /** 点了一个变量：「--名字: 现在的值 !important;」插到光标那里（不在 { } 里时套上 :root { }），焦点回到编辑器 */
    insert(name: string) {
      const decl = declaration(name, values[name] ?? '')
      const v = view.current
      if (!v) return s.edit(s.css + declarationInsert(s.css, s.css.length, decl).insert)
      const pos = v.state.selection.main.head
      const ins = declarationInsert(v.state.doc.toString(), pos, decl)
      v.dispatch({ changes: { from: ins.from, insert: ins.insert }, selection: { anchor: ins.cursor }, scrollIntoView: true, userEvent: 'input' })
      v.focus()
    },
    reset: () =>
      run(async () => {
        const previous = await s.reset()
        fb.success('已恢复默认：清空了自定义 CSS', { duration: UNDO_SECONDS, action: undo(previous) })
      }, '恢复默认失败'),
    importFile: () =>
      run(async () => {
        const result = await s.importFile()
        if (result) fb.success(`已导入 ${result.name}`, { duration: UNDO_SECONDS, action: undo(result.previous) })
      }, '导入失败'),
    exportFile: () =>
      run(async () => {
        if (await s.exportFile()) fb.success('自定义 CSS 已导出')
      }, '导出失败')
  }
}
