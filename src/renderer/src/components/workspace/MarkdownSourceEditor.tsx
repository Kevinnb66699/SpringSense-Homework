import { useRef } from 'react'
import type { ReadingPosition } from '@shared/types'
import type { Group, TextApplier } from '../../hooks/useEditorTabs'
import { useMarkdownSource } from '../../hooks/useMarkdownSource'
import { useOpenMotion } from '../../hooks/useOpenMotion'
import { cx } from '../../ui/format'
import { IconCheckCircle, IconEye } from '../../ui/icons'
import CodeEditor from './CodeEditor'
import { IconImagePlus } from './icons'
import MarkdownPreview from './MarkdownPreview'
import MarkdownToolbar, { ToolbarToggle } from './MarkdownToolbar'
import styles from './MarkdownEditor.module.css'
import s from './MarkdownSourceEditor.module.css'

interface Props {
  /** 初始内容；之后外部内容变化时由父组件更换 key 重建编辑器 */
  value: string
  /** 相对路径（图片等）的前缀：md 所在目录的 hwfile URL，以 / 结尾 */
  linkBase: string
  /** 这个 md 在仓库里的路径：链接里的相对路径相对它所在的文件夹 */
  docPath: string
  /** 点了预览里指向仓库里文件的链接（仓库内路径） */
  onOpenFile(path: string): void
  /** 图片保存的位置，如 assignment-03/assets/（拖入图片时的提示） */
  assetsDir: string
  /** 每次改动马上报告（没有即时渲染模式那样的延迟，不用注册取值函数） */
  onChange(value: string): void
  /** 保存图片，返回相对 md 的路径；失败返回 null（错误由调用方提示） */
  uploadImage(file: File): Promise<string | null>
  /** 上次读到哪：打开时滚回去（见 CodeEditor） */
  position?: ReadingPosition | null
  onPosition?(p: ReadingPosition): void
  /** 在编辑区哪一栏：预览开没开、原文占多宽两栏各用各的 */
  group: Group
  /** 工具条最右边放的东西（「即时渲染 | 源码 + 预览」） */
  toolbarEnd?: React.ReactNode
  /** 注册改字函数（AI 订正「应用」时把一处改到原文里，⌘Z 能撤回） */
  registerApplier?(applier: TextApplier | null): void
}

/**
 * 源码 + 预览（只管样子，逻辑在 useMarkdownSource）：左边是 Markdown 原文（CodeMirror：语法高亮、自动换行、中文的查找面板），右边是实时预览（停顿一下再画，只换变了的块），两边按块一起滚。
 * 保存的就是原文里的字，一个字节都不改（\r\n 的文件照样是 \r\n）。工具条和即时渲染模式的是同一个（MarkdownToolbar），按钮往原文里插 Markdown 记号；⇧↵ 和即时渲染一样（见 breakEdit）。
 * 图片（选文件、粘贴、拖进来）和即时渲染一样存到 assets/。编辑区窄时预览放到原文下面；「预览」按钮收起 / 展开预览，中间的拖动条调宽度（记在本机，分栏时两栏各用各的）
 */
export default function MarkdownSourceEditor(props: Props): React.JSX.Element {
  const src = useMarkdownSource({ group: props.group, value: props.value, onChange: props.onChange, uploadImage: props.uploadImage })
  const fileRef = useRef<HTMLInputElement>(null)
  // 预览收起 / 展开，拖入图片的提示、图片存好的提示：出现时淡入，消失时淡出后再拿掉
  const motion = useOpenMotion(src.preview.open)
  const dropHint = useOpenMotion(src.dragging)
  const savedHint = useOpenMotion(!!src.saved?.on)
  const { split, preview, saved } = src

  return (
    <div ref={src.wrapRef} className={styles.wrap} {...src.dropHandlers}>
      <MarkdownToolbar ready={src.ready} {...src.toolbar} onImage={() => fileRef.current?.click()}>
        <ToolbarToggle
          on={preview.open}
          label="预览"
          title={preview.open ? '收起预览' : '显示预览'}
          icon={<IconEye size={15} />}
          onClick={preview.toggle}
        />
        {props.toolbarEnd}
      </MarkdownToolbar>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          if (files.length) src.insertImages(files)
        }}
      />

      <div
        ref={split.ref}
        className={cx(s.split, !preview.open && s.previewOff, split.resizing && s.resizing)}
        style={{ '--ss-md-ratio': split.ratio } as React.CSSProperties}
      >
        <div className={s.source} onTransitionEnd={motion.onTransitionEnd}>
          <CodeEditor
            path={props.docPath}
            value={src.doc}
            onChange={src.onChange}
            extensions={src.extensions}
            position={props.position}
            onPosition={props.onPosition}
            registerApplier={props.registerApplier}
          />
        </div>
        {motion.shown && (
          <>
            <div
              role="separator"
              aria-orientation={split.stacked ? 'horizontal' : 'vertical'}
              aria-label="拖动调整原文和预览的大小"
              aria-valuenow={Math.round(split.ratio * 100)}
              aria-valuemin={20}
              aria-valuemax={80}
              tabIndex={preview.open ? 0 : -1}
              className={s.divider}
              onPointerDown={split.onPointerDown}
              onKeyDown={split.onKeyDown}
            >
              <span className={s.dividerLine} />
            </div>
            <div
              ref={preview.ref}
              role="region"
              aria-label="预览"
              className={cx(s.preview, motion.moving && preview.open && s.previewIn)}
              inert={!preview.open}
            >
              <MarkdownPreview
                incremental
                markdown={preview.markdown}
                linkBase={props.linkBase}
                docPath={props.docPath}
                onOpenFile={props.onOpenFile}
                onRendered={preview.onRendered}
              />
            </div>
          </>
        )}
      </div>

      {dropHint.shown && (
        <div className={cx(styles.drop, s.fade, !src.dragging && s.fadeOut)} aria-hidden="true" onTransitionEnd={dropHint.onTransitionEnd}>
          <span className={styles.dropIcon}>
            <IconImagePlus size={24} />
          </span>
          <span className={styles.dropTitle}>松开鼠标，插入图片</span>
          <span className={styles.dropText}>会保存到 {props.assetsDir}，并插入到光标位置</span>
        </div>
      )}
      {savedHint.shown && saved && (
        <div className={cx(styles.saved, s.fade, !saved.on && s.fadeOut)} role="status" onTransitionEnd={savedHint.onTransitionEnd}>
          <IconCheckCircle size={14} className={styles.savedIcon} />
          图片已保存到 <code className={styles.savedPath}>{saved.path}</code>
        </div>
      )}
    </div>
  )
}
