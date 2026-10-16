import { Alert, Button, Checkbox, Empty, Input, Spin, Switch, Tooltip, Typography } from 'antd'
import { UndoOutlined } from '@ant-design/icons'
import type { ChangedFile, SubmitResult } from '@shared/types'
import GitStatusMark from './GitStatusMark'

interface Props {
  dir: string
  items: { file: ChangedFile; checked: boolean }[]
  outsideCount: number
  loading: boolean
  error: string | null
  showOutside: boolean
  onShowOutsideChange(value: boolean): void
  onToggle(path: string, checked: boolean): void
  onToggleAll(checked: boolean): void
  message: string
  onMessageChange(value: string): void
  /** 课程有未解决的冲突：禁用提交 */
  inConflict: boolean
  /** 有尚未推送成功的提交 */
  unpushed: boolean
  submitting: boolean
  pushing: boolean
  result: SubmitResult | null
  onClearResult(): void
  onSubmit(): void
  onPush(): void
  onDiscard(file: ChangedFile): void
  onGoConflict(): void
}

function displayPath(f: ChangedFile, dir: string): string {
  const strip = (p: string): string => (p.startsWith(dir + '/') ? p.slice(dir.length + 1) : p)
  return f.oldPath ? `${strip(f.oldPath)} → ${strip(f.path)}` : strip(f.path)
}

/** 右栏「提交」：改动列表 + 提交说明 + 提交并推送 */
export default function SubmitPanel(props: Props): React.JSX.Element {
  const { items, result } = props
  const checkedCount = items.filter((i) => i.checked).length

  const resultAlert = (r: SubmitResult): React.ReactNode => {
    if (r.conflict)
      return (
        <Alert
          type="warning"
          showIcon
          title="同步远端作业库时出现冲突，需要先解决"
          action={
            <Button size="small" onClick={props.onGoConflict}>
              去解决
            </Button>
          }
        />
      )
    if (r.pushed)
      return (
        <Alert
          type="success"
          showIcon
          closable={{ onClose: props.onClearResult }}
          title={r.commit ? `已提交到你的作业库 · ${r.commit.slice(0, 7)}` : '已推送到你的作业库'}
        />
      )
    return (
      <Alert
        type="error"
        showIcon
        title={`已在本地提交，但推送失败：${r.pushError ?? '未知错误'}`}
        action={
          <Button size="small" loading={props.pushing} onClick={props.onPush}>
            重试推送
          </Button>
        }
      />
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 12 }}>
      {props.inConflict && (
        <Alert
          type="warning"
          showIcon
          title="这门课有未解决的冲突，请先解决冲突再提交"
          action={
            <Button size="small" onClick={props.onGoConflict}>
              去解决
            </Button>
          }
        />
      )}
      {props.unpushed && !result && (
        <Alert
          type="info"
          showIcon
          title="有提交还没有推送到你的作业库"
          action={
            <Button size="small" loading={props.pushing} onClick={props.onPush}>
              推送
            </Button>
          }
        />
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Switch size="small" checked={props.showOutside} onChange={props.onShowOutsideChange} />
        <Typography.Text type="secondary">
          显示作业文件夹外的改动{props.outsideCount ? `（${props.outsideCount}）` : ''}
        </Typography.Text>
      </div>

      {props.loading ? (
        <Spin />
      ) : props.error ? (
        <Typography.Text type="danger">{props.error}</Typography.Text>
      ) : !items.length ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有需要提交的改动" />
      ) : (
        <div>
          <Checkbox
            checked={checkedCount === items.length}
            indeterminate={checkedCount > 0 && checkedCount < items.length}
            onChange={(e) => props.onToggleAll(e.target.checked)}
          >
            全选（{checkedCount}/{items.length}）
          </Checkbox>
          {items.map(({ file, checked }) => (
            <div key={file.path} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }}>
              <Checkbox checked={checked} onChange={(e) => props.onToggle(file.path, e.target.checked)} />
              <GitStatusMark status={file.status} />
              <Typography.Text
                ellipsis={{ tooltip: file.path }}
                delete={file.status === 'deleted'}
                type={file.inAssignment ? undefined : 'secondary'}
                style={{ flex: 1, minWidth: 0 }}
              >
                {displayPath(file, props.dir)}
              </Typography.Text>
              <Tooltip title="丢弃此改动">
                <Button type="text" size="small" icon={<UndoOutlined />} onClick={() => props.onDiscard(file)} />
              </Tooltip>
            </div>
          ))}
        </div>
      )}

      <Input.TextArea
        value={props.message}
        onChange={(e) => props.onMessageChange(e.target.value)}
        autoSize={{ minRows: 2, maxRows: 6 }}
        placeholder="提交说明"
      />
      <Button
        type="primary"
        block
        loading={props.submitting}
        disabled={props.inConflict || checkedCount === 0}
        onClick={props.onSubmit}
      >
        提交并推送（push）
      </Button>
      {result && resultAlert(result)}
    </div>
  )
}
