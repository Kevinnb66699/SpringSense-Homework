import { useEffect, useState } from 'react'
import { Alert, Button, Flex, Spin } from 'antd'
import type { SettingsView, SshKeyInfo } from '@shared/types'
import DeepseekSection from '../components/settings/DeepseekSection'
import GitSection from '../components/settings/GitSection'
import GithubSection from '../components/settings/GithubSection'
import IdentitySection from '../components/settings/IdentitySection'
import SshSection from '../components/settings/SshSection'
import StorageSection from '../components/settings/StorageSection'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useCourses } from '../store/courses'
import { useSettings } from '../store/settings'

export default function SettingsPage(): React.JSX.Element {
  const fb = useFeedback()
  const { view, error, load, setView } = useSettings()
  const statuses = useCourses((s) => s.statuses)
  const [keys, setKeys] = useState<SshKeyInfo[]>([])

  const loadKeys = (): void => {
    api.ssh.listKeys().then(setKeys, (err) => fb.error(err, '读取 SSH 密钥失败'))
  }
  useEffect(() => {
    void load()
    loadKeys()
  }, [])

  /** 调用返回 SettingsView 的接口并写回 store；成功返回 true */
  const apply = async (fn: () => Promise<SettingsView>, done?: string): Promise<boolean> => {
    try {
      setView(await fn())
      if (done) fb.success(done)
      return true
    } catch (err) {
      fb.error(err)
      return false
    }
  }
  /** 返回 { ok, message } 的检查类接口；抛错时提示并返回 null */
  const check = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn()
    } catch (err) {
      fb.error(err)
      return null
    }
  }

  if (!view) {
    return error ? (
      <Alert type="error" showIcon title={`读取设置失败：${error}`} action={<Button size="small" onClick={() => void load()}>重试</Button>} />
    ) : (
      <Spin style={{ display: 'block', margin: '80px auto' }} />
    )
  }

  // 没有单独的"打开存储目录"接口：借助一门已下载课程在 Finder 中定位（会打开存储目录并选中该课程文件夹）
  const revealable = statuses.find((s) => s.state.kind !== 'not_cloned')

  return (
    <Flex vertical gap={16} style={{ maxWidth: 800 }}>
      <GithubSection
        github={view.github}
        onSaveToken={(token) => apply(() => api.github.setToken(token), 'GitHub 已连接')}
        onImportGh={() => apply(() => api.github.importFromGh(), '已从 GitHub CLI 导入 Token')}
        onDisconnect={async () => {
          const ok = await fb.confirm({
            title: '断开 GitHub？',
            content: '会删除本机保存的 Token。HTTPS 链接的课程在重新设置 Token 之前将无法拉取和推送。',
            okText: '断开',
            danger: true
          })
          return ok && apply(() => api.github.clearToken(), '已断开')
        }}
      />
      <SshSection
        ssh={view.ssh}
        keys={keys}
        onUseKey={(path) => apply(() => api.ssh.useKey(path), '已保存')}
        onGenerate={async () => {
          const ok = await apply(() => api.ssh.generateKey(), '已生成应用专用密钥')
          if (ok) loadKeys()
          return ok
        }}
        onUpload={() => check(() => api.ssh.uploadKey())}
        onTest={() => check(() => api.ssh.test())}
        onOpenUrl={(url) => void api.app.openExternal(url).catch((err) => fb.error(err))}
      />
      <GitSection git={view.git} onChange={(source) => apply(() => api.settings.setGitSource(source), '已切换')} />
      <DeepseekSection
        deepseek={view.deepseek}
        onSave={(opts) => apply(() => api.settings.setDeepseek(opts), opts.apiKey === null ? '已清除 API Key' : '已保存')}
        onTest={() => check(() => api.settings.testDeepseek())}
      />
      <IdentitySection identity={view.identity} onSave={(identity) => apply(() => api.settings.setIdentity(identity), '已保存')} />
      <StorageSection
        reposRoot={view.reposRoot}
        onReveal={revealable ? () => void api.courses.reveal(revealable.course.id).catch((err) => fb.error(err)) : undefined}
      />
    </Flex>
  )
}
