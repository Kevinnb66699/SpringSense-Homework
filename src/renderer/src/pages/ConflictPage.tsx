import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { Alert, Button, Result, Space, Spin, Typography } from 'antd'
import { ArrowLeftOutlined } from '@ant-design/icons'
import ConflictFileList from '../components/conflict/ConflictFileList'
import ConflictFileView from '../components/conflict/ConflictFileView'
import { conflictIntro, conflictLabels } from '../components/conflict/labels'
import { shortCourseName } from '../components/CourseTag'
import { useConflictResolver } from '../hooks/useConflictResolver'

// 路由 /conflicts/:courseId（react-router 已对参数做过 URL 解码）
export default function ConflictPage(): React.JSX.Element {
  const { courseId = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  // 完成后回到上一页（工作区或看板）；直接打开本页时回看板
  const goBack = (): void => void (location.key !== 'default' ? navigate(-1) : navigate('/'))
  const c = useConflictResolver(courseId, goBack)

  if (c.loading) return <Spin style={{ display: 'block', marginTop: 80 }} />
  if (!c.state || !c.state.files.length) {
    return <Result status="success" title="没有需要处理的冲突" extra={<Button onClick={goBack}>返回</Button>} />
  }

  const { state } = c
  const labels = conflictLabels(state)
  const pending = state.files.filter((f) => !f.resolved).length
  // 有未保存的手动编辑时先确认
  const leave = async (): Promise<void> => {
    if (await c.confirmLeave()) goBack()
  }

  return (
    <div style={{ height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 12, padding: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => void leave()}>
          返回
        </Button>
        <Typography.Title level={4} style={{ margin: 0 }}>
          解决冲突
        </Typography.Title>
      </div>
      <Alert type="warning" showIcon title={conflictIntro(state, shortCourseName(c.courseName))} />

      <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16 }}>
        <div style={{ width: 300, flex: 'none', overflow: 'auto' }}>
          <ConflictFileList files={state.files} selected={c.selected} onSelect={(p) => void c.select(p)} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          {c.selectedFile && (
            <ConflictFileView
              file={c.selectedFile}
              labels={labels}
              versions={c.versions}
              loading={c.versionsLoading}
              editing={c.editing}
              draft={c.draft}
              busy={c.busy !== null}
              onDraftChange={c.setDraft}
              onChoose={(choice) => void c.resolve(choice)}
              onStartEdit={c.startEdit}
              onCancelEdit={c.cancelEdit}
              onSaveEdit={() => void c.saveEdit()}
            />
          )}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <Typography.Text type="secondary" style={{ flex: 1 }}>
          {pending ? `还有 ${pending} 个文件待处理` : '所有文件都已处理'}
        </Typography.Text>
        <Space>
          {state.kind === 'merge' && (
            <Button danger loading={c.busy === 'abort'} disabled={c.busy !== null} onClick={() => void c.abort()}>
              放弃这次合并
            </Button>
          )}
          <Button
            type="primary"
            loading={c.busy === 'complete'}
            disabled={!c.allResolved || c.busy !== null}
            onClick={() => void c.complete()}
          >
            完成合并
          </Button>
        </Space>
      </div>
    </div>
  )
}
