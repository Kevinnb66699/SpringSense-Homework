import { Button, Dropdown, Empty, Spin, Tooltip, Tree, Typography, type MenuProps, type TreeDataNode } from 'antd'
import { DeleteOutlined, EditOutlined, FileAddOutlined, FolderAddOutlined, HistoryOutlined, ReloadOutlined } from '@ant-design/icons'
import type { FileNode } from '@shared/types'
import GitStatusMark from './GitStatusMark'

interface Props {
  root: FileNode | null
  loading: boolean
  error: string | null
  selectedPath: string | null
  expandedKeys: string[]
  onExpand(keys: string[]): void
  /** 点击节点（文件则打开） */
  onClick(node: FileNode): void
  onNewFile(): void
  onNewFolder(): void
  onRefresh(): void
  onRename(node: FileNode): void
  onDelete(node: FileNode): void
  onHistory(node: FileNode): void
  onReveal(node: FileNode): void
  onOpenExternal(node: FileNode): void
}

/** 左栏：作业文件夹的文件树，带改动标记、工具条和右键菜单 */
export default function FileTree(props: Props): React.JSX.Element {
  const { root, loading, error } = props
  const byPath = new Map<string, FileNode>()
  const toData = (n: FileNode): TreeDataNode => {
    byPath.set(n.path, n)
    return { key: n.path, title: n.name, isLeaf: n.type === 'file', children: n.children?.map(toData) }
  }
  const data = root?.children?.map(toData) ?? []

  const menuOf = (n: FileNode): MenuProps => {
    const gone = n.gitStatus === 'deleted'
    const file = n.type === 'file'
    const items: MenuProps['items'] = [
      { key: 'rename', label: '重命名', icon: <EditOutlined />, disabled: gone },
      { key: 'delete', label: '删除（移到废纸篓）', icon: <DeleteOutlined />, disabled: gone, danger: true },
      { type: 'divider' },
      ...(file ? [{ key: 'history', label: '查看版本历史', icon: <HistoryOutlined /> }] : []),
      { key: 'reveal', label: '在 Finder 中显示', disabled: gone },
      ...(file ? [{ key: 'open', label: '用系统程序打开', disabled: gone }] : [])
    ]
    const actions: Record<string, (node: FileNode) => void> = {
      rename: props.onRename,
      delete: props.onDelete,
      history: props.onHistory,
      reveal: props.onReveal,
      open: props.onOpenExternal
    }
    return {
      items,
      onClick: ({ key, domEvent }) => {
        domEvent.stopPropagation()
        actions[key]?.(n)
      }
    }
  }

  const title = (d: TreeDataNode): React.ReactNode => {
    const n = byPath.get(String(d.key))
    if (!n) return null
    return (
      <Dropdown trigger={['contextMenu']} menu={menuOf(n)}>
        <span>
          {n.gitStatus && (
            <span style={{ float: 'right', marginInline: 8 }}>
              <GitStatusMark status={n.gitStatus} />
            </span>
          )}
          <span style={{ textDecoration: n.gitStatus === 'deleted' ? 'line-through' : undefined }}>{n.name}</span>
        </span>
      </Dropdown>
    )
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '6px 8px 6px 12px' }}>
        <Typography.Text strong style={{ flex: 1 }}>
          文件
        </Typography.Text>
        <Tooltip title="新建文件">
          <Button type="text" size="small" icon={<FileAddOutlined />} onClick={props.onNewFile} />
        </Tooltip>
        <Tooltip title="新建文件夹">
          <Button type="text" size="small" icon={<FolderAddOutlined />} onClick={props.onNewFolder} />
        </Tooltip>
        <Tooltip title="刷新">
          <Button type="text" size="small" icon={<ReloadOutlined />} onClick={props.onRefresh} />
        </Tooltip>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', paddingBottom: 8 }}>
        {loading && !root ? (
          <Spin style={{ display: 'block', marginTop: 24 }} />
        ) : error && !root ? (
          <Typography.Text type="danger" style={{ display: 'block', padding: 12 }}>
            {error}
          </Typography.Text>
        ) : !data.length ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="文件夹是空的" />
        ) : (
          <Tree.DirectoryTree
            blockNode
            treeData={data}
            selectedKeys={props.selectedPath ? [props.selectedPath] : []}
            expandedKeys={props.expandedKeys}
            onExpand={(keys) => props.onExpand(keys.map(String))}
            onSelect={(_keys, info) => {
              const n = byPath.get(String(info.node.key))
              if (n) props.onClick(n)
            }}
            titleRender={title}
          />
        )}
      </div>
    </div>
  )
}
