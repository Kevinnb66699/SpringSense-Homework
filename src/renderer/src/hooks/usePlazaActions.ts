import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { scheduleLabel, type ManualAssignment } from '@shared/manualAssignments'
import type { PlazaFields, PlazaItem } from '@shared/plaza'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useManual } from '../store/manualAssignments'
import { usePlaza } from '../store/plaza'

/**
 * 作业广场上的操作（逻辑部分；样子在 components/plaza）：发布、拉取、评论、提出异议、通过 / 拒绝、修改、删除。
 * 每个操作记着「正在做」（按钮转圈、不能连点），做完给提示；成功返回 true（弹窗、输入框据此收起、清空）
 */
export function usePlazaActions() {
  const fb = useFeedback()
  const navigate = useNavigate()
  const [busy, setBusy] = useState<string[]>([])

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

  return {
    /** 这个操作正在做（key 见各操作） */
    busy: (key: string): boolean => busy.includes(key),
    /**
     * 发布一个手动作业（看板「…」菜单里的、添加作业时勾选的）。confirm：先问一句（发布后谁都能看到）；failTitle：失败时提示的开头；
     * subject：不属于任何课时自己填的科目名（如 语文）
     */
    publish: async (m: ManualAssignment, opts: { confirm?: boolean; failTitle?: string; subject?: string } = {}): Promise<boolean> => {
      if (opts.confirm) {
        const ok = await fb.confirm({
          title: '发布到作业广场？',
          content: '发布后所有同学都能看到、拉取到自己的看板，也能讨论、提出异议（作业广场是公开的 GitHub 仓库）。',
          okText: '发布',
          subject: { title: m.title, meta: scheduleLabel(m.schedule) }
        })
        if (!ok) return false
      }
      return run(
        `publish:${m.id}`,
        async () => {
          const item = await api.plaza.publish(m.id, opts.subject ? { subject: opts.subject } : undefined)
          void useManual.getState().load()
          void usePlaza.getState().load()
          fb.success(`已把「${m.title}」发布到作业广场`, { action: { label: '去看看', onClick: () => navigate(`/plaza?item=${item.number}`) } })
        },
        opts.failTitle ?? '没能发布到作业广场'
      )
    },
    pull: (item: PlazaItem): Promise<boolean> =>
      run(
        `pull:${item.number}`,
        async () => {
          useManual.getState().upsert(await api.plaza.pull(item.number))
          fb.success(`已把「${item.title}」拉取到作业看板`, { action: { label: '去看板', onClick: () => navigate('/') } })
        },
        '没能拉取'
      ),
    comment: (number: number, text: string): Promise<boolean> =>
      run(`comment:${number}`, async () => usePlaza.getState().setDetail(await api.plaza.comment(number, text)), '没能发表评论'),
    /** seen：打开表单时的内容（这期间这条又改过时，主进程只提自己改了的那几项） */
    object: (number: number, fields: PlazaFields, reason: string, seen?: PlazaFields): Promise<boolean> =>
      run(
        `object:${number}`,
        async () => {
          usePlaza.getState().setDetail(await api.plaza.object(number, { fields, reason, ...(seen ? { seen } : {}) }))
          fb.success('已提出异议，等发布的人或管理员处理')
        },
        '没能提出异议'
      ),
    /** seen：这条异议现在显示的内容（提出的人刚改过时不处理，重新读一下讨论给他看改成了什么） */
    decide: (number: number, objection: number, approve: boolean, seen: PlazaFields): Promise<boolean> =>
      run(
        `decide:${objection}`,
        async () => {
          try {
            usePlaza.getState().setDetail(await api.plaza.decide(number, objection, approve, seen))
          } catch (err) {
            void usePlaza.getState().loadDetail(number)
            throw err
          }
          fb.success(approve ? '已通过，作业广场上的这条已经按异议改好了' : '已拒绝这条异议')
        },
        approve ? '没能通过' : '没能拒绝'
      ),
    edit: (number: number, fields: PlazaFields): Promise<boolean> =>
      run(
        `edit:${number}`,
        async () => {
          usePlaza.getState().setDetail(await api.plaza.edit(number, fields))
          fb.success('已修改，拉取了它的同学下次打开作业广场或刷新时跟着改')
        },
        '没能修改'
      ),
    close: async (item: PlazaItem): Promise<boolean> => {
      const ok = await fb.confirm({
        title: '从作业广场删掉这条作业？',
        content: '删掉后大家在作业广场上看不到它了。已经拉取到看板上的那份还在，只是不再跟着更新。',
        okText: '删除',
        danger: true,
        subject: { title: item.title, meta: `@${item.author}` }
      })
      if (!ok) return false
      return run(
        `close:${item.number}`,
        async () => {
          await api.plaza.close(item.number)
          usePlaza.getState().markRemoved(item.number)
          fb.success('已从作业广场删掉')
        },
        '没能删除'
      )
    }
  }
}
