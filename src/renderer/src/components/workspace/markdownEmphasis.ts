/**
 * ⌘B / ⌘I / ⌘D、「加粗」加在哪（#35）：CommonMark（GitHub 也是）里 ** 里面紧挨着标点、外面紧挨着字时不算加粗，
 * 选中「重点」、重点： 再加粗写成的 `这是**「重点」**内容`、`**重点：**说明` 在 GitHub 上显示成星号。
 * 应用里的 Lute 打过补丁，中文旁边的这种也显示成加粗（scripts/lute-cjk.mjs），但应用自己写的要哪里都能显示：
 * 有一边不行时把两头的标点都挪到标记外面（`「**重点**」内容`、`**重点**：说明`，成对的括号、引号还是对称的）；
 * 本来就能显示的不动（`**Note:** text`、`前文**重点。**`）。只选中了标点（挪出去就空了）时不加，给个提示。
 * 这里是纯函数（单元测试用），从编辑区读字、改选区在 editorKeys.ts 的 fitEmphasis
 */

/** CommonMark 的标点：Unicode 的 P（标点）、S（符号）类 */
const PUNCT = /[\p{P}\p{S}]/u
const SPACE = /\s/u
/** Vditor 放在编辑区里的零宽空格：不算字 */
const ZWSP = '​'

/** 一行里的一个字（码位）；fixed：挪不出去的（** 等标记、行内代码里的字）。null：换行（<br>） */
export type LineCell = { ch: string; fixed: boolean } | null

/**
 * cells 是这一行的字，选中了 [start, end)：返回加标记的范围（不用改时原样返回），只选中了标点、挪出去就空了时返回 null。
 * 开头的标记前面、结尾的标记后面是行首行尾、换行、空白、标点时这一边总能显示；不然这一边紧挨着的选中的字是标点就不行
 */
export function emphasisSpan(cells: readonly LineCell[], start: number, end: number): { start: number; end: number } | null {
  const real = (c: LineCell | undefined): c is { ch: string; fixed: boolean } => Boolean(c && c.ch !== ZWSP)
  // 选中的第一个、最后一个字
  let s = start
  while (s < end && cells[s]?.ch === ZWSP) s++
  let e = end
  while (e > s && cells[e - 1]?.ch === ZWSP) e--
  const first = cells[s]
  const last = cells[e - 1]
  if (s === e || !real(first) || !real(last)) return { start, end }
  /** 从 i 往 step 的方向第一个字；遇到换行、到了行首行尾是 null */
  const near = (i: number, step: number): string | null => {
    for (; i >= 0 && i < cells.length; i += step) {
      const c = cells[i]
      if (!c) return null
      if (c.ch !== ZWSP) return c.ch
    }
    return null
  }
  const safe = (c: string | null): boolean => c === null || SPACE.test(c) || PUNCT.test(c)
  const open = PUNCT.test(first.ch) && !safe(near(s - 1, -1))
  const close = PUNCT.test(last.ch) && !safe(near(e, 1))
  if (!open && !close) return { start, end }
  const movable = (c: LineCell | undefined): boolean => Boolean(c && !c.fixed && (c.ch === ZWSP || PUNCT.test(c.ch)))
  let a = start
  let b = end
  while (a < b && movable(cells[a])) a++
  while (b > a && movable(cells[b - 1])) b--
  return a === b ? null : { start: a, end: b }
}
