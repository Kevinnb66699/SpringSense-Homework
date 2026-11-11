import { useState } from 'react'
import { Input, Modal, Switch } from 'antd'
import { THEME_DESC_MAX, THEME_NAME_MAX, themeFieldsError, type ThemeFields, type ThemeSwatches } from '@shared/themes'
import { useOpenMotion } from '../../hooks/useOpenMotion'
import { cx } from '../../ui/format'
import { IconPencil, IconUpload } from '../../ui/icons'
import form from '../dashboard/ManualAssignmentModal.module.css'
import { ThemePreviewBox } from './ThemeCard'
import styles from './Themes.module.css'

interface Props {
  open: boolean
  /** publish = 把自己现在的自定义 CSS 发布成一个新主题；edit = 发布的人或管理员更新这个主题 */
  mode: 'publish' | 'edit'
  /** 更新时现在的名称、介绍（表单里先填好） */
  current?: ThemeFields
  /** 更新的是自己发布的（「换成我现在的自定义 CSS」默认打开；管理员改别人的默认关着） */
  own: boolean
  /** 自己现在的自定义 CSS：大小、不能发布的原因、预览 */
  mine: { size: string; error: string | null; swatches: ThemeSwatches }
  saving: boolean
  onOk(fields: ThemeFields, replaceCss: boolean): void
  onCancel(): void
  /** 关闭的动画放完了（见 useClosingModal） */
  afterClose(): void
}

/** 要发布的 CSS 的预览：打开、关掉「换成我现在的自定义 CSS」时横着、竖着一起展开 / 收起并淡入淡出（这一行的高度跟着变，不会跳），收完再拿掉 */
function PreviewSlot({ open, swatches }: { open: boolean; swatches: ThemeSwatches }): React.JSX.Element | null {
  const m = useOpenMotion(open)
  if (!m.shown) return null
  return (
    <div className={cx(styles.previewSlot, !open && styles.previewSlotOut)} data-closing={!open || undefined} onTransitionEnd={m.onTransitionEnd}>
      <ThemePreviewBox swatches={swatches} />
    </div>
  )
}

/** 发布 / 更新主题：名称、介绍，要发布的 CSS（自己现在的自定义 CSS）的预览和大小；更新时可以不换 CSS。填过东西点外面、按 Esc 不关 */
export default function ThemeFormModal({ open, mode, current, own, mine, saving, onOk, onCancel, afterClose }: Props): React.JSX.Element {
  const [name, setName] = useState(current?.name ?? '')
  const [description, setDescription] = useState(current?.description ?? '')
  const [replace, setReplace] = useState(mode === 'publish' || (own && !mine.error))
  const [dirty, setDirty] = useState(false)
  const fieldsError = themeFieldsError({ name, description })
  const usesMine = mode === 'publish' || replace
  const cssError = usesMine ? mine.error : null
  const unchanged = mode === 'edit' && !replace && current && name.trim() === current.name && description.trim() === current.description
  const ready = !fieldsError && !cssError && !unchanged
  const title = mode === 'publish' ? '发布到主题工坊' : '更新主题'
  return (
    <Modal
      open={open}
      width={480}
      title={
        <span className={form.title}>
          <span className={form.icon} aria-hidden="true">
            {mode === 'publish' ? <IconUpload size={18} /> : <IconPencil size={18} />}
          </span>
          {title}
        </span>
      }
      okText={mode === 'publish' ? '发布' : '保存更新'}
      cancelText="取消"
      okButtonProps={{ disabled: !ready }}
      confirmLoading={saving}
      maskClosable={false}
      keyboard={!dirty}
      onCancel={onCancel}
      afterClose={afterClose}
      onOk={() => ready && onOk({ name: name.trim(), description: description.trim() }, mode === 'edit' && replace)}
    >
      <div className={styles.form}>
        <p className={styles.formHint}>
          {mode === 'publish'
            ? '把你现在「自定义 CSS」里的 CSS 发布成一个主题：所有同学都能在主题工坊里看到、一键套用、点 👍（主题工坊是公开的 GitHub 仓库）。'
            : '改名称、介绍，或者把这个主题的 CSS 换成你现在「自定义 CSS」里的。已经套用了的同学不跟着变（套用是复制了一份）。'}
        </p>
        <label className={styles.field}>
          <span className={styles.label}>主题名称</span>
          <Input
            autoFocus
            value={name}
            maxLength={THEME_NAME_MAX}
            placeholder="比如：Claude 风格"
            onChange={(e) => {
              setDirty(true)
              setName(e.target.value)
            }}
          />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>介绍</span>
          <Input.TextArea
            value={description}
            maxLength={THEME_DESC_MAX}
            autoSize={{ minRows: 2, maxRows: 4 }}
            placeholder="一两句话说说它是什么样子的（可以不写）"
            onChange={(e) => {
              setDirty(true)
              setDescription(e.target.value)
            }}
          />
        </label>
        {mode === 'edit' && (
          <div className={styles.switchRow}>
            <span className={styles.label}>换成我现在的自定义 CSS</span>
            <Switch
              aria-label="换成我现在的自定义 CSS"
              checked={replace}
              onChange={(v) => {
                setDirty(true)
                setReplace(v)
              }}
            />
          </div>
        )}
        <div className={styles.cssRow}>
          <PreviewSlot open={usesMine} swatches={mine.swatches} />
          {/* 换了说法时淡入 */}
          <span key={usesMine ? 'mine' : 'kept'} className={styles.cssInfo}>
            {usesMine ? `要发布的 CSS：你现在的自定义 CSS（${mine.size}）` : 'CSS 不变（还是这个主题原来的）'}
          </span>
        </div>
        <p className={styles.formError} role="status">
          {cssError ?? (name.trim() || dirty ? fieldsError : null) ?? (unchanged ? '还没有改动。' : '')}
        </p>
      </div>
    </Modal>
  )
}
