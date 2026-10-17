import { RangeSet, StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, GutterMarker, WidgetType, gutterLineClass, type DecorationSet } from '@codemirror/view'
import { hunkAt, pickLines, type HunkPick } from './conflictMarkers'

export interface ConflictEditorOptions {
  /** 上半部分（<<<<<<< 到 =======）是不是「我的」：合并时是，恢复暂存时反过来 */
  mineFirst: boolean
  lensMine: string
  lensIncoming: string
  /** 冲突标记后面显示的名字（代替 HEAD / upstream/main） */
  markerMine: string
  markerIncoming: string
}

const marker = Decoration.line({ class: 'cm-cf-marker' })
const mineLine = Decoration.line({ class: 'cm-cf-mine' })
const incomingLine = Decoration.line({ class: 'cm-cf-incoming' })
const baseLine = Decoration.line({ class: 'cm-cf-base' })
const doneLine = Decoration.line({ class: 'cm-cf-done' })

// 行号栏跟着整行着色
class LineClass extends GutterMarker {
  constructor(readonly elementClass: string) {
    super()
  }
}
const gutterOf = new Map<Decoration, GutterMarker>([
  [marker, new LineClass('cm-cf-g-marker')],
  [mineLine, new LineClass('cm-cf-g-mine')],
  [incomingLine, new LineClass('cm-cf-g-incoming')],
  [baseLine, new LineClass('cm-cf-g-base')],
  [doneLine, new LineClass('cm-cf-g-done')]
])

interface Built {
  deco: DecorationSet
  gutter: RangeSet<GutterMarker>
}
const stray = /^(<<<<<<<|>>>>>>>) /

/** 用某一边（或两边）替换 pos 所在的冲突块 */
function applyPick(view: EditorView, pos: number, pick: HunkPick, mineFirst: boolean): void {
  const { doc } = view.state
  const text = (i: number): string => doc.line(i + 1).text
  const startLine = doc.lineAt(pos)
  const h = hunkAt(text, doc.lines, startLine.number - 1)
  if (!h) return
  const lines = pickLines(text, h, pick, mineFirst)
  const endLine = doc.line(h.end + 1)
  let from = startLine.from
  let to = endLine.to
  if (!lines.length) {
    // 整块删掉：连同换行一起删
    if (to < doc.length) to += 1
    else if (from > 0) from -= 1
  }
  const insert = lines.join('\n')
  view.dispatch({
    changes: { from, to, insert },
    // 用快捷选择处理过的几行标成浅绿（位置是改动之后的）
    effects: insert ? picked.of({ from, to: from + insert.length }) : [],
    userEvent: 'input.conflict'
  })
  view.focus()
}

/** 冲突标记后面的名字：「<<<<<<< 我的版本」 */
class MarkerName extends WidgetType {
  constructor(private readonly name: string) {
    super()
  }

  eq(other: MarkerName): boolean {
    return other.name === this.name
  }

  toDOM(): HTMLElement {
    const dom = document.createElement('span')
    dom.textContent = this.name
    return dom
  }
}

const picked = StateEffect.define<{ from: number; to: number }>()

const span = Decoration.mark({})

/** 用快捷选择处理过的内容：记成随文档移动的区间（整段删掉后自然消失），再按行着色 */
const doneField = StateField.define<Built & { spans: DecorationSet }>({
  create: () => ({ spans: Decoration.none, deco: Decoration.none, gutter: RangeSet.empty }),
  update(value, tr) {
    const add = tr.effects.filter((e) => e.is(picked)).map((e) => span.range(e.value.from, e.value.to))
    if (!tr.docChanged && !add.length) return value
    const spans = value.spans.map(tr.changes).update({ add, sort: true })
    const { doc } = tr.state
    const lines: Range<Decoration>[] = []
    const marks: Range<GutterMarker>[] = []
    const seen = new Set<number>()
    for (let it = spans.iter(); it.value; it.next()) {
      for (let pos = it.from; pos <= it.to; ) {
        const line = doc.lineAt(pos)
        if (!seen.has(line.from)) {
          seen.add(line.from)
          lines.push(doneLine.range(line.from))
          marks.push(gutterOf.get(doneLine)!.range(line.from))
        }
        pos = line.to + 1
      }
    }
    return { spans, deco: Decoration.set(lines, true), gutter: RangeSet.of(marks, true) }
  },
  provide: (f) => [EditorView.decorations.from(f, (v) => v.deco), gutterLineClass.from(f, (v) => v.gutter)]
})

/** 每处冲突上方的「采用我的 · 采用课程库的 · 两个都要」 */
class LensWidget extends WidgetType {
  constructor(private readonly opts: ConflictEditorOptions) {
    super()
  }

  eq(other: LensWidget): boolean {
    return other.opts === this.opts
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('div')
    dom.className = 'cm-cf-lens'
    const add = (label: string, pick: HunkPick, cls: string): void => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = `cm-cf-lens-btn ${cls}`
      b.textContent = label
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', () => applyPick(view, view.posAtDOM(dom), pick, this.opts.mineFirst))
      dom.appendChild(b)
    }
    const dot = (): void => {
      const s = document.createElement('span')
      s.className = 'cm-cf-lens-dot'
      s.textContent = '·'
      s.setAttribute('aria-hidden', 'true')
      dom.appendChild(s)
    }
    add(this.opts.lensMine, 'mine', 'cm-cf-lens-mine')
    dot()
    add(this.opts.lensIncoming, 'incoming', 'cm-cf-lens-incoming')
    dot()
    add('两个都要', 'both', 'cm-cf-lens-both')
    return dom
  }
}

interface Names {
  top: MarkerName
  bottom: MarkerName
}

function build(state: EditorState, opts: ConflictEditorOptions, lens: LensWidget, names: Names): Built {
  const { doc } = state
  const text = (i: number): string => doc.line(i + 1).text
  const out: Range<Decoration>[] = []
  const gutter: Range<GutterMarker>[] = []
  const line = (deco: Decoration, pos: number): void => {
    out.push(deco.range(pos))
    gutter.push(gutterOf.get(deco)!.range(pos))
  }
  const top = opts.mineFirst ? mineLine : incomingLine
  const bottom = opts.mineFirst ? incomingLine : mineLine
  for (let i = 0; i < doc.lines; i++) {
    const h = hunkAt(text, doc.lines, i)
    if (!h) {
      if (stray.test(text(i))) line(marker, doc.line(i + 1).from)
      continue
    }
    const at = (k: number): number => doc.line(k + 1).from
    out.push(Decoration.widget({ widget: lens, block: true, side: -1 }).range(at(h.start)))
    // git 写在标记后面的分支名（HEAD、upstream/main、Stashed changes…）换成「我的版本」这类名字
    const rename = (k: number, widget: MarkerName): void => {
      const l = doc.line(k + 1)
      if (l.length > 8) out.push(Decoration.replace({ widget }).range(l.from + 8, l.to))
    }
    rename(h.start, names.top)
    rename(h.end, names.bottom)
    for (let k = h.start; k <= h.end; k++) {
      const deco =
        k === h.start || k === h.sep || k === h.end || k === h.base ? marker : k < (h.base ?? h.sep) ? top : k < h.sep ? baseLine : bottom
      line(deco, at(k))
    }
    i = h.end
  }
  return { deco: Decoration.set(out, true), gutter: RangeSet.of(gutter, true) }
}

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'transparent', color: 'var(--ss-text)', fontSize: '12.5px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: "var(--ss-font-mono), 'PingFang SC', monospace", lineHeight: '22px' },
  '.cm-content': { padding: '8px 0 20px', caretColor: 'var(--ss-text)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ss-text)' },
  '.cm-line': { padding: '0 16px 0 0' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--cf-ln)' },
  '.cm-lineNumbers .cm-gutterElement': { boxSizing: 'border-box', minWidth: '44px', padding: '0 12px 0 0', textAlign: 'right' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--ss-selected)'
  },
  '.cm-cf-marker': { backgroundColor: 'var(--ss-tree-hover)', color: 'var(--ss-neutral)', fontWeight: '700' },
  '.cm-cf-mine': { backgroundColor: 'var(--ss-primary-soft)' },
  '.cm-cf-incoming': { backgroundColor: 'var(--cf-theirs-line)' },
  '.cm-cf-base': { backgroundColor: 'var(--ss-surface-muted)', color: 'var(--ss-text-3)' },
  '.cm-cf-done': { backgroundColor: 'var(--cf-done-line)' },
  '.cm-gutterElement.cm-cf-g-marker': { backgroundColor: 'var(--ss-tree-hover)' },
  '.cm-gutterElement.cm-cf-g-mine': { backgroundColor: 'var(--ss-primary-soft)' },
  '.cm-gutterElement.cm-cf-g-incoming': { backgroundColor: 'var(--cf-theirs-line)' },
  '.cm-gutterElement.cm-cf-g-base': { backgroundColor: 'var(--ss-surface-muted)' },
  '.cm-gutterElement.cm-cf-g-done': { backgroundColor: 'var(--cf-done-line)' },
  '.cm-cf-lens': {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '2px 0 2px 8px',
    fontFamily: 'var(--ss-font)',
    fontSize: '12px',
    lineHeight: '18px',
    color: 'var(--cf-ln)'
  },
  '.cm-cf-lens-btn': {
    padding: '0',
    border: '0',
    background: 'none',
    font: 'inherit',
    cursor: 'pointer'
  },
  '.cm-cf-lens-btn:hover': { textDecoration: 'underline' },
  '.cm-cf-lens-btn:focus-visible': { outline: 'none', boxShadow: 'var(--ss-focus-ring)', borderRadius: '3px' },
  '.cm-cf-lens-mine': { color: 'var(--ss-primary-text)' },
  '.cm-cf-lens-incoming': { color: 'var(--cf-teal-text)' },
  '.cm-cf-lens-both': { color: 'var(--ss-text-2)' }
})

/** 手动编辑冲突文件用的 CodeMirror 扩展：冲突块着色 + 每处冲突上方的快捷选择 */
export function conflictEditor(opts: ConflictEditorOptions): Extension {
  const lens = new LensWidget(opts)
  const names: Names = {
    top: new MarkerName(opts.mineFirst ? opts.markerMine : opts.markerIncoming),
    bottom: new MarkerName(opts.mineFirst ? opts.markerIncoming : opts.markerMine)
  }
  const field = StateField.define<Built>({
    create: (state) => build(state, opts, lens, names),
    update: (value, tr) => (tr.docChanged ? build(tr.state, opts, lens, names) : value),
    provide: (f) => [EditorView.decorations.from(f, (v) => v.deco), gutterLineClass.from(f, (v) => v.gutter)]
  })
  return [doneField, field, theme, EditorView.lineWrapping, EditorView.contentAttributes.of({ 'aria-label': '手动编辑冲突文件' })]
}
