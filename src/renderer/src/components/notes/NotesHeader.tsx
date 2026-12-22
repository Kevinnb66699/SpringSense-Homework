import { Dropdown } from 'antd'
import type { NotesFolder } from '@shared/types'
import { IconChevronDown, IconFolder } from '../../ui/icons'
import { PageHeader } from '../AppLayout'
import { tildePath } from '../courses/paths'
import header from '../workspace/WorkspaceHeader.module.css'
import styles from './Notes.module.css'

interface Props {
  folder: NotesFolder
  onOpenFolder(): void
  onPick(): void
  onReset(): void
}

/** 「笔记」页顶栏右侧：笔记文件夹（在哪、在 Finder 中打开、换一个、用回默认的） */
export default function NotesHeader({ folder, onOpenFolder, onPick, onReset }: Props): React.JSX.Element {
  const actions: Record<string, () => void> = { open: onOpenFolder, pick: onPick, reset: onReset }
  return (
    <PageHeader
      extra={
        <div className={header.actions}>
          <Dropdown
            trigger={['click']}
            placement="bottomRight"
            menu={{
              items: [
                {
                  type: 'group',
                  label: (
                    <span className={styles.path} title={folder.path}>
                      {tildePath(folder.path)}
                    </span>
                  ),
                  children: [
                    { key: 'open', label: '在 Finder 中打开' },
                    { key: 'pick', label: '换一个文件夹…' },
                    ...(folder.isDefault ? [] : [{ key: 'reset', label: '用回默认的文件夹' }])
                  ]
                }
              ],
              onClick: ({ key }) => actions[key]?.()
            }}
          >
            <button type="button" className={header.btn} aria-label="笔记文件夹" title="笔记放在哪">
              <IconFolder size={16} />
              <span className={header.btnLabel}>笔记文件夹</span>
              <IconChevronDown size={14} />
            </button>
          </Dropdown>
        </div>
      }
    />
  )
}
