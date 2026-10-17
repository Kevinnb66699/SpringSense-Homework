import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import dayjs from 'dayjs'
import 'dayjs/locale/zh-cn'
import App from './App'
import ThemeRoot from './theme/ThemeRoot'
import './theme/tokens.css'
import './styles.css'

dayjs.locale('zh-cn')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeRoot>
      <HashRouter>
        <App />
      </HashRouter>
    </ThemeRoot>
  </StrictMode>
)
