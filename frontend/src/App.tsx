import { workspaceTitle } from './workspace-routes'
import { useEffect } from 'react'
import { useSession } from './auth'
import { showNavigationSuccess } from './toast'
import { navigate, useLocation } from './router'
import WorkspacePage from './Workspace'
import Home from './Home'
import Login from './Login'
import Register from './Register'
import { RecoveryPage } from './Recovery'
import { AccountLayout, AuthError, Brand } from './auth-ui'
import { recoveryContent } from './recovery-content'
import './App.css'
import './Home.css'



function AccountEntry({ path }: { path: '/register' | '/login' }) {
  const { session, error, retry } = useSession()

  useEffect(() => {
    if (session?.type === 'workspace') navigate('/app', { replace: true })
    else if (session && path === '/register') navigate('/login', { replace: true })
  }, [session, path])

  if (error || session === undefined || session?.type === 'workspace' || (session && path === '/register')) {
    return (
      <AccountLayout>
        <h1>{path === '/register' ? 'Create your owner account' : 'Sign in to Linkory'}</h1>
        {error ? <>
          <AuthError message={error} />
          <button className="button cancel-sign-in" type="button" onClick={retry}>Try again</button>
        </> : <p className="account-intro" role="status">Checking your session…</p>}
      </AccountLayout>
    )
  }

  return path === '/register' ? <Register /> : <Login initial={session} />
}

function HomeEntry() {
  const { session } = useSession()
  return <Home session={session} />
}

function App() {
  useLocation()
  const path = window.location.pathname.replace(/\/+$/, '') || '/'
  useEffect(showNavigationSuccess, [path])
  useEffect(() => {
    const recovery = recoveryContent[path as keyof typeof recoveryContent]
    const title = workspaceTitle(path)
    document.title = path === '/register' ? 'Create your owner account | Linkory' :
      path === '/login' ? 'Sign in | Linkory' : path === '/' ? 'Linkory Cloud | Stock and sales for retail shops' :
      title ? `${title} | Linkory` :
      recovery ? `${recovery.heading} | Linkory` : 'Page not found | Linkory'
  }, [path])

  switch (path) {
    case '/': return <HomeEntry />
    case '/register':
    case '/login': return <AccountEntry path={path} />
    case '/app':
    case '/app/settings': return <WorkspacePage path={path} />
    case '/forgot-password':
    case '/reset-password':
    case '/verify-email': return <RecoveryPage path={path} />
    default:
      if (path.startsWith('/app/')) return <WorkspacePage path={path} />
      return (
      <main className="container section">
        <Brand />
        <h1>Page not found</h1>
        <a href="/">Back to homepage</a>
      </main>
    )
  }
}

export default App