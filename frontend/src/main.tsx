import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { AuthGate } from './auth'
import { LiveProvider } from './live'
import { MotionProvider } from './motion'
import { registerServiceWorker } from './pwa'
import { ToastProvider } from './ui'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionProvider>
      <AuthGate>
        <LiveProvider>
          <ToastProvider>
            <App />
          </ToastProvider>
        </LiveProvider>
      </AuthGate>
    </MotionProvider>
  </StrictMode>,
)
document.getElementById('boot')?.remove() // loading screen (index.html) → app
registerServiceWorker()
