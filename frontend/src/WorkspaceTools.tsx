import { useEffect, useState } from 'react'
import { authGet, authPost, useAuthAction, useWorkspaceQuery } from './auth'
import { SaleDialog, SalesLoad } from './SalesUI'
import { clearPosStorage } from './offline-sales'
import { navigate } from './router'

const iconPaths = {
  search: 'm21 21-4.3-4.3M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0',
  products: 'm12 3 9 5v8l-9 5-9-5V8l9-5Zm0 9 9-4m-9 4L3 8m9 4v9',
  sales: 'M6 3h12v18l-3-2-3 2-3-2-3 2Zm3 5h6m-6 4h6',
  receipts: 'M2 5h14v12H2zM16 9h4l2 3v5h-6M5 17a2 2 0 1 0 4 0m8 0a2 2 0 1 0 4 0',
  suppliers: 'M3 21h18M5 21V7l8-4v18M13 10h6v11M9 9h.01M9 13h.01M9 17h.01',
  alert: 'M12 3 2 20h20L12 3Zm0 6v4m0 3h.01',
  close: 'm6 6 12 12M18 6 6 18',
}

function ToolIcon({ name }: { name: keyof typeof iconPaths }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={iconPaths[name]} /></svg>
}

type Match = { id: string; title: string; subtitle?: string }
const groups = [
  { key: 'products', title: 'Products and SKUs', path: '/app/products' },
  { key: 'sales', title: 'Invoices', path: '/app/sales' },
  { key: 'receipts', title: 'Stock receipts', path: '/app/receipts' },
  { key: 'suppliers', title: 'Suppliers', path: '/app/suppliers' },
] as const
type Results = Record<(typeof groups)[number]['key'], Match[]>

function WorkspaceSearchDialog({ locationId, onClose }: { locationId: string; onClose: () => void }) {
  const [value, setValue] = useState('')
  const [applied, setApplied] = useState('')
  const trimmed = value.trim()
  useEffect(() => {
    const timer = window.setTimeout(() => setApplied(trimmed), 220)
    return () => window.clearTimeout(timer)
  }, [trimmed])
  const params = new URLSearchParams({ q: applied, ...(locationId && { locationId }) })
  const search = useWorkspaceQuery<Results>(applied && applied === trimmed ? `/search?${params}` : null)
  const total = search.data ? groups.reduce((count, group) => count + search.data![group.key].length, 0) : 0
  return (
    <SaleDialog id="workspace-search-title" title="Search workspace" onClose={onClose}>
      <button className="button workspace-icon-button workspace-search-close" type="button" aria-label="Close search" onClick={onClose}><ToolIcon name="close" /></button>
      <form className="sale-dialog-form" role="search" onSubmit={(event) => { event.preventDefault(); setApplied(trimmed) }}>
        <div className="field">
          <label className="visually-hidden" htmlFor="workspace-search-input">Search workspace</label>
          <input data-initial-focus type="search" id="workspace-search-input" name="q" maxLength={120}
            placeholder="Product, SKU, invoice, or supplier" autoComplete="off" value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                onClose()
              }
            }} />
        </div>
      </form>
      {!trimmed && <p className="workspace-note">Enter a name, SKU, barcode, or reference number.</p>}
      <SalesLoad loading={search.loading} error={search.error} retry={search.refresh} />
      {search.data && <p className="visually-hidden" role="status" aria-atomic="true">{total} {total === 1 ? 'result' : 'results'} in workspace search.</p>}
      {search.data && !total && <p className="operation-notice">No records match that search.</p>}
      {groups.map((group) => {
        const matches = search.data?.[group.key]
        return matches?.length ? (
          <section className="workspace-search-group" key={group.key} aria-label={group.title}>
            <h3>{group.title}</h3>
            <ul>{matches.map((item) => <li key={item.id}>
              <a href={`${group.path}/${item.id}`}>
                <span className={`workspace-tool-tile ${group.key}`}><ToolIcon name={group.key} /></span>
                <span><strong>{item.title}</strong>{item.subtitle && <small>{item.subtitle}</small>}</span>
                <span className="workspace-result-arrow" aria-hidden="true">→</span>
              </a>
            </li>)}</ul>
          </section>
        ) : null
      })}
    </SaleDialog>
  )
}

export function WorkspaceSearch({ locationId }: { locationId: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="button workspace-search-toggle" aria-label="Search workspace" aria-haspopup="dialog"
        onClick={(event) => { event.currentTarget.focus(); setOpen(true) }}><ToolIcon name="search" /><span>Search workspace</span></button>
      {open && <WorkspaceSearchDialog locationId={locationId} onClose={() => setOpen(false)} />}
    </>
  )
}

export function WorkspaceAccountControls({ fullName, path, count }: { fullName: string; path: string; count?: number }) {
  const parts = fullName.trim().split(/\s+/).filter(Boolean)
  const initials = [parts[0], ...(parts.length > 1 ? [parts.at(-1)] : [])].map((part) => Array.from(part ?? '')[0]).join('').toLocaleUpperCase()
  return (
    <>
      <a className="button workspace-icon-button workspace-notifications-link" href="/app/notifications" aria-label="Notifications"
        aria-current={path === '/app/notifications' ? 'page' : undefined} aria-describedby={count === undefined ? undefined : 'workspace-alert-count'}>
        <ToolIcon name="bell" />
        {Boolean(count) && <span className="workspace-alert-count" aria-hidden="true">{count! > 99 ? '99+' : count}</span>}
      </a>
      <span className="visually-hidden" id="workspace-alert-count" role="status" aria-atomic="true">
        {count !== undefined ? `${count} active stock ${count === 1 ? 'alert' : 'alerts'} at this location.` : ''}
      </span>
      <a className="button workspace-profile-link" href="/app/profile" aria-label={`My profile · ${fullName}`}
        aria-current={path === '/app/profile' ? 'page' : undefined}>
        <span className="workspace-initials" aria-hidden="true">{initials || '?'}</span>
        <span className="workspace-account-name">{fullName}</span>
      </a>
    </>
  )
}

export type StockAlert = {
  skuId: string
  productId: string
  skuCode: string
  productName: string
  variantLabel?: string
  quantity: number
  reorderLevel: number
  type: 'out' | 'low'
}

export type TransferAlert = {
  type: 'transfer_awaiting_receipt'
  transferId: string
  transferRef: string
  sourceLocation: string
  destinationLocation: string
  quantity: number
  dispatchedAt?: string
  daysInTransit: number
}

export type WorkspaceAlert = StockAlert | TransferAlert

export type StockAlerts = {
  count: number
  lowCount: number
  outCount: number
  transferCount: number
  limit: number
  hasMore: boolean
  location: { id: string; name: string } | null
  alerts: WorkspaceAlert[]
}

function unit(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

type AlertView = 'all' | 'stock' | 'transfers'

export function NotificationsPage({ data, loading, error, refresh }: { data?: StockAlerts; loading: boolean; error?: string; refresh: () => void }) {
  const [view, setView] = useState<AlertView>('all')
  if (!data) return <SalesLoad loading={loading} error={error} retry={refresh} />
  const stockAlerts = data.alerts.filter((item): item is StockAlert => item.type === 'out' || item.type === 'low')
  const transferAlerts = data.alerts.filter((item): item is TransferAlert => item.type === 'transfer_awaiting_receipt')
  const stockCount = data.lowCount + data.outCount
  const transferCount = data.transferCount
  const shown = view === 'stock' ? stockAlerts : view === 'transfers' ? transferAlerts : data.alerts
  const empty = view === 'transfers' ? 'No transfers are waiting to be received.'
    : view === 'stock' ? (data.location ? 'No active stock alerts at this location.' : 'No stock location is assigned to your account.')
      : data.location ? 'No active alerts at this location.' : 'No stock location is assigned to your account.'
  return (
    <section className="workspace-card workspace-alerts" aria-labelledby="stock-alerts-title">
      <header className="operation-heading">
        <div>
          <h2 id="stock-alerts-title">Notifications</h2>
          {data.location && <p>{data.location.name} · {data.count} active {data.count === 1 ? 'alert' : 'alerts'}</p>}
        </div>
        {data.location && <a className="button" href="/app/stock">View stock levels</a>}
      </header>
      <div className="operation-filters" role="group" aria-label="Notification filters">
        <button className={`button${view === 'all' ? ' primary' : ''}`} type="button" aria-pressed={view === 'all'} onClick={() => setView('all')}>All {data.count}</button>
        <button className={`button${view === 'stock' ? ' primary' : ''}`} type="button" aria-pressed={view === 'stock'} onClick={() => setView('stock')}>Stock {stockCount}</button>
        <button className={`button${view === 'transfers' ? ' primary' : ''}`} type="button" aria-pressed={view === 'transfers'} onClick={() => setView('transfers')}>Transfers {transferCount}</button>
      </div>
      {!shown.length && <p className="operation-notice">{empty}</p>}
      {view === 'transfers' && shown.length > 0 && <h3>Transfers awaiting receipt</h3>}
      {data.hasMore && <p className="operation-notice" role="status">Showing {data.limit} of {data.count} active alerts. Use Stock levels to filter the full list of affected SKUs.</p>}
      {shown.length > 0 && <ul className="workspace-alert-list">{shown.map((item) => item.type === 'transfer_awaiting_receipt' ? (
        <li key={`transfer-${item.transferId}`}>
          <span className="workspace-tool-tile receipts"><ToolIcon name="receipts" /></span>
          <div className="workspace-alert-text">
            <strong>{item.transferRef}</strong>
            <p>{item.sourceLocation} → {item.destinationLocation} · {unit(item.quantity)} units · awaiting receipt {item.daysInTransit === 0 ? 'today' : item.daysInTransit === 1 ? 'for 1 day' : `for ${item.daysInTransit} days`}</p>
          </div>
          <a className="button" href={`/app/transfers/${item.transferId}/receive`}>Receive<span className="visually-hidden"> · {item.transferRef}</span></a>
        </li>
      ) : (
        <li key={item.skuId}>
          <span className={`workspace-tool-tile ${item.type}`}><ToolIcon name="alert" /></span>
          <div className="workspace-alert-text">
            <strong>{item.productName}{item.variantLabel ? ` · ${item.variantLabel}` : ''}</strong>
            <p>{item.skuCode} · {item.type === 'out' ? 'Out of stock' : 'Low stock'} · {item.quantity} on hand · reorder at {item.reorderLevel}</p>
          </div>
          <a className="button" href={`/app/products/${item.productId}`}>View product<span className="visually-hidden"> · {item.productName} ({item.skuCode})</span></a>
        </li>
      ))}</ul>}
    </section>
  )
}

type Profile = { fullName: string; email?: string; workerId?: string; role: 'owner' | 'worker'; shopName: string }
type ActiveSession = { id: string; createdAt: string | null; expiresAt: string; current: boolean }

export function ProfilePage() {
  const profile = useWorkspaceQuery<Profile>('/profile')
  const signOut = useAuthAction()
  const signOutAll = useAuthAction()
  const [sessions, setSessions] = useState<ActiveSession[]>()
  useEffect(() => {
    let active = true
    authGet<{ sessions: ActiveSession[] }>('sessions').then(({ sessions: list }) => {
      if (active) setSessions(list)
    }).catch(() => {
      if (active) setSessions([])
    })
    return () => { active = false }
  }, [])
  if (!profile.data) return <SalesLoad loading={profile.loading} error={profile.error} retry={profile.refresh} />
  const { fullName, email, workerId, role, shopName } = profile.data
  return (
    <div className="workspace-grid">
      <section className="workspace-card" aria-labelledby="account-information-title">
        <h2 id="account-information-title">Account information</h2>
        <dl className="shop-profile">
          <div><dt>Full name</dt><dd>{fullName}</dd></div>
          {role === 'owner' ? <div><dt>Email</dt><dd>{email || '—'}</dd></div> : <div><dt>Worker ID</dt><dd>{workerId || '—'}</dd></div>}
          <div><dt>Role</dt><dd>{role === 'owner' ? 'Shop owner' : 'Worker'}</dd></div>
          <div><dt>Shop name</dt><dd>{shopName}</dd></div>
        </dl>
      </section>
      <section className="workspace-card" aria-labelledby="session-title">
        <h2 id="session-title">Session</h2>
        <dl className="shop-profile"><div><dt>Status</dt><dd><span className="stock-badge in_stock">Active</span></dd></div></dl>
        {sessions && sessions.length > 0 && (
          <ul className="session-list">
            {sessions.map((session) => (
              <li key={session.id}>
                <span>{session.current ? 'This browser' : 'Another device'}</span>
                <span className="workspace-note">Expires {new Date(session.expiresAt).toLocaleDateString()}</span>
              </li>
            ))}
          </ul>
        )}
        <button className="button remove full" type="button" disabled={signOut.pending} onClick={() => void signOut.run(async () => {
          await authPost('logout')
          clearPosStorage()
          navigate('/login', { replace: true })
        })}>{signOut.pending ? 'Signing out…' : 'Sign out'}</button>
        <button className="button remove full" type="button" disabled={signOutAll.pending} onClick={() => void signOutAll.run(async () => {
          await authPost('logout-all')
          clearPosStorage()
          navigate('/login', { replace: true })
        })}>{signOutAll.pending ? 'Signing out…' : 'Sign out everywhere'}</button>
        {signOut.error && <p className="form-status" role="alert">{signOut.error}</p>}
        {signOutAll.error && <p className="form-status" role="alert">{signOutAll.error}</p>}
      </section>
    </div>
  )
}
