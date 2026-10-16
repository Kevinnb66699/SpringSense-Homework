import { useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Button, Result, Spin, Splitter, Tabs } from 'antd'
import { toFileUrl } from '@shared/fileUrl'
import EditorTabs from '../components/workspace/EditorTabs'
import FileHistoryModal from '../components/workspace/FileHistoryModal'
import FileTree from '../components/workspace/FileTree'
import HistoryTimeline from '../components/workspace/HistoryTimeline'
import NewFileModal from '../components/workspace/NewFileModal'
import SubmitPanel from '../components/workspace/SubmitPanel'
import WorkspaceHeader from '../components/workspace/WorkspaceHeader'
import { useWorkspace } from '../hooks/useWorkspace'

// 路由 /assignment/:courseId/:dir（react-router 已对参数做过 URL 解码）
export default function WorkspacePage(): React.JSX.Element {
  const { courseId = '', dir = '' } = useParams()
  // 换作业时整体重建，标签、选择等状态不串到另一个作业
  return <Workspace key={`${courseId}/${dir}`} courseId={courseId} dir={dir} />
}

function Workspace({ courseId, dir }: { courseId: string; dir: string }): React.JSX.Element {
  const navigate = useNavigate()
  const ws = useWorkspace(courseId, dir)
  const [side, setSide] = useState('submit')
  const { tree, tabs, submit, history, fileHistory } = ws
  const back = (): void => void navigate('/')

  if (!ws.info) {
    return ws.infoLoading ? (
      <Spin style={{ display: 'block', marginTop: 80 }} />
    ) : (
      <Result
        status="404"
        title="找不到这个作业"
        subTitle="课程可能已被移除，或这个文件夹已不在课程库中。"
        extra={<Button onClick={back}>返回看板</Button>}
      />
    )
  }

  const dialog = tree.dialog
  return (
    <div style={{ height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <WorkspaceHeader
        info={ws.info}
        inConflict={ws.inConflict}
        onBack={back}
        onReveal={ws.reveal}
        onRefresh={ws.refresh}
        onGoConflict={ws.goConflict}
      />
      <Splitter style={{ flex: 1, minHeight: 0, borderTop: '1px solid #f0f0f0' }}>
        <Splitter.Panel defaultSize={240} min={160} max="40%" collapsible>
          <FileTree
            root={tree.root}
            loading={tree.loading}
            error={tree.error}
            selectedPath={tree.selected?.path ?? null}
            expandedKeys={tree.expanded}
            onExpand={tree.setExpanded}
            onClick={ws.openFile}
            onNewFile={() => tree.openCreate('file')}
            onNewFolder={() => tree.openCreate('dir')}
            onRefresh={() => void tree.reload()}
            onRename={tree.openRename}
            onDelete={(n) => void tree.trash(n)}
            onHistory={(n) => fileHistory.open(n.path)}
            onReveal={(n) => tree.reveal(n.path)}
            onOpenExternal={(n) => tree.openExternal(n.path)}
          />
        </Splitter.Panel>
        <Splitter.Panel min={320}>
          <EditorTabs
            courseId={courseId}
            tabs={tabs.tabs}
            active={tabs.active}
            onActivate={tabs.setActive}
            onClose={(p) => void tabs.close(p)}
            onChange={tabs.change}
            onEdited={tabs.markEdited}
            onSave={() => void tabs.save()}
            onOpenExternal={tree.openExternal}
            registerGetter={tabs.registerGetter}
            uploadImage={tabs.uploadImage}
          />
        </Splitter.Panel>
        <Splitter.Panel defaultSize={340} min={260} max="45%" collapsible>
          <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <Tabs
              activeKey={side}
              onChange={setSide}
              centered
              tabBarStyle={{ margin: 0 }}
              items={[
                { key: 'submit', label: '提交' },
                { key: 'history', label: '历史' }
              ]}
            />
            <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
              {side === 'submit' ? (
                <SubmitPanel
                  dir={dir}
                  items={submit.items}
                  outsideCount={submit.outsideCount}
                  loading={submit.loading}
                  error={submit.error}
                  showOutside={submit.showOutside}
                  onShowOutsideChange={submit.setShowOutside}
                  onToggle={submit.toggle}
                  onToggleAll={submit.toggleAll}
                  message={submit.message}
                  onMessageChange={submit.setMessage}
                  inConflict={ws.inConflict}
                  unpushed={ws.info.status === 'unpushed'}
                  submitting={submit.submitting}
                  pushing={submit.pushing}
                  result={submit.result}
                  onClearResult={submit.clearResult}
                  onSubmit={() => void submit.submit()}
                  onPush={() => void submit.push()}
                  onDiscard={(f) => void submit.discard(f)}
                  onGoConflict={ws.goConflict}
                />
              ) : (
                <HistoryTimeline
                  commits={history.commits}
                  loading={history.loading}
                  error={history.error}
                  reverting={history.reverting}
                  onRevert={(c) => void history.revert(c)}
                />
              )}
            </div>
          </div>
        </Splitter.Panel>
      </Splitter>

      {dialog && (
        <NewFileModal
          title={dialog.mode === 'rename' ? '重命名' : dialog.mode === 'file' ? '新建文件' : '新建文件夹'}
          hint={dialog.mode === 'rename' ? undefined : `位置：${dialog.parent}/`}
          initialName={dialog.mode === 'rename' ? dialog.node.name : ''}
          placeholder={dialog.mode === 'file' ? '例如 我的答案.md' : undefined}
          busy={tree.dialogBusy}
          onOk={(name) => void tree.submitDialog(name)}
          onCancel={tree.closeDialog}
        />
      )}
      {fileHistory.path && (
        <FileHistoryModal
          path={fileHistory.path}
          currentUrl={toFileUrl(courseId, fileHistory.path)}
          commits={fileHistory.commits}
          loading={fileHistory.loading}
          selected={fileHistory.selected}
          onSelect={fileHistory.select}
          current={fileHistory.current}
          uncommitted={fileHistory.uncommitted}
          version={fileHistory.version}
          restoring={fileHistory.restoring}
          onRestore={() => void fileHistory.restore()}
          onClose={fileHistory.close}
        />
      )}
    </div>
  )
}
