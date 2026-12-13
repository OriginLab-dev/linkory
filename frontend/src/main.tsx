import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ToastContainer } from 'react-toastify'
import 'react-toastify/dist/ReactToastify.css'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './ErrorBoundary'
import { installLinkNavigation } from './router'

installLinkNavigation()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
    <ToastContainer
      position="top-right"
      autoClose={3500}
      closeOnClick
      pauseOnHover
      newestOnTop
      limit={3}
      theme="light"
      aria-label="Notifications"
    />
  </StrictMode>,
)
