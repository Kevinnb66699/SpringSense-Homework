import type { GithubConnection } from '../../lib/connection'
import { Button } from 'antd'
import { cx } from '../../ui/format'
import { IconCheck } from '../../ui/icons'
import { IconPlus } from './icons'
import styles from './OnboardingChecklist.module.css'

interface Props {
  github: GithubConnection
  hasCourses: boolean
  deepseekConfigured: boolean
  onConnectGithub(): void
  onAddCourse(): void
  /** 用电脑上已有的作业库：到课程页直接选文件夹 */
  onAddFromFolder(): void
  onConfigureDeepseek(): void
}

/** 书本 + 新芽的插图（首次使用） */
function Illustration(): React.JSX.Element {
  return (
    <svg className={styles.art} width="112" height="84" viewBox="0 0 112 84" fill="none" aria-hidden="true">
      <ellipse cx="56" cy="78" rx="40" ry="4" className={styles.artShadow} />
      <path className={styles.artPage} d="M12 22c10-4 26-4 44 4v48c-18-8-34-8-44-4z" strokeWidth="2" strokeLinejoin="round" />
      <path className={styles.artPage} d="M100 22c-10-4-26-4-44 4v48c18-8 34-8 44-4z" strokeWidth="2" strokeLinejoin="round" />
      <path className={styles.artLine} d="M21 36c8-2 16-1.5 25 2" strokeWidth="2" strokeLinecap="round" />
      <path className={styles.artLine} d="M21 45c8-2 16-1.5 25 2" strokeWidth="2" strokeLinecap="round" />
      <path className={styles.artLine} d="M21 54c6-1.5 12-1.2 18 .6" strokeWidth="2" strokeLinecap="round" />
      <path className={styles.artGreen} d="M70 46l6 6 12-14" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      <path className={styles.artGreen} d="M56 26V11" strokeWidth="2" strokeLinecap="round" />
      <path className={styles.artLeaf} d="M56 16c-2-5.5-7-8-12-7 1 5.5 6.5 8 12 7z" strokeWidth="1.8" strokeLinejoin="round" />
      <path className={styles.artLeaf} d="M56 13c2-5.5 7-8 12-7-1 5.5-6.5 8-12 7z" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  )
}

/** 首次使用引导：连接 GitHub → 添加课程 → 配置 DeepSeek（可选） */
export default function OnboardingChecklist({
  github,
  hasCourses,
  deepseekConfigured,
  onConnectGithub,
  onAddCourse,
  onAddFromFolder,
  onConfigureDeepseek
}: Props): React.JSX.Element {
  const steps = [
    {
      title: '连接 GitHub',
      desc: github.via
        ? `已连接 @${github.login}（${github.via === 'ssh' ? 'SSH 密钥' : 'Token'}）`
        : 'Token 和 SSH 密钥任选一种：HTTPS 链接的课程用 Token，SSH 链接的课程用 SSH 密钥（在设置里测通就算连上）。',
      done: !!github.via,
      action: github.via ? '管理' : '去连接',
      onClick: onConnectGithub
    },
    {
      title: '添加课程',
      desc: '粘贴你 fork 后的作业库链接，或者选电脑上已经有的作业库文件夹，一次可以添加多门课。',
      done: hasCourses,
      action: '添加课程',
      icon: <IconPlus size={16} strokeWidth={2} />,
      onClick: onAddCourse,
      // 没完成时在主按钮左边：另一种做法
      secondary: { action: '从文件夹添加…', onClick: onAddFromFolder }
    },
    {
      title: '配置 DeepSeek',
      optional: true,
      desc: deepseekConfigured ? '已配置，会用 AI 识别作业标题、摘要和截止时间。' : '用来识别 README 里的截止时间。不配置也能用，会按规则识别，准确度低一些。',
      done: deepseekConfigured,
      action: deepseekConfigured ? '管理' : '去配置',
      onClick: onConfigureDeepseek
    }
  ]
  const current = steps.findIndex((s) => !s.done)
  return (
    <div className={styles.wrap}>
      <div className={styles.inner}>
        <Illustration />
        <h2 className={styles.heading}>开始使用 SpringSense Homework</h2>
        <p className={styles.lead}>添加课程后，老师发布的新作业会自动出现在这里，截止时间一目了然。</p>
        <ol className={styles.steps} aria-label="开始使用的三个步骤">
          {steps.map((s, i) => {
            const isCurrent = i === current
            return (
              <li key={s.title} className={cx(styles.step, isCurrent && styles.current)} aria-current={isCurrent ? 'step' : undefined}>
                {i < steps.length - 1 && <span className={styles.connector} aria-hidden="true" />}
                <span className={cx(styles.mark, s.done ? styles.markDone : isCurrent ? styles.markCurrent : styles.markTodo)}>
                  {s.done ? <IconCheck size={16} strokeWidth={2.6} role="img" aria-label="已完成" aria-hidden={false} /> : i + 1}
                </span>
                <div className={styles.body}>
                  <span className={styles.title}>
                    {s.title}
                    {s.optional && <span className={styles.optional}>可选</span>}
                  </span>
                  <span className={cx(styles.desc, s.done && i === 0 && styles.descDone)}>{s.desc}</span>
                </div>
                {s.done ? (
                  <Button type="link" className={styles.manage} onClick={s.onClick}>
                    {s.action}
                  </Button>
                ) : (
                  <div className={styles.actions}>
                    {s.secondary && <Button onClick={s.secondary.onClick}>{s.secondary.action}</Button>}
                    <Button type={isCurrent ? 'primary' : 'default'} icon={isCurrent ? s.icon : undefined} onClick={s.onClick}>
                      {s.action}
                    </Button>
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      </div>
    </div>
  )
}
