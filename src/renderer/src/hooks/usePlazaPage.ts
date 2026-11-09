import { useEffect, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { plazaCourseKey, sameCourseKey, samePlazaRepo, type PlazaItem } from '@shared/plaza'
import { useCourses } from '../store/courses'
import { useManual } from '../store/manualAssignments'
import { usePlaza } from '../store/plaza'

/**
 * 作业广场页面的数据（逻辑部分；样子在 components/plaza）：打开页面时读列表；科目筛选（自己的课 + 全部）；
 * 选中的那一条在地址里（?item=12，看板卡片上的「在作业广场查看」直接跳过来），选了就读它的讨论；哪些已经拉取到看板上了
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

  // 自己的课：课程代号相同的（同一门课添加了两次）只算一个
  const courses = useMemo(() => {
    const out: { key: string; name: string }[] = []
    for (const s of statuses) {
      const key = plazaCourseKey(s.course)
      if (key && !out.some((c) => sameCourseKey(c.key, key))) out.push({ key, name: s.course.name })
    }
    return out
  }, [statuses])
  const course = store.course && courses.some((c) => sameCourseKey(c.key, store.course!)) ? store.course : null

  const list = store.list
  const items = list?.items ?? []
  const shown = course ? items.filter((i) => sameCourseKey(i.course, course)) : items
  const counts = list ? { all: items.length, byKey: items.reduce<Record<string, number>>((m, i) => ({ ...m, [i.course.toLowerCase()]: (m[i.course.toLowerCase()] ?? 0) + 1 }), {}) } : null
  // 已经拉取到看板上的（和自己发布的）：作业广场上的编号
  const pulled = useMemo(() => new Set(manual.flatMap((m) => (m.plaza && list && samePlazaRepo(m.plaza.repo, list.repo) ? [m.plaza.number] : []))), [manual, list])
  const detail = selected ? store.details[selected] : undefined
  // 选中的那条：读到了详情用详情里的（最新），不然用列表里的
  const item: PlazaItem | null = detail?.data?.item ?? items.find((i) => i.number === selected) ?? null

  return {
    list,
    loading: store.loading,
    error: store.error,
    courses,
    course,
    shown,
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
    refresh: () => {
      void usePlaza.getState().load(true)
      if (selected) void usePlaza.getState().loadDetail(selected, true)
    }
  }
}
