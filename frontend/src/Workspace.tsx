import { WorkspaceNotFound } from './WorkspaceNotFound'
import { workspaceTitle } from './workspace-routes'
import { lazy, Suspense, useEffect, useState } from 'react'
import { authPost, AuthRequestError, useAuthAction, useSession, useWorkspaceQuery, workspaceGet, workspaceMutation } from './auth'
import type { Workspace } from './auth'
import { ActivityPage, TeamPage } from './WorkspaceTeam'
import { AccessDenied, WorkerOverview } from './WorkerOverview'
import { ReconciliationPage, OwnerDashboard, ReportsPage } from './Reports'
import { NotificationsPage, ProfilePage, WorkspaceAccountControls, WorkspaceSearch } from './WorkspaceTools'
import type { StockAlerts } from './WorkspaceTools'
import { notifyError, notifySuccess } from './toast'
import { navigate } from './router'
import { TransfersPage } from './StockTransfers'
import { CountsPage } from './StockCounts'
import { saleQueueKey, useOfflineSync } from './offline-sales'
import { ErrorBoundary } from './ErrorBoundary'
import './Workspace.css'

const OperationsPage = lazy(() => import('./Operations'))
const Pos = lazy(() => import('./Pos'))
const Sales = lazy(() => import('./Sales'))
const AIPage = lazy(() => import('./AI').then((module) => ({ default: module.AIPage })))

function PageLoading() {
  return <p className="workspace-note" role="status">Loading page…</p>
}

type Location = { id: string; name: string; isMain: boolean }
type SetupStatus = { hasProducts: boolean; hasOpeningStock: boolean; hasSales: boolean }
type Locations = { locations: Location[]; setup?: SetupStatus }
type Settings = {
  profile: {
    businessName: string
    displayName: string
    shopCode: string
    shopType: string
    customShopType?: string
    currency: string
    timeZone: string
    phone?: string
    gstin?: string
    address?: string
    description?: string
    taxRateBps?: number
    taxMode?: 'inclusive' | 'exclusive'
    receiptFooter?: string
  }
  recovery: { email: string; verified: boolean }
}
type WorkspaceData = { locations: Location[]; settings: Settings | null; setup?: SetupStatus }

const navIcons = {
  overview: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  pos: 'M2 4h3l3 11h11l3-8H6m4 13h.01m8 0h.01',
  sales: 'M6 3h12v18l-3-2-3 2-3-2-3 2Zm3 5h6m-6 4h6',
  products: 'm12 3 9 5v8l-9 5-9-5V8l9-5Zm0 9 9-4m-9 4L3 8m9 4v9',
  stock: 'M3 7l9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4',
  movements: 'M7 16V4m0 0-3 3m3-3 3 3M17 8v12m0 0 3-3m-3 3-3-3',
  receipts: 'M1 5h14v12H1zM15 9h4l4 4v4h-8M5 17a2 2 0 1 0 4 0m8 0a2 2 0 1 0 4 0',
  suppliers: 'M3 21h18M5 21V7l8-4v18M13 10h6v11M9 9h.01M9 13h.01M9 17h.01',
  branches: 'M3 21h18M6 21V4h12v17M10 21v-5h4v5',
  transfers: 'M4 7h14m-4-4 4 4-4 4M20 17H6m4 4-4-4 4-4',
  counts: 'M9 4h6a1 1 0 0 1 1 1v1H8V5a1 1 0 0 1 1-1Zm-1 2H6v15h12V6h-2M9 11h6m-6 4h6',
  team: 'M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4m-7-6a3 3 0 1 1-6 0 3 3 0 0 1 6 0m5-3a3 3 0 0 1 0 6',
  activity: 'M4 4h16v16H4zM8 8h8m-8 4h8m-8 4h5',
  ai: 'm12 3 1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9ZM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9Z',
  settings: 'M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M11 16v4',
}

const setupSteps = [
  { icon: 'products', title: 'Add your first product', description: 'Give it a name, SKU, and selling price.', done: 'hasProducts',
    href: '/app/products/new', action: '+ Add product', tone: 'add', waiting: '' },
  { icon: 'stock', title: 'Record opening stock', description: 'Enter the quantity you already have on hand.', done: 'hasOpeningStock',
    href: '/app/stock', action: 'Record stock', tone: 'add', waiting: 'After adding a product' },
  { icon: 'pos', title: 'Make your first sale', description: 'Open the register and scan or select an item.', done: 'hasSales',
    href: '/app/pos', action: 'Open register', tone: 'primary', waiting: 'After recording stock' },
] as const

function NavIcon({ name }: { name: keyof typeof navIcons }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d={navIcons[name]} />
    </svg>
  )
}

function Onboarding({ setup }: { setup?: SetupStatus }) {
  return (
    <section className="workspace-card" aria-labelledby="onboarding-title">
      <h2 id="onboarding-title">Get ready to sell</h2>
      <ol className="onboarding-list" role="list">
        {setupSteps.map((step) => {
          const ready = step.icon === 'products' || Boolean(setup?.hasProducts) || (step.icon === 'pos' && Boolean(setup?.hasOpeningStock))
          return (
            <li key={step.done}>
              <span className={`workspace-tool-tile ${step.icon === 'pos' ? 'sales' : 'products'}`}><NavIcon name={step.icon} /></span>
              <div className="onboarding-description"><strong>{step.title}</strong><p>{step.description}</p></div>
              <div className="onboarding-action">
                {setup?.[step.done] ? <span className="stock-badge in_stock">Completed</span> :
                  ready ? <a className={`button ${step.tone}`} href={step.href}>{step.action}</a> :
                    <span className="stock-badge archived">{step.waiting}</span>}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

export function CopyValue({ value, label, successMessage, variant }: { value: string; label: string; successMessage?: string; variant?: 'add' }) {
  const [message, setMessage] = useState('')
  const toastMessage = successMessage ?? (
    label === 'Copy shop code' ? 'Shop code copied.' :
    label === 'Copy sign-in link' ? 'Sign-in link copied.' :
    'Copied.'
  )
  return (
    <div className="copy-action">
      <button className={variant === 'add' ? 'button add' : 'button'} type="button" onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          setMessage('Copied.')
          notifySuccess(toastMessage, { toastId: toastMessage })
        } catch {
          const fallback = 'Select the value and copy it manually.'
          setMessage(fallback)
          notifyError(fallback, { toastId: 'copy-failed' })
        }
      }}>{label}</button>
      <span className="visually-hidden" role="status">{message}</span>
    </div>
  )
}

function TeamAccess({ shopCode }: { shopCode: string }) {
  return (
    <section className="workspace-card" aria-labelledby="team-title">
      <h2 id="team-title">Team access</h2>
      <p>Workers use this shop code with their individual sign-in details.</p>
      <dl className="shop-profile">
        <div><dt>Shop code</dt><dd><strong>{shopCode}</strong></dd></div>
        <div><dt>Worker sign-in</dt><dd><code>/login</code></dd></div>
      </dl>
      <div className="actions workspace-actions">
        <a className="button" href="/app/team">Manage team</a>
        <CopyValue value={shopCode} label="Copy shop code" successMessage="Shop code copied." variant="add" />
        <CopyValue value={new URL('/login', window.location.origin).href} label="Copy sign-in link" successMessage="Sign-in link copied." />
      </div>
    </section>
  )
}

function LocationSettings({ locations, onAdded }: { locations: Location[]; onAdded: (location: Location) => void }) {
  const [editing, setEditing] = useState(false)
  const action = useAuthAction()
  return <section className="workspace-card" aria-labelledby="locations-title">
    <h2 id="locations-title">Locations</h2>
    <ul className="location-list">{locations.map(({ id, name, isMain }) =>
      <li key={id}>{name}{isMain ? ' · Main shop' : ''}</li>)}</ul>
    {editing ? <form className="form-fields" onSubmit={(event) => {
      event.preventDefault()
      const name = new FormData(event.currentTarget).get('name')
      void action.run(async () => {
        const added = await workspaceMutation<Location>('/locations', 'POST', { name })
        onAdded(added)
        setEditing(false)
        notifySuccess('Location added.')
      })
    }}>
      <label className="field">Location name<input name="name" required maxLength={100} disabled={action.pending} /></label>
      {action.error && <p className="form-status" role="alert">{action.error}</p>}
      <div className="actions">
        <button className="button primary" type="submit" disabled={action.pending}>{action.pending ? 'Adding…' : 'Add location'}</button>
        <button className="button" type="button" disabled={action.pending} onClick={() => { action.setError(''); setEditing(false) }}>Cancel</button>
      </div>
    </form> : <button className="button" type="button" onClick={() => setEditing(true)}>Add another location</button>}
  </section>
}

function OwnerSettings({ settings, locations, onLocationAdded }: { settings: Settings; locations: Location[]; onLocationAdded: (location: Location) => void }) {
  const action = useAuthAction()
  const [verificationSent, setVerificationSent] = useState(false)
  const { profile, recovery } = settings
  const fields = [
    ['Business name', profile.businessName],
    ['Shop display name', profile.displayName],
    ['Shop type', profile.customShopType || profile.shopType],
    ['Currency', profile.currency],
    ['Time zone', profile.timeZone],
    ['Business phone', profile.phone],
    ['GSTIN', profile.gstin],
    ['Address', profile.address],
    ['Business description', profile.description],
  ]

  return (
    <div className="workspace-grid">
      <section className="workspace-card" aria-labelledby="business-title">
        <h2 id="business-title">Business details</h2>
        <dl className="shop-profile">{fields.map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value || '—'}</dd></div>
        ))}</dl>
      </section>
      <div className="workspace-stack">
        <CheckoutSettings profile={profile} />
        <TeamAccess shopCode={profile.shopCode} />
        <LocationSettings locations={locations} onAdded={onLocationAdded} />
        <section className="workspace-card" aria-labelledby="recovery-title">
          <h2 id="recovery-title">Account recovery</h2>
          <p>{recovery.email}</p>
          {recovery.verified ? <p className="workspace-note">Email verified for password recovery.</p> : (
            <>
              <p className="workspace-note">Verify this address to use password recovery.</p>
              <button className="button" type="button" disabled={action.pending} onClick={() => void action.run(async () => {
                await authPost('verify-email/request')
                setVerificationSent(true)
                notifySuccess('Verification email sent.', { toastId: 'verify-email-sent' })
              })}>{action.pending ? 'Sending…' : verificationSent ? 'Resend verification email' : 'Send verification email'}</button>
              {verificationSent && <p className="workspace-note" role="status">Open the verification link sent to your email.</p>}
              {action.error && <p className="form-status" role="alert">{action.error}</p>}
            </>
          )}
        </section>
      </div>
    </div>
  )
}

function CheckoutSettings({ profile }: { profile: Settings['profile'] }) {
  const action = useAuthAction()
  const [saved, setSaved] = useState('')
  return (
    <section className="workspace-card checkout-settings" aria-labelledby="checkout-settings-title">
      <h2 id="checkout-settings-title">Checkout and receipts</h2>
      <p>These settings apply to new sales. Existing invoices keep their recorded tax and receipt details.</p>
      <form onSubmit={(event) => {
        event.preventDefault()
        const values = new FormData(event.currentTarget)
        setSaved('')
        void action.run(async () => {
          await workspaceMutation('/settings/checkout', 'PATCH', {
            taxRateBps: Math.round(Number(values.get('taxRate')) * 100),
            taxMode: values.get('taxMode'), receiptFooter: values.get('receiptFooter'),
          })
          setSaved('Checkout settings saved.')
          notifySuccess('Checkout settings saved.')
        })
      }}>
        <fieldset className="form-fields" disabled={action.pending}>
          <div className="field"><label htmlFor="shop-tax-rate">Default tax rate (%)</label><input id="shop-tax-rate" name="taxRate" type="number" inputMode="decimal" required min="0" max="100" step="0.01" defaultValue={(profile.taxRateBps ?? 0) / 100} /></div>
          <div className="field"><label htmlFor="shop-tax-mode">Tax in catalog prices</label><select id="shop-tax-mode" name="taxMode" defaultValue={profile.taxMode ?? 'exclusive'}>
            <option value="exclusive">Add tax at checkout</option><option value="inclusive">Prices already include tax</option>
          </select></div>
          <div className="field"><label htmlFor="shop-receipt-footer">Receipt footer (optional)</label><textarea id="shop-receipt-footer" name="receiptFooter" rows={2} maxLength={300} defaultValue={profile.receiptFooter ?? ''} /></div>
          <button className="button primary" type="submit">{action.pending ? 'Saving…' : 'Save checkout settings'}</button>
        </fieldset>
        {action.error && <p className="form-status" role="alert">{action.error}</p>}
        {saved && <p className="workspace-note" role="status">{saved}</p>}
      </form>
    </section>
  )
}

function WorkspaceShell({ session, data, path, onLocationAdded }: { session: Workspace; data: WorkspaceData; path: string; onLocationAdded: (location: Location) => void }) {
  const { shop, user, membership } = session
  useOfflineSync(saleQueueKey(session))
  const isOwner = membership.role === 'owner'
  const canReceive = isOwner || membership.permissions.receiveStock === true
  const canSell = membership.permissions.pos === true
  const canSearch = canSell || canReceive || membership.permissions.adjustStock === true
  const registerPage = path === '/app/pos'
  const salesPage = path === '/app/sales' || path.startsWith('/app/sales/')
  const notificationsPage = path === '/app/notifications'
  const profilePage = path === '/app/profile'
  const showBranches = shop.locationCount > 1
  const branchesPage = path === '/app/branches'
  const transfersPage = /^\/app\/transfers(?:\/|$)/.test(path)
  const countsPage = /^\/app\/counts(?:\/|$)/.test(path)
  const canTransfer = isOwner || membership.permissions.receiveStock === true || membership.permissions.adjustStock === true
  const canCount = isOwner || membership.permissions.adjustStock === true
  const canBrowseBranches = isOwner || data.locations.length > 1 || (canTransfer && data.locations.length > 0)
  const settingsPage = path === '/app/settings'
  const teamPage = path === '/app/team' || path.startsWith('/app/team/')
  const activityPage = path === '/app/activity'
  const reportsPage = path === '/app/reports'
  const reconciliationPage = path === '/app/reconciliation'
  const aiPage = path === '/app/ai'
  const canReport = membership.permissions.viewReports === true
  const canReconcile = isOwner || canReport || membership.permissions.adjustStock === true
  const canAI = isOwner || membership.permissions.aiInsights === true
  const inventoryWorker = membership.preset === 'inventory' || (!membership.preset && canReceive && !canSell)
  const knownPage = Boolean(workspaceTitle(path))
  const shopReady = Boolean(data.setup?.hasProducts && data.setup?.hasOpeningStock && data.setup?.hasSales)
  const denied = (!isOwner && (settingsPage || teamPage || activityPage ||
      path === '/app/products/new' || path === '/app/suppliers/new' || /^\/app\/(products|suppliers)\/[^/]+\/edit$/.test(path))) ||
    (!canReport && reportsPage) || (!canReconcile && reconciliationPage) || (!canAI && aiPage) ||
    (!canSell && (registerPage || salesPage)) ||
    (!canReceive && /^\/app\/(receipts|suppliers)(\/|$)/.test(path)) ||
    (branchesPage && (!showBranches || !canBrowseBranches)) ||
    (transfersPage && (!showBranches || !canTransfer || (path === '/app/transfers/new' && !isOwner))) ||
    (countsPage && !canCount)
  const setup = data.setup
  const [navigationExpanded, setNavigationExpanded] = useState(false)
  const [locationId, setLocationId] = useState(() => {
    const savedLocationId = window.sessionStorage.getItem('linkory.location')
    return data.locations.some(({ id }) => id === savedLocationId) ? savedLocationId! : data.locations[0]?.id ?? ''
  })
  const location = data.locations.find(({ id }) => id === locationId)
  const alertParams = new URLSearchParams({
    ...(locationId && { locationId }),
    ...(!notificationsPage && (isOwner || path !== '/app') && { summary: 'true' }),
    ...((isOwner || notificationsPage || membership.permissions.receiveStock === true || membership.permissions.adjustStock === true) && { includeTransfers: 'true' }),
  })
  const { data: alerts, loading: alertsLoading, error: alertsError, refresh: refreshAlerts } = useWorkspaceQuery<StockAlerts>(`/notifications?${alertParams}`)
  useEffect(() => {
    window.addEventListener('linkory-stock-updated', refreshAlerts)
    window.addEventListener('focus', refreshAlerts)
    return () => {
      window.removeEventListener('linkory-stock-updated', refreshAlerts)
      window.removeEventListener('focus', refreshAlerts)
    }
  }, [refreshAlerts])

  return (
    <div className="workspace-shell">
      <a className="skip-link" href="#workspace-content">Skip to workspace content</a>
      <header className="workspace-header">
        <a className="brand" href="/app" aria-label="Linkory workspace">
          <img src="/linkory-logo.png" width="360" height="80" alt="Linkory" />
        </a>
        {canSearch ? <WorkspaceSearch locationId={locationId} /> : <span />}
        <div className="workspace-header-account">
          {showBranches && data.locations.length > 1 ? (
            <label className="branch-picker">
              <span className="visually-hidden">Active branch</span>
              <select value={locationId} onChange={(event) => {
                setLocationId(event.target.value)
                window.sessionStorage.setItem('linkory.location', event.target.value)
              }}>
                {data.locations.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
          ) : <strong className="workspace-header-shop">{showBranches ? location?.name ?? shop.displayName : shop.displayName}</strong>}
          <WorkspaceAccountControls fullName={user.fullName} path={path} count={alerts?.count} />
        </div>
      </header>

      <aside className="workspace-sidebar">
        <div className="workspace-sidebar-inner">
          <button className="button workspace-menu-toggle" type="button" aria-expanded={navigationExpanded} aria-controls="workspace-navigation"
            onClick={() => setNavigationExpanded((expanded) => !expanded)}>Workspace menu</button>
          <nav id="workspace-navigation" aria-label="Workspace" data-expanded={navigationExpanded}>
            <p className="workspace-nav-group">Workspace</p>
            <a href="/app" aria-current={path === '/app' ? 'page' : undefined}><NavIcon name="overview" />Overview</a>
            {canSell && <a href="/app/pos" aria-current={registerPage ? 'page' : undefined}><NavIcon name="pos" />Point of sale</a>}
            {canSell && <a href="/app/sales" aria-current={salesPage ? 'page' : undefined}><NavIcon name="sales" />{isOwner ? 'Sales history' : 'My sales'}</a>}
            {canReport && <a href="/app/reports" aria-current={reportsPage ? 'page' : undefined}><NavIcon name="activity" />{isOwner ? 'Reports' : 'My sales report'}</a>}
            {canReconcile && <a href="/app/reconciliation" aria-current={reconciliationPage ? 'page' : undefined}><NavIcon name="counts" />Reconciliation</a>}
            {canAI && <a href="/app/ai" aria-current={aiPage ? 'page' : undefined}><NavIcon name="ai" />AI Insights</a>}
            <p className="workspace-nav-group">Inventory</p>
            <a href="/app/products" aria-current={path.startsWith('/app/products') ? 'page' : undefined}><NavIcon name="products" />Products</a>
            <a href="/app/stock" aria-current={path === '/app/stock' ? 'page' : undefined}><NavIcon name="stock" />Stock levels</a>
            <a href="/app/movements" aria-current={path === '/app/movements' ? 'page' : undefined}><NavIcon name="movements" />Movements</a>
            {canCount && <a href="/app/counts" aria-current={countsPage ? 'page' : undefined}><NavIcon name="counts" />Stock counts</a>}
            {canReceive && <a href="/app/receipts" aria-current={path.startsWith('/app/receipts') ? 'page' : undefined}><NavIcon name="receipts" />Receive stock</a>}
            {canReceive && <a href="/app/suppliers" aria-current={path.startsWith('/app/suppliers') ? 'page' : undefined}><NavIcon name="suppliers" />Suppliers</a>}
            {(isOwner || (showBranches && (canBrowseBranches || canTransfer))) && <p className="workspace-nav-group">Management</p>}
            {showBranches && canBrowseBranches && <a href="/app/branches" aria-current={branchesPage ? 'page' : undefined}><NavIcon name="branches" />Branches</a>}
            {showBranches && canTransfer && <a href="/app/transfers" aria-current={transfersPage ? 'page' : undefined}><NavIcon name="transfers" />Transfers</a>}
            {isOwner && <>
              <a href="/app/team" aria-current={teamPage ? 'page' : undefined}><NavIcon name="team" />Team</a>
              <a href="/app/activity" aria-current={activityPage ? 'page' : undefined}><NavIcon name="activity" />Activity log</a>
              <a href="/app/settings" aria-current={settingsPage ? 'page' : undefined}><NavIcon name="settings" />Settings</a>
            </>}
          </nav>
          <div className="workspace-user"><strong>{user.fullName}</strong><p>{isOwner ? 'Shop owner' : inventoryWorker ? 'Inventory staff' : 'Cashier'}</p></div>
        </div>
      </aside>

      <main className="workspace-main" id="workspace-content" tabIndex={-1} key={path}>
        <Suspense fallback={<PageLoading />}>
          <ErrorBoundary key={path}>
        {!knownPage ? <WorkspaceNotFound /> : denied ? <>
          <h1>Restricted workspace page</h1>
          <p className="workspace-intro">This page requires permission from your shop owner.</p>
          <AccessDenied backTo={salesPage && canSell ? '/app/sales' : '/app'} />
        </> : teamPage ? <TeamPage path={path} shopName={shop.displayName} locations={data.locations}
          copy={(value, label) => <CopyValue value={value} label={label} />} /> : activityPage ? <ActivityPage /> : <>
        <h1>{settingsPage ? 'Settings' : reportsPage ? isOwner ? 'Reports' : 'My sales report' :
          path === '/app' ? isOwner ? shopReady ? 'Shop overview' : 'Set up your shop' : inventoryWorker ? 'Inventory overview' : 'My workspace' :
          notificationsPage ? 'Notifications' : profilePage ? 'My profile' :
          registerPage ? 'Point of sale' : salesPage ? isOwner ? 'Sales history' : 'My sales' :
          path.startsWith('/app/products') ? 'Products' :
          path === '/app/stock' ? 'Stock levels' :
          path === '/app/movements' ? 'Inventory movements' :
          path.startsWith('/app/receipts') ? 'Stock receipts' :
          path.startsWith('/app/suppliers') ? 'Suppliers' : workspaceTitle(path)}</h1>
        <p className="workspace-intro">{profilePage ? 'Account identity and workspace access.' :
          !isOwner && path === '/app' ? `${user.fullName} · ${showBranches ? location?.name ?? shop.displayName : shop.displayName}` : shop.displayName}</p>
        {settingsPage && data.settings ? <OwnerSettings settings={data.settings} locations={data.locations} onLocationAdded={onLocationAdded} /> :
          branchesPage ? <section className="workspace-card" aria-label="Shop locations">
            <ul className="location-list">{data.locations.map(({ id, name, isMain }) =>
              <li key={id}>{name}{isMain ? ' · Main shop' : ''}{id === locationId ? ' · Selected' : ''}</li>)}</ul>
            {isOwner && <a className="button" href="/app/settings#locations-title">Manage locations</a>}
          </section> :
          transfersPage ? <TransfersPage key={locationId} path={path} session={session} locations={data.locations} locationId={locationId} /> :
          countsPage ? <CountsPage key={locationId} path={path} session={session} locations={data.locations} locationId={locationId} /> :
          reconciliationPage ? <ReconciliationPage key={locationId} session={session} locationId={locationId} locations={data.locations} /> :
          aiPage ? <AIPage key={locationId} session={session} locationId={locationId} locations={data.locations} /> :
          reportsPage ? <ReportsPage key={locationId} session={session} locationId={locationId} locations={data.locations} /> :
          notificationsPage ? <NotificationsPage data={alerts} error={alertsError} loading={alertsLoading} refresh={refreshAlerts} /> :
          profilePage ? <ProfilePage /> :
          path === '/app' ? isOwner ? <div className="staff-stack">
            <OwnerDashboard key={locationId} locationId={locationId} alerts={alerts} />
            <div className="workspace-grid">
              <Onboarding setup={setup} />
              {shop.shopCode && <TeamAccess shopCode={shop.shopCode} />}
            </div>
          </div> : <WorkerOverview session={session} locationId={locationId} alerts={alerts} alertsError={alertsError} /> :
            registerPage ? <Pos key={locationId} session={session} locationId={locationId} locationName={location?.name ?? shop.displayName} /> :
              salesPage ? <Sales path={path} session={session} locationId={locationId} /> : <OperationsPage key={locationId} path={path} session={session} locationId={locationId} />}
        </>}
          </ErrorBoundary>
        </Suspense>
      </main>
    </div>
  )
}

export default function WorkspacePage({ path }: { path: string }) {
  const settingsPage = path === '/app/settings'
  const { session, error: sessionError, retry: retrySession } = useSession()
  const [data, setData] = useState<WorkspaceData | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const isOwner = session?.type === 'workspace' && session.membership.role === 'owner'

  useEffect(() => {
    if (session !== undefined && session?.type !== 'workspace') {
      navigate('/login', { replace: true })
    }
  }, [session])

  useEffect(() => {
    if (session?.type !== 'workspace') return
    let active = true
    Promise.all([
      workspaceGet<Locations>(),
      settingsPage && isOwner ? workspaceGet<Settings>(true) : Promise.resolve(null),
    ]).then(([overview, settings]) => {
      if (active) setData({ locations: overview.locations, settings, setup: overview.setup })
    }).catch((failure: unknown) => {
      if (!active) return
      if (failure instanceof AuthRequestError && failure.status === 401) navigate('/login', { replace: true })
      else setError(failure instanceof Error ? failure.message : 'Could not open your workspace.')
    })
    return () => { active = false }
  }, [session, settingsPage, isOwner, attempt])

  if (session?.type === 'workspace' && data) return <WorkspaceShell path={path} data={data}
    session={isOwner ? { ...session, shop: { ...session.shop, locationCount: data.locations.length } } : session}
    onLocationAdded={(location) => setData((current) => current && { ...current, locations: [...current.locations, location] })} />

  return (
    <main className="container section">
      <h1>{settingsPage ? 'Settings' : 'Workspace'}</h1>
      {sessionError || error ? <>
        <p className="form-status" role="alert">{sessionError || error}</p>
        <button className="button cancel-sign-in" onClick={() => {
          if (sessionError) retrySession()
          else { setError(''); setAttempt(attempt + 1) }
        }}>Try again</button>
      </> : <p role="status">Opening your workspace…</p>}
    </main>
  )
}
