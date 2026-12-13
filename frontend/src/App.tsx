import { workspaceTitle } from './workspace-routes'
import { useEffect, useRef, useState } from 'react'
import type { ComponentProps, FormEvent, ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { authPost, useAuthAction, useSession } from './auth'
import type { AuthSession, Workspace } from './auth'
import { clearPosStorage } from './offline-sales'
import { showNavigationSuccess } from './toast'
import { navigate, useLocation } from './router'
import WorkspacePage, { CopyValue } from './Workspace'
import { AnimatedHome, HomePreview } from './HomeMotion'
import './App.css'
import './Home.css'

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

function Icon({ name }: { name: IconName }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      <path d={symbols[name]} />
    </svg>
  )
}

type Highlight = {
  title: string
  description: string
  icon: IconName
  color: 'blue' | 'teal' | 'violet' | 'amber'
}

const steps: Highlight[] = [
  { title: 'Create your shop', description: 'Register as the owner, enter your business details, and get a shop code for staff sign-in.', icon: 'shop', color: 'blue' },
  { title: 'Add products and stock', description: 'Set prices, add barcodes or variants, and record how much stock you have on hand.', icon: 'box', color: 'teal' },
  { title: 'Make your first sale', description: 'Search or scan items at the register, confirm payment, and issue a receipt.', icon: 'cart', color: 'blue' },
]

const shops: Highlight[] = [
  { title: 'Grocery & general retail', description: 'Track items by pack, piece, or weight.', icon: 'box', color: 'teal' },
  { title: 'Electrical & electronics', description: 'Record brands, model numbers, and product details.', icon: 'bolt', color: 'violet' },
  { title: 'Clothing & footwear', description: 'Track quantities for each size, color, and style.', icon: 'tag', color: 'blue' },
  { title: 'Other retail', description: 'Create your own categories and units.', icon: 'shop', color: 'amber' },
]

const features: Highlight[] = [
  { title: 'Track stock movement', description: 'Find the delivery, sale, or return that changed a stock balance.', icon: 'truck', color: 'teal' },
  { title: 'Give staff the right access', description: 'Set which workers can sell, receive stock, or view their own sales.', icon: 'people', color: 'blue' },
  { title: 'See how your shop is doing', description: 'Review top sellers, busy periods, and stock that needs attention.', icon: 'sparkle', color: 'violet' },
]

function Brand() {
  return (
    <a className="brand" href="/" aria-label="Linkory home">
      <img src="/linkory-logo.png" width="360" height="80" alt="Linkory" />
    </a>
  )
}

function TryNow() {
  return <a className="button primary" href="/register"><Icon name="arrow" />Try now</a>
}

function Highlights({ items, ordered = false, animated = false }: { items: Highlight[]; ordered?: boolean; animated?: boolean }) {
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

function Home({ session }: { session: AuthSession | null | undefined }) {
  const action = useAuthAction()
  const signedIn = session?.type === 'workspace'
  function signOut() {
    void action.run(async () => {
      await authPost('logout')
      clearPosStorage()
      navigate('/', { replace: true })
    })
  }
  return (
    <AnimatedHome>
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <header className="site-header">
        <div className="container header-inner">
          <Brand />
          <nav aria-label="Homepage sections" className="section-links">
            <a href="#how-it-works">How it works</a>
            <a href="#shop-types">Who it’s for</a>
            <a href="#features">Features</a>
          </nav>
          <nav aria-label="Account" className="actions">
            {signedIn ?
              <><a className="button primary" href="/app">Workspace</a><button className="button" onClick={signOut} disabled={action.pending}>{action.pending ? 'Signing out…' : 'Sign out'}</button></> :
              <><a className="button" href="/login">Sign in</a><TryNow /></>}
          </nav>
        </div>
      </header>
      <main id="main-content" tabIndex={-1}>
        {action.error && <div className="container"><AuthError message={action.error} /></div>}
        <section className="container home-hero" aria-labelledby="home-title">
          <div className="home-hero-copy">
            <h1 id="home-title">Run your shop from stockroom to checkout.</h1>
            <p>Use Linkory Cloud to track stock, take sales, and understand what sells. Start with one shop and add locations when you need them.</p>
            <div className="actions">
              {signedIn ? <a className="button primary" href="/app">Open workspace</a> : <TryNow />}
              <a className="button" href="#how-it-works"><Icon name="down" />See how it works</a>
            </div>
          </div>
          <HomePreview />
        </section>
        <section id="how-it-works" className="section tinted" aria-labelledby="how-title">
          <div className="container">
            <h2 id="how-title" data-home-reveal="">How it works</h2>
            <p data-home-reveal="">Go from a new workspace to your first checkout in three steps.</p>
            <Highlights items={steps} ordered animated />
          </div>
        </section>
        <section id="shop-types" className="section" aria-labelledby="shops-title">
          <div className="container">
            <h2 id="shops-title" data-home-reveal="">Built for different kinds of shops</h2>
            <p data-home-reveal="">Use the catalog fields that fit what you sell.</p>
            <Highlights items={shops} animated />
          </div>
        </section>
        <section id="features" className="section tinted" aria-labelledby="features-title">
          <div className="container">
            <h2 id="features-title" data-home-reveal="">See what’s happening in your shop</h2>
            <Highlights items={features} animated />
          </div>
        </section>
        {!signedIn && <section className="section container closing" aria-labelledby="closing-title" data-home-reveal="">
          <div>
            <h2 id="closing-title">Set up your first shop</h2>
            <p>Already registered? Bookmark the direct sign-in page.</p>
          </div>
          <div className="actions">
            <a className="button" href="/login">Sign in</a>
            <TryNow />
          </div>
        </section>}
      </main>
      <footer className="site-footer">
        <div className="container footer-inner">
          <Brand />
          {signedIn ? <p>Signed in to {session.shop.displayName}</p> : <a href="/login">Sign in to Linkory Cloud</a>}
        </div>
      </footer>
    </AnimatedHome>
  )
}

function AccountLayout({ children }: { children: ReactNode }) {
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
          <p>Start with one shop and keep track of what comes in, what sells, and what’s on hand.</p>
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

function Field({ label, hint, ...input }: FieldProps) {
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

function AuthError({ message }: { message: string }) {
  const notice = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (message) notice.current?.focus()
  }, [message])
  return message ? <p className="form-status" role="alert" tabIndex={-1} ref={notice}>{message}</p> : null
}

function SuccessDialog({ shopCode }: { shopCode: string }) {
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

function formValues(event: FormEvent<HTMLFormElement>) {
  return Object.fromEntries(new FormData(event.currentTarget))
}

function Login({ initial }: { initial: AuthSession | null }) {
  const [worker, setWorker] = useState(false)
  const [mode, setMode] = useState(initial)
  const heading = useRef<HTMLHeadingElement>(null)
  const action = useAuthAction()
  const step = mode?.type

  useEffect(() => { heading.current?.focus() }, [step])

  function submit(event: FormEvent<HTMLFormElement>, route: string) {
    event.preventDefault()
    const values = formValues(event)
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

function Register() {
  const [shopDetails, setShopDetails] = useState(false)
  const [shopType, setShopType] = useState('')
  const [success, setSuccess] = useState<Workspace | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const ownerForm = useRef<HTMLFormElement>(null)
  const action = useAuthAction()

  function changeStep(showShopDetails: boolean) {
    flushSync(() => {
      setShopDetails(showShopDetails)
      action.setError('')
    })
    heading.current?.focus()
  }

  function continueToShop(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const { ownerName, email, password } = formValues(event)
    if (!String(ownerName).trim()) {
      action.setError('Enter your full name.')
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
      action.setError('Enter a valid email address.')
      return
    }
    if (Array.from(String(password)).length < 15) {
      action.setError('Use at least 15 characters for your password.')
      return
    }
    changeStep(true)
  }

  function createShop(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!ownerForm.current) return
    const values = { ...Object.fromEntries(new FormData(ownerForm.current)), ...formValues(event) }
    void action.run(async () => {
      const session = await authPost<Workspace>('register', values)
      if (session.type !== 'workspace' || !session.shop?.shopCode) throw new Error('Could not confirm registration. Try signing in.')
      setSuccess(session)
    })
  }

  if (success) return <AccountLayout><SuccessDialog shopCode={success.shop.shopCode ?? ''} /></AccountLayout>

  return (
    <AccountLayout>
      <h1 tabIndex={-1} ref={heading}>{shopDetails ? 'Set up your shop' : 'Create your owner account'}</h1>
      <p className="account-intro">{shopDetails ? 'Step 2 of 2 · Business details' : 'Step 1 of 2 · Owner details'}</p>
      <form hidden={shopDetails} ref={ownerForm} onSubmit={continueToShop}>
        <Field id="owner-name" name="ownerName" label="Full name" autoComplete="name" maxLength={120} required />
        <Field id="owner-email" name="email" label="Email address" type="email" autoComplete="email" maxLength={254} required />
        <Field id="owner-password" name="password" label="Password" type="password" autoComplete="new-password" minLength={15} maxLength={256} hint="Use at least 15 characters." required />
        <button className="button primary full" type="submit"><Icon name="arrow" />Continue to shop details</button>
      </form>
      <form hidden={!shopDetails} onSubmit={createShop} aria-busy={action.pending}>
        <fieldset className="form-fields" disabled={action.pending}>
          <div className="field-grid">
            <Field id="business-name" name="businessName" label="Business name" autoComplete="organization" maxLength={120} required />
            <Field id="shop-name" name="shopName" label="Shop display name" maxLength={120} required />
            <div className="field">
              <label htmlFor="shop-type">Shop type</label>
              <select id="shop-type" name="shopType" value={shopType} onChange={(event) => setShopType(event.target.value)} required>
                <option value="" disabled>Select a shop type</option>
                <option>Grocery &amp; general retail</option>
                <option>Electrical &amp; electronics</option>
                <option>Clothing</option>
                <option>Footwear</option>
                <option>Other</option>
              </select>
            </div>
            <Field id="business-phone" name="phone" label="Business phone (optional)" type="tel" autoComplete="tel" maxLength={40} />
          </div>
          {shopType === 'Other' && <Field id="custom-shop-type" name="customShopType" label="Describe your shop type" maxLength={120} required />}
          <Field id="shop-gstin" name="gstin" label="GSTIN (optional)" maxLength={32} />
          <Field id="business-address" name="address" label="Business address (optional)" autoComplete="street-address" maxLength={400} />
          <div className="field">
            <label htmlFor="business-description">Description (optional)</label>
            <textarea id="business-description" name="description" rows={3} maxLength={1000} />
          </div>
          <div className="actions">
            <button className="button" type="button" onClick={() => changeStep(false)}>Back</button>
            <button className="button primary" type="submit"><Icon name="arrow" />{action.pending ? 'Creating shop…' : 'Create shop'}</button>
          </div>
        </fieldset>
      </form>
      <AuthError message={action.error} />
      <p className="account-links">Already registered? <a href="/login">Sign in</a></p>
    </AccountLayout>
  )
}

const recoveryContent = {
  '/forgot-password': { heading: 'Reset your password', intro: 'Enter the email address on your owner account. If it is not verified, we’ll send a verification link first; verify it, then request another reset link.', button: 'Send reset link', done: 'Check your email', detail: 'If the address is eligible for recovery, you’ll receive the next step. Verify your email first if asked, then request another reset link.' },
  '/reset-password': { heading: 'Choose a new password', intro: 'You’ll sign in again after resetting your password.', button: 'Reset password', done: 'Password reset', detail: 'Sign in with your new password.' },
  '/verify-email': { heading: 'Verify your email', intro: 'Confirm this address so you can recover your Linkory owner account.', button: 'Verify email', done: 'Email verified', detail: 'You can now use this address to recover your Linkory owner account.' },
}

function RecoveryPage({ path }: { path: keyof typeof recoveryContent }) {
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
    const values = formValues(event)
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

