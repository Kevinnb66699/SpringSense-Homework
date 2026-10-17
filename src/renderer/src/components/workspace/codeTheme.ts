import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import type { Extension } from '@codemirror/state'

// CodeMirror 的配色全部用 tokens.css 的变量：<html data-theme> 切换深浅色时编辑器跟着变，不需要重建
const base = EditorView.theme({
  '&': {
    backgroundColor: 'var(--ss-surface)',
    color: 'var(--ss-text)',
    fontSize: '13px'
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--ss-font-mono)',
    lineHeight: '22px'
  },
  '.cm-content': { padding: '10px 0', caretColor: 'var(--ss-primary)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ss-primary)', borderLeftWidth: '2px' },
  '.cm-gutters': {
    backgroundColor: 'var(--ss-surface)',
    color: 'var(--ss-text-4)',
    border: 'none'
  },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '36px', padding: '0 14px 0 8px' },
  '.cm-activeLine': { backgroundColor: 'var(--ss-surface-sunken)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--ss-surface-sunken)', color: 'var(--ss-text-2)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--ss-primary-tint)'
  },
  '.cm-selectionMatch': { backgroundColor: 'var(--ss-primary-soft)' },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--ss-primary-soft)',
    outline: '1px solid var(--ss-primary-tint)'
  },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--ss-hover)',
    border: 'none',
    color: 'var(--ss-text-3)'
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--ss-surface)',
    border: '1px solid var(--ss-border)',
    color: 'var(--ss-text)'
  },
  '.cm-panels': { backgroundColor: 'var(--ss-surface-muted)', color: 'var(--ss-text)' },
  '.cm-searchMatch': { backgroundColor: 'var(--ss-warning-tint)', outline: '1px solid var(--ss-warning-border)' }
})

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword], color: 'var(--ss-file-code)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--ss-success)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--ss-primary-text)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--ss-text-4)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--ss-course-phy1-text)' },
  { tag: [t.className, t.typeName, t.namespace], color: 'var(--ss-course-aim-text)' },
  { tag: [t.definition(t.variableName)], color: 'var(--ss-text)' },
  { tag: [t.propertyName], color: 'var(--ss-text)' },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: 'var(--ss-text-3)' },
  { tag: [t.meta, t.annotation], color: 'var(--ss-warning)' },
  { tag: t.heading, color: 'var(--ss-text)', fontWeight: '600' },
  { tag: [t.emphasis], fontStyle: 'italic' },
  { tag: [t.strong], fontWeight: '600' },
  { tag: [t.link, t.url], color: 'var(--ss-primary-text)' },
  { tag: t.invalid, color: 'var(--ss-danger)' }
])

/** 跟随深浅色的编辑器外观 + 语法高亮 */
export const codeTheme: Extension = [base, syntaxHighlighting(highlight)]
