// 冲突标记（<<<<<<< / ||||||| / ======= / >>>>>>>）的解析与替换，纯函数

export interface MarkerHunk {
  /** <<<<<<< 所在行（0 起） */
  start: number
  /** diff3 风格的 ||||||| 行；没有为 null */
  base: number | null
  /** ======= 所在行 */
  sep: number
  /** >>>>>>> 所在行 */
  end: number
}

const isStart = (t: string): boolean => t.startsWith('<<<<<<<')
const isBase = (t: string): boolean => t.startsWith('|||||||')
const isSep = (t: string): boolean => t === '=======' || t === '=======\r'
const isEnd = (t: string): boolean => t.startsWith('>>>>>>>')

/** 从第 from 行（必须是 <<<<<<< 行）开始解析一个完整的冲突块；不完整返回 null */
export function hunkAt(line: (i: number) => string, count: number, from: number): MarkerHunk | null {
  if (from >= count || !isStart(line(from))) return null
  let base: number | null = null
  let sep = -1
  for (let i = from + 1; i < count; i++) {
    const t = line(i)
    if (isStart(t)) return null
    if (sep < 0 && base === null && isBase(t)) base = i
    else if (sep < 0 && isSep(t)) sep = i
    else if (sep >= 0 && isEnd(t)) return { start: from, base, sep, end: i }
  }
  return null
}

/** 文本里所有完整的冲突块 */
export function findHunks(lines: string[]): MarkerHunk[] {
  const out: MarkerHunk[] = []
  for (let i = 0; i < lines.length; i++) {
    const h = hunkAt((n) => lines[n], lines.length, i)
    if (h) {
      out.push(h)
      i = h.end
    }
  }
  return out
}

/** 还剩几处冲突标记（与主进程"标记为已解决"的检查一致：行首 <<<<<<< 或 >>>>>>> 后跟空格） */
export function remainingMarkers(text: string): number {
  let open = 0
  let close = 0
  for (const t of text.split('\n')) {
    if (/^<<<<<<< /.test(t)) open++
    else if (/^>>>>>>> /.test(t)) close++
  }
  return Math.max(open, close)
}

/** 冲突块数（用于「2 处冲突」） */
export const countHunks = (text: string): number => findHunks(text.split('\n')).length

export type HunkPick = 'mine' | 'incoming' | 'both'

/**
 * 一个冲突块替换成哪些行。mineFirst：上半部分（<<<<<<< 到 =======）是不是「我的」——
 * 合并时是（ours = 我的），恢复暂存时反过来（ours = 更新后的版本）
 */
export function pickLines(lines: (i: number) => string, h: MarkerHunk, pick: HunkPick, mineFirst: boolean): string[] {
  const range = (a: number, b: number): string[] => Array.from({ length: Math.max(0, b - a) }, (_, k) => lines(a + k))
  const top = range(h.start + 1, h.base ?? h.sep)
  const bottom = range(h.sep + 1, h.end)
  const mine = mineFirst ? top : bottom
  const incoming = mineFirst ? bottom : top
  return pick === 'mine' ? mine : pick === 'incoming' ? incoming : [...mine, ...incoming]
}
