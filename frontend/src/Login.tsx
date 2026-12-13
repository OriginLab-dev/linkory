import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { authPost, useAuthAction } from './auth'
import type { AuthSession } from './auth'
import { clearPosStorage } from './offline-sales'
import { navigate } from './router'
import { AccountLayout, Field, AuthError, Icon } from './auth-ui'

export default function Login({ initial }: { initial: AuthSession | null }) {
  const [worker, setWorker] = useState(false)
  const [mode, setMode] = useState(initial)
  const heading = useRef<HTMLHeadingElement>(null)
  const action = useAuthAction()
  const step = mode?.type

  useEffect(() => { heading.current?.focus() }, [step])

  function submit(event: FormEvent<HTMLFormElement>, route: string) {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(event.currentTarget))
    const payload = route === 'login' ? { ...values, mode: worker ? 'worker' : 'owner' } : values
    void action.run(async () => {
      const session = await authPost<AuthSession>(route, payload)
      if (!['workspace', 'workspace_selection', 'first_password'].includes(session.type)) {
        throw new Error('Could not confirm sign-in. Try again.')
      }
      if (session.type === 'workspace') {
        navigate('/app', { replace: true })
        return
      }
      setMode(session)
    })
  }

  function cancel() {
    void action.run(async () => {
      await authPost('logout')
      clearPosStorage()
      setMode(null)
    })
  }

  if (mode?.type === 'workspace_selection' || mode?.type === 'first_password') {
    const firstPassword = mode.type === 'first_password'
    return (
      <AccountLayout>
        <h1 tabIndex={-1} ref={heading}>{firstPassword ? 'Set your password' : 'Choose your shop'}</h1>
        <p className="account-intro">{firstPassword ? 'Choose a personal password to finish signing in.' : 'Choose the shop you want to sign in to.'}</p>
        <form onSubmit={(event) => submit(event, firstPassword ? 'change-first-password' : 'select-shop')}>
          <fieldset className="form-fields" disabled={action.pending}>
            {firstPassword ? <>
              <Field id="current-password" name="currentPassword" label="Temporary password" type="password" autoComplete="current-password" maxLength={256} required />
              <Field id="new-password" name="newPassword" label="New password" type="password" autoComplete="new-password" minLength={15} maxLength={256} hint="Use at least 15 characters." required />
            </> : mode.type === 'workspace_selection' && (
              <div className="field">
                <label htmlFor="select-shop">Shop</label>
                <select name="shopId" id="select-shop" defaultValue="" required>
                  <option value="" disabled>Select a shop</option>
                  {mode.shops.map((shop) => <option value={shop.id} key={shop.id}>{shop.displayName}</option>)}
                </select>
              </div>
            )}
            <button className="button primary full" type="submit">{action.pending ? 'Please wait…' : 'Continue'}</button>
          </fieldset>
          <AuthError message={action.error} />
        </form>
        <button className="button cancel-sign-in" type="button" onClick={cancel} disabled={action.pending}>Back to sign-in</button>
      </AccountLayout>
    )
  }

  function chooseRole(isWorker: boolean) {
    setWorker(isWorker)
    action.setError('')
  }

  return (
    <AccountLayout>
      <h1 tabIndex={-1} ref={heading}>{worker ? 'Worker sign-in' : 'Sign in to Linkory'}</h1>
      <p className="account-intro">{worker ? 'Enter the details from your shop owner.' : 'Use this page any time you return to your workspace.'}</p>
      <fieldset className="account-role" disabled={action.pending}>
        <legend className="visually-hidden">Sign-in role</legend>
        <label>
          <input type="radio" name="role" checked={!worker} onChange={() => chooseRole(false)} />
          <span><Icon name="shop" /> Shop owner</span>
        </label>
        <label>
          <input type="radio" name="role" checked={worker} onChange={() => chooseRole(true)} />
          <span><Icon name="people" /> Worker</span>
        </label>
      </fieldset>
      <form key={String(worker)} onSubmit={(event) => submit(event, 'login')} aria-busy={action.pending}>
        <fieldset className="form-fields" disabled={action.pending}>
          {worker ? (
            <>
              <Field id="shop-code" name="shopCode" label="Shop code" hint="Get this code from your shop owner." maxLength={80} required />
              <Field id="worker-id" name="workerId" label="Worker ID" autoComplete="username" maxLength={80} required />
            </>
          ) : <Field id="login-email" name="email" label="Email address" type="email" autoComplete="username" maxLength={254} required />}
          <Field id="login-password" name="password" label="Password" type="password" autoComplete="current-password" maxLength={256} required />
          <button className="button primary full" type="submit"><Icon name="arrow" />{action.pending ? 'Signing in…' : 'Sign in'}</button>
        </fieldset>
      </form>
      <AuthError message={action.error} />
      <nav className="account-links" aria-label="Account links">
        <a href="/register">Create a shop</a>
        {worker ? <a href="/">Back to homepage</a> : <a href="/forgot-password">Forgot password?</a>}
      </nav>
    </AccountLayout>
  )
}