import { useEffect, useRef, useState } from 'react'
import { Input } from 'antd'
import type { SettingsView } from '@shared/types'
import { cx } from '../../ui/format'
import { IconUser } from '../courses/icons'
import Section from './Section'
import { useBusy } from './useBusy'
import styles from './Settings.module.css'

interface Props {
  identity: SettingsView['identity']
  onSave(identity: { name: string; email: string }): Promise<boolean>
}

/** 提交身份：离开输入框（或回车）时自动保存，姓名和邮箱都填了才保存 */
export default function IdentitySection({ identity, onSave }: Props): React.JSX.Element {
  const [name, setName] = useState(identity.name ?? '')
  const [email, setEmail] = useState(identity.email ?? '')
  const [incomplete, setIncomplete] = useState(false)
  const [, run] = useBusy()
  const saving = useRef(false)
  useEffect(() => {
    setName(identity.name ?? '')
    setEmail(identity.email ?? '')
  }, [identity.name, identity.email])

  const save = async (): Promise<void> => {
    const n = name.trim()
    const e = email.trim()
    if (saving.current || (n === (identity.name ?? '') && e === (identity.email ?? ''))) return setIncomplete(false)
    if (!n || !e) return setIncomplete(true)
    setIncomplete(false)
    saving.current = true
    try {
      await run('save', () => onSave({ name: n, email: e }))
    } finally {
      saving.current = false
    }
  }

  return (
    <Section
      icon={<IconUser size={18} />}
      title="提交身份"
      desc="每次提交都会带上这个名字和邮箱，老师能看到。"
      badge={identity.source === 'git' ? { text: '取自电脑的 git 设置', tone: 'neutral' } : undefined}
    >
      <div className={cx(styles.pair, styles.pair23)}>
        <div className={styles.field}>
          <label htmlFor="id-name" className={styles.label}>
            姓名
          </label>
          <Input
            id="id-name"
            value={name}
            status={incomplete && !name.trim() ? 'error' : undefined}
            placeholder="例如 张三"
            onChange={(e) => setName(e.target.value)}
            onBlur={(e) => e.relatedTarget?.id !== 'id-email' && void save()}
            onPressEnter={() => void save()}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="id-email" className={styles.label}>
            邮箱
          </label>
          <Input
            id="id-email"
            type="email"
            spellCheck={false}
            value={email}
            status={incomplete && !email.trim() ? 'error' : undefined}
            placeholder="例如 zhangsan@example.com"
            style={{ fontSize: 13 }}
            onChange={(e) => setEmail(e.target.value)}
            onBlur={(e) => e.relatedTarget?.id !== 'id-name' && void save()}
            onPressEnter={() => void save()}
          />
        </div>
      </div>
      {incomplete ? (
        <span className={styles.fieldError} role="alert">
          姓名和邮箱都填好才会保存。
        </span>
      ) : (
        <span className={styles.small}>
          {identity.source === 'git'
            ? '现在用的是电脑上 git 设置的姓名和邮箱（git config）。在这里修改只对本应用生效。'
            : identity.source === 'app'
              ? '设置 GitHub Token 时会自动填写；没公开邮箱时用 GitHub 的隐私邮箱（noreply），不会公开你的真实邮箱。'
              : '还没有设置。提交前需要填写姓名和邮箱；设置 GitHub Token 时会自动填写。'}
        </span>
      )}
    </Section>
  )
}
