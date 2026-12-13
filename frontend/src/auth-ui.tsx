import { useEffect, useRef, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { navigate } from './router'
import { CopyValue } from './Workspace'

export function AccountLayout({ children }: { children: ReactNode }) {
  return (
    <main className="account-layout" id="main-content">
      <div className="account-main">
        <div className="account-content">
          <Brand />
          {children}
        </div>
      </div>
      <aside className="account-aside" aria-labelledby="account-aside-title">
        <div>
          <h2 id="account-aside-title">Manage stock and sales in one workspace.</h2>
          <p>Start with one shop and keep track of what comes in, what sells, and what's on hand.</p>
          <Highlights items={steps} />
        </div>
      </aside>
    </main>
  )
}

type FieldProps = Pick<ComponentProps<'input'>, 'id' | 'type' | 'autoComplete' | 'required' | 'minLength' | 'maxLength'> & {
  id: string
  name: string
  label: string
  hint?: string
}

export function Field({ label, hint, ...input }: FieldProps) {
  const [visible, setVisible] = useState(false)
  const isPassword = input.type === 'password'
  const control = <input {...input} type={visible ? 'text' : input.type} aria-describedby={hint ? `${input.id}-hint` : undefined} />

  return (
    <div className="field">
      <label htmlFor={input.id}>{label}</label>
      {isPassword ? (
        <div className="password-field">
          {control}
          <button
            className="button password-toggle"
            type="button"
            aria-controls={input.id}
            aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
            onClick={() => setVisible(!visible)}
          >
            {visible ? 'Hide' : 'Show'}
          </button>
        </div>
      ) : control}
      {hint && <small id={`${input.id}-hint`}>{hint}</small>}
    </div>
  )
}

export function AuthError({ message }: { message: string }) {
  const notice = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (message) notice.current?.focus()
  }, [message])
  return message ? <p className="form-status" role="alert" tabIndex={-1} ref={notice}>{message}</p> : null
}

export function SuccessDialog({ shopCode }: { shopCode: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const continueButton = useRef<HTMLButtonElement>(null)
  const openWorkspace = () => navigate('/app', { replace: true })

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    continueButton.current?.focus()
    return () => { element?.close() }
  }, [])

  return (
    <dialog className="success-dialog" ref={dialog} aria-labelledby="success-title" aria-describedby="success-description recovery-instructions" onCancel={(event) => { event.preventDefault(); openWorkspace() }}>
      <h2 id="success-title">Registration complete</h2>
      <p id="success-description">Your shop is ready. Share this shop code with your staff when you set up their access.</p>
      <div className="shop-code"><strong>{shopCode}</strong><CopyValue value={shopCode} label="Copy shop code" variant="add" /></div>
      <p id="recovery-instructions">Before signing out, verify your email in Settings → Account recovery so you can reset your password later.</p>
      <button className="button primary full" type="button" ref={continueButton} onClick={openWorkspace}>Continue to workspace</button>
    </dialog>
  )
}

// Shared helpers for Home and Auth pages
const symbols = {
  arrow: 'M3 12h17m-6-6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  shop: 'M3 21h18M6 21V4h12v17M10 21v-5h4v5M9 8h1m4 0h1m-6 4h1m4 0h1',
  box: 'm12 3 9 5v8l-9 5-9-5V8l9-5Zm0 9 9-4m-9 4L3 8m9 4v9',
  cart: 'M2 4h3l3 11h11l3-8H6m4 13h.01m8 0h.01',
  bolt: 'm13 2-9 12h7l-1 8 10-12h-7l1-8Z',
  tag: 'M3 4h8l10 10-7 7L3 10V4Zm4 4h.01',
  truck: 'M1 5h14v12H1zM15 9h4l4 4v4h-8M5 17a2 2 0 1 0 4 0m8 0a2 2 0 1 0 4 0',
  people: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4m-6-7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm4-4a4 4 0 0 1 0 8',
  sparkle: 'm12 2 2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5L12 2Z',
}

type IconName = keyof typeof symbols

export function Icon({ name }: { name: IconName }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      <path d={symbols[name]} />
    </svg>
  )
}

export function Brand() {
  return (
    <a className="brand" href="/" aria-label="Linkory home">
      <img src="/linkory-logo.png" width="360" height="80" alt="Linkory" />
    </a>
  )
}

export function TryNow() {
  return <a className="button primary" href="/register"><Icon name="arrow" />Try now</a>
}

export type Highlight = {
  title: string
  description: string
  icon: IconName
  color: 'blue' | 'teal' | 'violet' | 'amber'
}

import { steps } from './home-content'

export function Highlights({ items, ordered = false, animated = false }: { items: Highlight[]; ordered?: boolean; animated?: boolean }) {
  const List = ordered ? 'ol' : 'ul'
  return (
    <List className={items.length === 4 ? 'cards cards-four' : 'cards'} role="list">
      {items.map(({ title, description, icon, color }) => (
        <li className="card" key={title} data-home-reveal={animated ? '' : undefined}
          onPointerMove={animated ? (event) => {
            if (event.pointerType !== 'mouse') return
            const card = event.currentTarget
            const bounds = card.getBoundingClientRect()
            card.style.setProperty('--pointer-x', `${event.clientX - bounds.left}px`)
            card.style.setProperty('--pointer-y', `${event.clientY - bounds.top}px`)
          } : undefined}>
          <span className={`tile ${color}`}><Icon name={icon} /></span>
          <h3>{title}</h3>
          <p>{description}</p>
        </li>
      ))}
    </List>
  )
}