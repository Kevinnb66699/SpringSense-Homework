import { defineConfig } from 'vitest/config'

// 只用来试渲染这里的展示组件：TZ=Asia/Shanghai npx vitest run --config design/handoff/vitest.config.mts
export default defineConfig({
  root: import.meta.dirname,
  test: {
    include: ['components/**/*.test.tsx'],
    environment: 'node'
  }
})
