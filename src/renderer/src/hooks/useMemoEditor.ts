import { useState } from 'react'
import type { AssignmentInfo } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'

/** 写备忘的弹窗状态：open 打开（传要写备忘的作业），save 保存后用接口返回的最新信息调用 onSaved 并关闭；失败时提示，弹窗留着 */
export function useMemoEditor(onSaved: (info: AssignmentInfo) => void) {
  const fb = useFeedback()
  const [editing, setEditing] = useState<AssignmentInfo | null>(null)
  return {
    editing,
    open: setEditing,
    close: () => setEditing(null),
    async save(memo: string): Promise<void> {
      if (!editing) return
      try {
        onSaved(await api.assignments.setMemo(editing.key, memo))
        fb.success(memo.trim() ? '备忘已保存' : '已删掉备忘')
        setEditing(null)
      } catch (err) {
        fb.error(err, '保存备忘失败')
      }
    }
  }
}
