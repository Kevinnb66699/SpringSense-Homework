import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp } from './app'

test('未提交作业不受截止时间影响，已提交作业进入历史', async () => {
  const root = makeTempDir('dashboard-categories-')
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, {
    'assignment-01/README.md': '# 逾期未交\n\n截止时间：2000 年 1 月 1 日 21:00\n',
    'assignment-02/README.md': '# 提前完成\n\n截止时间：2099 年 1 月 1 日 21:00\n'
  })
  const course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, { 'assignment-02/answer.md': 'done' })
  await git(course.localPath, ['add', '-A'])
  await git(course.localPath, ['commit', '-m', 'Complete assignment 02'], {
    GIT_AUTHOR_NAME: 'Test Student', GIT_AUTHOR_EMAIL: 'student@example.com',
    GIT_COMMITTER_NAME: 'Test Student', GIT_COMMITTER_EMAIL: 'student@example.com'
  })
  await git(course.localPath, ['push', 'origin', 'HEAD:main'])
  const { app, page } = await launchApp({ userData: join(root, 'userData'), env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  try {
    await expect(page.getByRole('button', { name: '逾期未交', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '提前完成', exact: true })).toHaveCount(0)
    await page.screenshot({ path: 'test-results/dashboard-ongoing.png' })
    await page.getByRole('radio', { name: /历史作业/ }).check()
    await expect(page.getByRole('button', { name: '提前完成', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '逾期未交', exact: true })).toHaveCount(0)
    await page.screenshot({ path: 'test-results/dashboard-history.png' })
  } finally {
    await app.close()
    removeDir(root)
  }
})
