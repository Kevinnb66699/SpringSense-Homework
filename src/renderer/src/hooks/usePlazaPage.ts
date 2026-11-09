import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { plazaCourseKey, sameCourseKey, samePlazaRepo, type PlazaItem } from '@shared/plaza'
import { withLeaving } from '../lib/leavingRows'
import { useCourses } from '../store/courses'
import { useManual } from '../store/manualAssignments'
import { usePlaza } from '../store/plaza'
import { useRefresh } from '../store/refresh'

const itemKey = (i: PlazaItem): number => i.number

/**
 * 作业广场页面的数据（逻辑部分；样子在 components/plaza）：打开页面时读列表；科目筛选（自己的课 + 全部）；
 * 选中的那一条在地址里（?item=12，看板卡片上的「在作业广场查看」直接跳过来），选了就读它的讨论；哪些已经拉取到看板上了。
 * 没有单独的「刷新广场」：顶栏的「刷新」（和定时自动刷新）一开始，作业广场也马上重新读（不等课程同步完）。
 * 列表的行：重新读到后不在了的（自己刚删掉的、别处删掉的、刷新后不在了的）先留着放完收起的动画（leave 时拿掉）
 */
export function usePlazaPage() {
  const [params, setParams] = useSearchParams()
  const store = usePlaza()
  const statuses = useCourses((s) => s.statuses)
  const manual = useManual((s) => s.items)
  const selected = Number(params.get('item')) || null

  useEffect(() => {
    void usePlaza.getState().load()
  }, [])
  useEffect(() => {
    if (selected) void usePlaza.getState().loadDetail(selected)
  }, [selected])
  const reload = (): void => {
    void usePlaza.getState().load(true)
    if (selected) void usePlaza.getState().loadDetail(selected, true)
  }
  // 顶栏的「刷新」开始了一次（store 里的计数，刷新很快结束也不会漏）：作业广场一起重新读
  const started = useRefresh((s) => s.started)
  const seenStart = useRef(started)
  const reloadRef = useRef(reload)
  reloadRef.current = reload
  useEffect(() => {
    if (started === seenStart.current) return
    seenStart.current = started
    reloadRef.current()
  }, [started])

  // 自己的课：课程代号相同的（同一门课添加了两次）只算一个
  const courses = useMemo(() => {
    const out: { key: string; name: string }[] = []
    for (const s of statuses) {
      const key = plazaCourseKey(s.course)
      if (key && !out.some((c) => sameCourseKey(c.key, key))) out.push({ key, name: s.course.name })
    }
    return out
  }, [statuses])
  const list = store.list
  // 筛选的科目：自己的课在前（一直在），然后是作业广场上有作业的别的科目（别人的课、自己填的科目名如「语文」），作业多的在前
  const subjects = useMemo(() => {
    const counts = new Map<string, { key: string; n: number }>()
    for (const i of list?.items ?? []) {
      if (courses.some((c) => sameCourseKey(c.key, i.course))) continue
      const k = i.course.toLowerCase()
      counts.set(k, { key: counts.get(k)?.key ?? i.course, n: (counts.get(k)?.n ?? 0) + 1 })
    }
    const others = [...counts.values()].sort((a, b) => b.n - a.n).map((o) => ({ key: o.key, name: o.key }))
    return [...courses, ...others]
  }, [courses, list])
  const course = store.course && subjects.some((c) => sameCourseKey(c.key, store.course!)) ? store.course : null

  const items = list?.items ?? []
  const shown = useMemo(() => {
    const all = list?.items ?? []
    return course ? all.filter((i) => sameCourseKey(i.course, course)) : all
  }, [list, course])
  // 换了科目：整个列表重新来（不带上一个科目离开的那几行）
  const [rows, setRows] = useState(() => ({ src: shown, course, rows: withLeaving<PlazaItem>([], shown, itemKey) }))
  let current = rows
  if (rows.src !== shown) {
    current = { src: shown, course, rows: withLeaving(rows.course === course ? rows.rows : [], shown, itemKey) }
    setRows(current)
  }
  const counts = list ? { all: items.length, byKey: items.reduce<Record<string, number>>((m, i) => ({ ...m, [i.course.toLowerCase()]: (m[i.course.toLowerCase()] ?? 0) + 1 }), {}) } : null
  // 已经拉取到看板上的（和自己发布的）：作业广场上的编号
  const pulled = useMemo(() => new Set(manual.flatMap((m) => (m.plaza && list && samePlazaRepo(m.plaza.repo, list.repo) ? [m.plaza.number] : []))), [manual, list])
  const detail = selected ? store.details[selected] : undefined
  // 选中的那条：读到了详情用详情里的（最新），不然用列表里的
  const item: PlazaItem | null = detail?.data?.item ?? items.find((i) => i.number === selected) ?? null

  return {
    list,
    /** 筛选用的科目：自己的课 + 作业广场上别的科目 */
    subjects,
    loading: store.loading,
    error: store.error,
    courses,
    course,
    /** 列表里显示的行（含正在离开的） */
    rows: current.rows,
    /** 这一行离开的动画放完了 */
    leave: (n: number) => setRows((s) => ({ ...s, rows: s.rows.filter((r) => !(r.leaving && r.item.number === n)) })),
    counts,
    removed: store.removed,
    pulled,
    selected,
    item,
    detail,
    /** 自己有这门课时的课程名 */
    courseName: (key: string): string | undefined => courses.find((c) => sameCourseKey(c.key, key))?.name,
    setCourse: (key: string | null) => usePlaza.getState().setCourse(key),
    select: (n: number | null) => setParams(n ? { item: String(n) } : {}, { replace: true }),
    /** 重新读（出错时的「重试」） */
    refresh: reload
  }
}
