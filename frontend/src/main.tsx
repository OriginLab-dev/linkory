import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ToastContainer } from 'react-toastify'
import 'react-toastify/dist/ReactToastify.css'
import './index.css'
import App from './App.tsx'
import { installLinkNavigation } from './router'

installLinkNavigation()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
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
