import { githubConnection } from '../lib/connection'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Alert, Button, Spin } from 'antd'
import type { SettingsView, SshKeyInfo } from '@shared/types'
import Btn from '../components/courses/Btn'
import { IconInfo } from '../components/courses/icons'
import AgentSection from '../components/settings/AgentSection'
import AutoRefreshSection from '../components/settings/AutoRefreshSection'
import DeepseekSection from '../components/settings/DeepseekSection'
import EditorSection from '../components/settings/EditorSection'
import GitSection from '../components/settings/GitSection'
import GithubSection, { type Outcome } from '../components/settings/GithubSection'
import IdentitySection from '../components/settings/IdentitySection'
import ReminderSection from '../components/settings/ReminderSection'
import SshSection from '../components/settings/SshSection'
import StorageSection from '../components/settings/StorageSection'
import UpdateSection from '../components/settings/UpdateSection'
import { useAgentSetup } from '../hooks/useAgentSetup'
import { useMarkdownPrefs } from '../hooks/useMarkdownPrefs'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useCourses } from '../store/courses'
import { useRefresh } from '../store/refresh'
import { useSettings } from '../store/settings'
import { useUpdate } from '../store/update'
import { courseCode } from '../ui'
import { cx } from '../ui/format'
import { IconArrowRight, IconCheckCircle } from '../ui/icons'
import styles from '../components/settings/Settings.module.css'

/** 菜单栏图标和 Dock 角标只有 macOS 有 */
const IS_MAC = navigator.userAgent.includes('Mac')

/** path 是否在 root 里面（显示用：不在默认位置的课程数） */
const isInside = (path: string, root: string): boolean => {
  const r = root.replace(/[\\/]+$/, '')
  return path === r || path.startsWith(`${r}/`) || path.startsWith(`${r}\\`)
}

export default function SettingsPage(): React.JSX.Element {
  const fb = useFeedback()
  // 编辑器的设置记在本机（useMarkdownPrefs），不经过主进程
  const markdownPrefs = useMarkdownPrefs()
  const update = useUpdate((s) => s.state)
  const navigate = useNavigate()
  const { view, error, load, setView } = useSettings()
  const courses = useCourses((s) => s.statuses)
  const coursesLoaded = useCourses((s) => s.loaded)
  const lastRefreshAt = useRefresh((s) => s.state.lastAt)
  const refreshing = useRefresh((s) => s.state.running)
  const nextRefreshAt = useRefresh((s) => s.auto?.nextAt ?? null)
  const refreshWaiting = useRefresh((s) => s.auto?.waiting)
  const [keys, setKeys] = useState<SshKeyInfo[]>([])
  const agent = useAgentSetup()
  // 进入页面时还没连接 GitHub：连接成功后提示去添加课程
  const firstRun = useRef<boolean | null>(null)
  if (view && firstRun.current === null) firstRun.current = !githubConnection(view).via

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
  /** 同上，但错误交给分区就地显示 */
  const applyInline = async (fn: () => Promise<SettingsView>): Promise<Outcome> => {
    try {
      setView(await fn())
      return { ok: true }
    } catch (error) {
      return { ok: false, error }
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
  const openUrl = (url: string): void => void api.app.openExternal(url).catch((err) => fb.error(err))

  if (!view) {
    return error ? (
      <Alert type="error" showIcon title={`读取设置失败：${error}`} action={<Button size="small" onClick={() => void load()}>重试</Button>} />
    ) : (
      <div className={styles.loading}>
        <Spin />
      </div>
    )
  }

  const conn = githubConnection(view)
  const connected = !!conn.via
  const noCourses = coursesLoaded && courses.length === 0
  // 保存过 Token 只是读不出来的不是第一次使用（GitHub 那一栏有专门的提示）
  const fresh = !connected && noCourses && !view.github.tokenUnreadable
  const justConnected = !!firstRun.current && connected && noCourses
  const sshCourses = courses.filter((s) => s.course.protocol === 'ssh').map((s) => courseCode(s.course.id))

  return (
    <div className={styles.page}>
      {(fresh || justConnected) && (
        <div className={cx(styles.banner, justConnected && styles.bannerDone)} role="status">
          {justConnected ? <IconCheckCircle size={18} /> : <IconInfo size={18} />}
          <span className={styles.bannerText}>
            {justConnected ? (
              <>
                <strong>GitHub 已连接{conn.via === 'ssh' ? '（SSH 密钥）' : ''}。</strong>现在可以去添加课程了，DeepSeek 以后再配也行。
              </>
            ) : (
              <>
                <strong>第一次使用：</strong>连接 GitHub 就能开始，两种方式任选一种：设置 Token（HTTPS 链接），或者选好 SSH 密钥并测通（SSH 链接）。DeepSeek 可以以后再配。
              </>
            )}
          </span>
          {justConnected && (
            <Btn variant="primary" className={styles.bannerBtn} onClick={() => navigate('/courses', { state: { openAdd: true } })}>
              添加课程
              <IconArrowRight size={14} />
            </Btn>
          )}
        </div>
      )}
      <p className={styles.note}>改动会自动保存（AI 供应商要点「保存配置」）；Token 和 API Key 只在本机加密保存。</p>

      <div className={styles.cols}>
        <div className={styles.col}>
          <GithubSection
            github={view.github}
            sshLogin={view.ssh.verifiedLogin}
            onSaveToken={(token) => applyInline(() => api.github.setToken(token))}
            onImportGh={() => applyInline(() => api.github.importFromGh())}
            onDisconnect={async () => {
              const ok = await fb.confirm({
                title: '断开 GitHub？',
                content: '会删除本机保存的 Token。HTTPS 链接的课程在重新设置 Token 之前将无法拉取和推送。',
                okText: '断开',
                danger: true
              })
              return ok && apply(() => api.github.clearToken(), '已断开')
            }}
            onOpenUrl={openUrl}
            onShowError={(err, title) => fb.error(err, title)}
          />
          <SshSection
            ssh={view.ssh}
            keys={keys}
            sshCourses={sshCourses}
            onUseKey={(path) => apply(() => api.ssh.useKey(path), '已保存')}
            onGenerate={async () => {
              const ok = await apply(() => api.ssh.generateKey(), '已生成应用专用密钥')
              if (ok) loadKeys()
              return ok
            }}
            onUpload={() => check(() => api.ssh.uploadKey())}
            onTest={() => check(() => api.ssh.test())}
            onOpenUrl={openUrl}
          />
          <ReminderSection
            reminders={view.reminders}
            onChange={(patch) => apply(() => api.settings.setReminders(patch), '已保存')}
            menuBar={IS_MAC ? view.menuBar : undefined}
            onMenuBarChange={(patch) => apply(() => api.settings.setMenuBar(patch), '已保存')}
            onTest={() => check(() => api.settings.testReminder())}
          />
          <AgentSection
            state={agent.state}
            error={agent.error}
            busy={agent.busy}
            onInstallCli={() => void agent.installCli()}
            onInstallCliAdmin={() => void agent.installCliAdmin()}
            onUninstallCli={() => void agent.uninstallCli()}
            onAdd={(tool) => void agent.addTool(tool)}
            onRemove={(tool) => void agent.removeTool(tool)}
          />
        </div>
        <div className={styles.col}>
          <GitSection git={view.git} onChange={(source) => apply(() => api.settings.setGitSource(source), '已切换')} />
          <DeepseekSection
            deepseek={view.deepseek}
            onSave={(opts) => apply(() => api.settings.setDeepseek(opts), opts.apiKey === null ? '已清除 API Key' : '已保存')}
            onTest={() => check(() => api.settings.testDeepseek())}
            onListModels={(opts) => check(() => api.settings.listAiModels(opts))}
            onOpenUrl={openUrl}
          />
          <IdentitySection identity={view.identity} onSave={(identity) => apply(() => api.settings.setIdentity(identity), '已保存')} />
          <AutoRefreshSection
            minutes={view.autoRefreshMinutes}
            nextAt={nextRefreshAt}
            waiting={refreshWaiting}
            lastAt={lastRefreshAt}
            running={refreshing}
            now={new Date()}
            onChange={(minutes) => apply(() => api.settings.setAutoRefresh(minutes), '已保存')}
          />
          <EditorSection
            pasteMath={markdownPrefs.pasteMath}
            onPasteMath={(pasteMath) => {
              markdownPrefs.set({ pasteMath })
              fb.success('已保存')
            }}
          />
          <StorageSection
            reposRoot={view.reposRoot}
            reposRootDefault={view.reposRootDefault}
            courseCount={courses.length}
            elsewhereCount={courses.filter((s) => !isInside(s.course.localPath, view.reposRoot)).length}
            onReveal={() => void api.app.revealReposRoot().catch((err) => fb.error(err))}
            onChange={async () => {
              const folder = await check(() => api.app.pickFolder({ title: '新课程默认放在哪里', defaultPath: view.reposRoot }))
              return !!folder && apply(() => api.settings.setReposRoot(folder), '已更改，之后添加的课程会放在这里')
            }}
            onReset={() => apply(() => api.settings.setReposRoot(null), '已改回应用自带的位置')}
          />
          <UpdateSection
            state={update}
            now={new Date()}
            onCheck={() => void api.app.checkForUpdates().catch((err) => fb.error(err))}
            onRestart={() => void api.app.restartToUpdate().catch((err) => fb.error(err))}
            onOpenUrl={openUrl}
          />
        </div>
      </div>
    </div>
  )
}
