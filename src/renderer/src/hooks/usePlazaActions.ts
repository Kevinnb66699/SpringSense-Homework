import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { scheduleLabel, type ManualAssignment } from '@shared/manualAssignments'
import { plazaPublishNote, reopensObjection, withdrawsObjection, type PlazaComment, type PlazaFields, type PlazaItem, type PlazaViewer } from '@shared/plaza'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { formatShortTime } from '../ui/format'
import { useManual } from '../store/manualAssignments'
import { usePlaza } from '../store/plaza'

/**
 * 作业广场上的操作（逻辑部分；样子在 components/plaza）：发布、拉取、评论、删除评论（撤回异议）、提出异议、通过 / 拒绝、修改、删除。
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
          content: `发布后所有同学都能看到、拉取到自己的看板，也能讨论、提出异议（作业广场是公开的 GitHub 仓库）。${plazaPublishNote(m.schedule, new Date()) ?? ''}`,
          okText: '发布',
          subject: { title: m.title, meta: scheduleLabel(m.schedule, new Date()) }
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
    /**
     * 删掉讨论里的一条（#47）：先确认（删了不能恢复）。自己还没处理的异议是「撤回」；管理员删处理结果时，那条异议还在、
     * 没有别的处理结果的说它会变回待处理（thread：现在显示的讨论）。删掉后讨论里那一条收起（主进程一分钟内读到了也不显示）
     */
    deleteComment: async (number: number, c: PlazaComment, viewer: Pick<PlazaViewer, 'login'>, thread: PlazaComment[]): Promise<boolean> => {
      const withdraw = withdrawsObjection(viewer, c)
      const what = c.kind === 'objection' ? '异议' : c.kind === 'decision' ? '处理结果' : '评论'
      const content = withdraw
        ? '撤回后这条异议就没有了，发布的人和管理员也不用处理了。不能恢复。'
        : c.kind === 'decision'
          ? reopensObjection(thread, c)
            ? '删掉后那条异议会变回「待处理」（作业广场上的这条作业不变）。不能恢复。'
            : '删掉后讨论里看不到这条处理结果了（作业广场上的这条作业不变）。不能恢复。'
          : c.kind === 'objection' && c.objection?.status !== 'pending'
            ? '删掉后讨论里看不到这条异议了；已经按它改好的内容不变，处理结果留着。不能恢复。'
            : `删掉后大家都看不到这条${what}了（GitHub 上也删掉）。不能恢复。`
      const text = c.kind === 'decision' ? `${c.decision?.approve ? '通过' : '拒绝'}了一条异议` : c.text
      const ok = await fb.confirm({
        title: withdraw ? '撤回这条异议？' : `删除这条${what}？`,
        content,
        okText: withdraw ? '撤回' : '删除',
        danger: true,
        subject: { title: Array.from(text).length > 80 ? `${Array.from(text).slice(0, 80).join('')}…` : text, meta: `@${c.author} · ${formatShortTime(c.createdAt, new Date())}` }
      })
      if (!ok) return false
      return run(
        `delete-comment:${c.id}`,
        async () => {
          usePlaza.getState().setDetail(await api.plaza.deleteComment(number, c.id))
          fb.success(withdraw ? '已撤回这条异议' : `已删除这条${what}`)
        },
        withdraw ? '没能撤回' : '没能删除'
      )
    },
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
