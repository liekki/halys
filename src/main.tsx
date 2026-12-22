import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './ui/App.tsx'
import { listenForInstall } from './ui/install'
import { listenForUpdate } from './ui/update'

listenForInstall()
if (import.meta.env.PROD) listenForUpdate()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
