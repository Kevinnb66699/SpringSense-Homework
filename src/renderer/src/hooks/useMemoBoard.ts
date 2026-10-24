import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { AssignmentInfo, Memo, MemoInput } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useAssignments } from '../store/assignments'
import { useMemos } from '../store/memos'

/**
 * 备忘录页的数据和操作：没完成 / 已完成两组（已完成的默认收起）、新建和编辑的弹窗、标记完成、删除（先确认）、打开搬自作业备忘的那个作业；
 * 地址带 ?memo=<id>（点了备忘提醒）时定位到这条备忘（在已完成里的先展开），highlight.key 每次打开都不同，页面据此滚动过去
 */
export function useMemoBoard() {
  const navigate = useNavigate()
  const location = useLocation()
  const fb = useFeedback()
  const { items, loaded, error, load, upsert, drop } = useMemos()
  const assignments = useAssignments((s) => s.items)
  /** 'new' = 新建；null = 没在编辑 */
  const [editing, setEditing] = useState<Memo | 'new' | null>(null)
  const [showDone, setShowDone] = useState(false)
  const [highlight, setHighlight] = useState<{ id: string; key: string } | null>(null)

  const target = new URLSearchParams(location.search).get('memo')
  useEffect(() => {
    if (!target || !loaded) return
    const memo = useMemos.getState().items.find((m) => m.id === target)
    if (!memo) return
    if (memo.done) setShowDone(true)
    setHighlight({ id: target, key: location.key })
  }, [target, location.key, loaded])

  /** 搬自作业备忘、那个作业还在看板上 */
  const assignmentOf = (m: Memo): AssignmentInfo | null => (m.assignmentKey ? (assignments.find((a) => a.key === m.assignmentKey) ?? null) : null)

  return {
    loaded,
    error,
    reload: load,
    active: items.filter((m) => !m.done),
    done: items.filter((m) => m.done),
    showDone,
    toggleShowDone: () => setShowDone((v) => !v),
    highlight,
    editing,
    startCreate: () => setEditing('new'),
    startEdit: (m: Memo) => setEditing(m),
    closeEditor: () => setEditing(null),
    /** 保存弹窗里的内容；成功关掉弹窗，失败提示、弹窗留着 */
    async save(draft: MemoInput): Promise<void> {
      if (!editing) return
      try {
        upsert(editing === 'new' ? await api.memos.create(draft) : await api.memos.update(editing.id, draft))
        fb.success(editing === 'new' ? '已新建备忘' : '备忘已保存')
        setEditing(null)
      } catch (err) {
        fb.error(err, '保存备忘失败')
      }
    },
    async toggleDone(m: Memo): Promise<void> {
      try {
        upsert(await api.memos.update(m.id, { done: !m.done }))
        fb.success(m.done ? '已取消完成' : '已标记完成')
      } catch (err) {
        fb.error(err, '操作失败')
      }
    },
    async remove(m: Memo): Promise<void> {
      const ok = await fb.confirm({
        title: '删除这条备忘？',
        content: '删除后不能恢复。',
        okText: '删除',
        danger: true,
        icon: 'trash',
        subject: { title: m.title, meta: m.content ? m.content.split('\n')[0] : undefined }
      })
      if (!ok) return
      try {
        await api.memos.delete(m.id)
        drop(m.id)
        fb.success('已删除备忘')
      } catch (err) {
        fb.error(err, '删除备忘失败')
      }
    },
    assignmentOf,
    openAssignment(a: AssignmentInfo): void {
      navigate(`/assignment/${encodeURIComponent(a.courseId)}/${encodeURIComponent(a.dir)}`)
    }
  }
}

export type MemoBoard = ReturnType<typeof useMemoBoard>
