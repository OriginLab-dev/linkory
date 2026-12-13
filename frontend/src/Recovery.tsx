import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { authPost, useAuthAction } from './auth'
import { AccountLayout, Field, AuthError } from './auth-ui'
import { recoveryContent } from './recovery-content'

export function RecoveryPage({ path }: { path: keyof typeof recoveryContent }) {
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '')
  const [complete, setComplete] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const action = useAuthAction()
  const forgot = path === '/forgot-password'
  const reset = path === '/reset-password'
  const content = recoveryContent[path]
  const validLink = forgot || /^[a-f0-9]{64}$/.test(token)

  useEffect(() => {
    if (complete) heading.current?.focus()
  }, [complete])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(event.currentTarget))
    void action.run(async () => {
      await authPost(path.slice(1), forgot ? values : { ...values, token })
      window.history.replaceState(null, '', path)
      setComplete(true)
    })
  }

  return (
    <AccountLayout>
      <h1 tabIndex={-1} ref={heading}>{complete ? content.done : content.heading}</h1>
      <p className="account-intro">{complete ? content.detail : content.intro}</p>
      {!complete && (validLink ? (
        <form onSubmit={submit}>
          <fieldset className="form-fields" disabled={action.pending}>
            {forgot && <Field id="recovery-email" name="email" label="Email address" type="email" autoComplete="email" maxLength={254} required />}
            {reset && <Field id="reset-password" name="password" label="New password" type="password" autoComplete="new-password" minLength={15} maxLength={256} hint="Use at least 15 characters." required />}
            <button className="button primary full" type="submit">{action.pending ? 'Please wait…' : content.button}</button>
          </fieldset>
          <AuthError message={action.error} />
        </form>
      ) : <p className="form-status" role="alert">This link is incomplete. Request a new one to continue.</p>)}
      <nav aria-label="Account links" className="account-links">
        <a href="/login">Back to sign-in</a>
        {reset && !complete && <a href="/forgot-password">Request a new reset link</a>}
      </nav>
    </AccountLayout>
  )
}