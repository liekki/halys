import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './fonts.css'
import './index.css'
import App from './ui/App.tsx'
import { Recovery } from './ui/Recovery'
import { listenForInstall } from './ui/install'
import { listenForUpdate } from './ui/update'

listenForInstall()
if (import.meta.env.PROD) void listenForUpdate()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Recovery>
      <App />
    </Recovery>
  </StrictMode>,
)
