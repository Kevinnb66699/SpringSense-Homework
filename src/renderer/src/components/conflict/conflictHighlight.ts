import { RangeSetBuilder, StateField, type Text } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'

const marker = Decoration.line({ class: 'cm-conflict-marker' })
const ours = Decoration.line({ class: 'cm-conflict-ours' })
const theirs = Decoration.line({ class: 'cm-conflict-theirs' })

/** 给 <<<<<<< / ======= / >>>>>>> 冲突标记行和两侧的冲突块加背景色 */
function build(doc: Text): DecorationSet {
  const b = new RangeSetBuilder<Decoration>()
  let zone: 'none' | 'ours' | 'base' | 'theirs' = 'none'
  for (let i = 1; i <= doc.lines; i++) {
    const line = doc.line(i)
    const t = line.text
    if (t.startsWith('<<<<<<<')) {
      b.add(line.from, line.from, marker)
      zone = 'ours'
    } else if (zone === 'ours' && t.startsWith('|||||||')) {
      b.add(line.from, line.from, marker)
      zone = 'base'
    } else if (zone !== 'none' && t === '=======') {
      b.add(line.from, line.from, marker)
      zone = 'theirs'
    } else if (zone !== 'none' && t.startsWith('>>>>>>>')) {
      b.add(line.from, line.from, marker)
      zone = 'none'
    } else if (zone === 'ours') {
      b.add(line.from, line.from, ours)
    } else if (zone === 'theirs') {
      b.add(line.from, line.from, theirs)
    }
  }
  return b.finish()
}

const field = StateField.define<DecorationSet>({
  create: (state) => build(state.doc),
  update: (value, tr) => (tr.docChanged ? build(tr.state.doc) : value),
  provide: (f) => EditorView.decorations.from(f)
})

const theme = EditorView.baseTheme({
  '.cm-conflict-marker': { backgroundColor: '#ffccc7', fontWeight: 'bold' },
  '.cm-conflict-ours': { backgroundColor: '#e6f4ff' },
  '.cm-conflict-theirs': { backgroundColor: '#f6ffed' }
})

export const conflictHighlight = [field, theme]
