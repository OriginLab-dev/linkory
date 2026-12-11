import { WorkspacePagination } from './WorkspacePagination'
import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useAuthAction, useWorkspacePage, useWorkspaceQuery, workspaceMutation } from './auth'
import { SaleDialog } from './SalesUI'
import { formatSaleDate } from './sales-client'

const capabilities = {
  pos: ['Point of sale and My sales', 'Open the register and view invoices recorded by this worker.'],
  receiveStock: ['Receive stock', 'Post and view receipts for assigned locations.'],
  adjustStock: ['Stock adjustments', 'Record opening quantities and make stock adjustments at assigned locations.'],
  returns: ['Returns', 'Return items on this worker’s invoices when Point of sale is enabled.'],
  viewCosts: ['Purchase costs', 'View cost fields and enter unit costs when receiving stock.'],
  viewReports: ['Reports', 'View a summary of this worker’s own sales.'],
  aiInsights: ['AI insights', 'Ask Linkory AI about sales and stock within your scope.'],
}
const keys = Object.keys(capabilities) as (keyof typeof capabilities)[]
const roles = { cashier: 'Cashier', inventory: 'Inventory staff' }
type Preset = keyof typeof roles
type Worker = {
  id: string; fullName: string; workerId: string; isActive: boolean; preset: Preset
  permissions: Record<string, boolean>; assignedLocationIds: string[]
}
type Invitation = {
  worker: Worker; shopCode: string; temporaryPassword: string; temporaryPasswordExpiresAt: string
}
type Team = { shopCode: string; workers: Worker[] }
type Location = { id: string; name: string }
type Copy = (value: string, label: string) => ReactNode

function PageHeader({ title, detail, back, action }: { title: string; detail: string; back?: boolean; action?: ReactNode }) {
  return <header className="staff-page-heading">
    <div>
      {back && <a className="staff-back" href="/app/team">← Back to team</a>}
      <h1>{title}</h1><p className="workspace-intro">{detail}</p>
    </div>
    {action}
  </header>
}

function StaffTable({ columns, children }: { columns: string[]; children: ReactNode }) {
  return <div className="staff-table-scroll" tabIndex={0} role="region" aria-label={columns.join(', ')}>
    <table className="staff-table"><thead><tr>{columns.map((title) => <th scope="col" key={title}>{title}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>
}

function WorkerStatus({ active }: { active: boolean }) {
  return <span className={`stock-badge ${active ? 'in_stock' : 'out'}`}>{active ? 'Active' : 'Deactivated'}</span>
}

function TeamList({ data, copy }: { data: Team; copy: Copy }) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [preset, setPreset] = useState('')
  const term = query.trim().toLowerCase()
  const workers = data.workers.filter((worker) =>
    (!term || `${worker.fullName} ${worker.workerId}`.toLowerCase().includes(term)) &&
    (!status || worker.isActive === (status === 'active')) && (!preset || worker.preset === preset),
  )
  return <div className="staff-stack">
    <section className="workspace-card">
      <h2>Worker sign-in details</h2>
      <p>Share the shop code and sign-in link with your workers.</p>
      <dl className="shop-profile">
        <div><dt>Shop code</dt><dd><strong>{data.shopCode}</strong></dd></div>
        <div><dt>Direct sign-in</dt><dd><a href="/login">/login</a></dd></div>
      </dl>
      <div className="workspace-actions actions">{copy(data.shopCode, 'Copy shop code')}{copy(new URL('/login', location.origin).href, 'Copy sign-in link')}</div>
    </section>
    <section className="workspace-card">
      <div className="staff-filters">
        <label className="field">Find a worker<input type="search" placeholder="Search by name or Worker ID" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <label className="field">Role<select value={preset} onChange={(event) => setPreset(event.target.value)}><option value="">All roles</option>{Object.entries(roles).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
        <label className="field">Status<select value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All statuses</option><option value="active">Active</option><option value="inactive">Deactivated</option></select></label>
      </div>
      {workers.length ? <StaffTable columns={['Name', 'Worker ID', 'Role', 'Access', 'Status', 'Actions']}>
        {workers.map((worker) => <tr key={worker.id}>
          <td><strong>{worker.fullName}</strong></td><td>{worker.workerId}</td><td>{roles[worker.preset]}</td>
          <td>{keys.filter((key) => worker.permissions[key]).map((key) => capabilities[key][0]).join(' · ') || 'No permissions granted'}</td>
          <td><WorkerStatus active={worker.isActive} /></td>
          <td><a className="button" href={`/app/team/${worker.id}`} aria-label={`Edit ${worker.fullName}`}>Edit</a></td>
        </tr>)}
      </StaffTable> : <p className="staff-empty">{data.workers.length ? 'No workers match these filters.' : 'No workers yet. Add a worker to give them access to this shop.'}</p>}
    </section>
  </div>
}

function InviteCard({ invite, copy }: { invite: Invitation; copy: Copy }) {
  const link = new URL('/login', location.origin).href
  const expires = formatSaleDate(invite.temporaryPasswordExpiresAt)
  return <>
    <PageHeader title="Worker access ready" detail={invite.worker.fullName} />
    <div className="staff-columns">
      <section className="workspace-card">
        <h2>Share sign-in details</h2>
        <dl className="shop-profile">
          <div><dt>Direct sign-in</dt><dd><a href={link}>/login</a></dd></div>
          <div><dt>Shop code</dt><dd>{invite.shopCode}</dd></div>
          <div><dt>Worker ID</dt><dd>{invite.worker.workerId}</dd></div>
          <div><dt>Temporary password</dt><dd><code>{invite.temporaryPassword}</code></dd></div>
          <div><dt>Expires</dt><dd>{expires}</dd></div>
        </dl>
        <div className="actions workspace-actions">
          {copy(`Sign in at ${link}\nShop code: ${invite.shopCode}\nWorker ID: ${invite.worker.workerId}\nTemporary password: ${invite.temporaryPassword}\nExpires: ${expires}`, 'Copy sign-in details')}
          <a className="button" href="/app/team">View team</a>
        </div>
      </section>
      <section className="workspace-card">
        <h2>Account setup</h2>
        <ol className="staff-instructions">
          <li>Open /login and choose Worker sign in.</li>
          <li>Enter the shop code, Worker ID, and temporary password.</li>
          <li>Set a personal password before opening the workspace.</li>
        </ol>
        <p className="operation-notice">Share the password privately. It is only shown on this screen.</p>
      </section>
    </div>
  </>
}

function WorkerEditor({ worker, locations, shopName, onInvite, onStatus }: {
  worker?: Worker; locations: Location[]; shopName: string; onInvite: (invite: Invitation) => void; onStatus: (active: boolean) => void
}) {
  const [preset, setPreset] = useState<Preset>(worker?.preset ?? 'cashier')
  const [permissions, setPermissions] = useState<Record<string, boolean>>(worker?.permissions ?? { pos: true })
  const [selected, setSelected] = useState(worker?.assignedLocationIds ?? (locations[0] ? [locations[0].id] : []))
  const [confirm, setConfirm] = useState<'status' | 'reset' | null>(null)
  const [saved, setSaved] = useState('')
  const action = useAuthAction()
  const confirmation = useAuthAction()
  const endpoint = worker ? `/team/${worker.id}` : '/team'
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSaved('')
    const fields = new FormData(event.currentTarget)
    const access = { preset, permissions: Object.fromEntries(keys.map((key) => [key, permissions[key] === true])), assignedLocationIds: selected }
    void action.run(async () => {
      if (worker) {
        await workspaceMutation(endpoint, 'PATCH', access)
        setSaved('Worker access saved.')
      } else {
        onInvite(await workspaceMutation<Invitation>(endpoint, 'POST', {
          ...access, fullName: fields.get('fullName'), workerId: fields.get('workerId'),
        }))
      }
    })
  }
  const statusLabel = worker?.isActive ? 'Deactivate worker' : 'Reactivate worker'
  return <>
    <PageHeader title={worker ? 'Edit worker access' : 'Add worker'} detail={worker ? `${worker.fullName} · ${worker.workerId} · ${roles[preset]}` : `Create a unique Worker ID within ${shopName}.`} back
      action={<button className={`button ${worker ? 'primary' : 'add'}`} type="submit" form="worker-access" disabled={action.pending}>{action.pending ? 'Saving…' : worker ? 'Save permissions' : '+ Create worker'}</button>} />
    <form id="worker-access" className="staff-stack" onSubmit={submit}>
      {action.error && <p className="form-status" role="alert">{action.error}</p>}
      {saved && <p className="operation-notice" role="status">{saved}</p>}
      <div className="staff-columns">
        <section className="workspace-card">
          <h2>{worker ? 'Worker details' : 'Worker details and first sign-in'}</h2>
          {worker ? <dl className="shop-profile">
            <div><dt>Worker ID</dt><dd>{worker.workerId}</dd></div>
            <div><dt>Status</dt><dd><WorkerStatus active={worker.isActive} /></dd></div>
          </dl> : <div className="staff-field-pair">
            <label className="field">Full name<input name="fullName" maxLength={120} required /></label>
            <label className="field">Worker ID<input name="workerId" maxLength={80} pattern="[A-Za-z0-9][A-Za-z0-9_\-]*" required /></label>
          </div>}
          <label className="field">Role preset<select value={preset} onChange={(event) => {
            const next = event.target.value as Preset
            setPreset(next)
            setPermissions(next === 'cashier' ? { pos: true } : { receiveStock: true })
          }}>{Object.entries(roles).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          {locations.length > 1 && <fieldset className="staff-permissions">
            <legend>Assigned locations</legend>
            {locations.map(({ id, name }) => <label className="staff-check" key={id}>{name}
              <input type="checkbox" checked={selected.includes(id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, id] : current.filter((value) => value !== id))} />
            </label>)}
          </fieldset>}
          {worker ? <div className="actions workspace-actions">
            {worker.isActive && <button className="button" type="button" onClick={() => setConfirm('reset')}>Reset sign-in</button>}
            <button className={`button ${worker.isActive ? 'remove' : 'add'}`} type="button" onClick={() => setConfirm('status')}>{statusLabel}</button>
          </div> : <p className="operation-notice">A temporary password will be shown after you create the worker. It expires after 24 hours.</p>}
        </section>
        <section className="workspace-card">
          <h2>Access permissions</h2>
          {keys.map((key) => <label className="staff-check" key={key}>
            <span><strong>{capabilities[key][0]}</strong><small>{capabilities[key][1]}</small></span>
            <input type="checkbox" checked={permissions[key] === true} onChange={(event) => {
              setPermissions({ ...permissions, [key]: event.target.checked })
              setSaved('')
            }} />
          </label>)}
        </section>
      </div>
    </form>
    {confirm && worker && <SaleDialog id="worker-confirm" title={confirm === 'reset' ? 'Reset sign-in?' : `${statusLabel}?`}
      onClose={() => { if (!confirmation.pending) { confirmation.setError(''); setConfirm(null) } }}>
      <p>{confirm === 'reset' ? `${worker.fullName} will be signed out and will need a new temporary password.` :
        worker.isActive ? `${worker.fullName} will lose access immediately. Their sales, receipts, and activity will remain in the shop.` :
          `${worker.fullName} will be able to sign in again with their current credentials.`}</p>
      {confirmation.error && <p className="form-status" role="alert">{confirmation.error}</p>}
      <div className="actions workspace-actions">
        <button className="button" type="button" data-initial-focus="" disabled={confirmation.pending} onClick={() => { confirmation.setError(''); setConfirm(null) }}>Cancel</button>
        <button className={`button ${confirm === 'status' && worker.isActive ? 'remove' : 'primary'}`} type="button" disabled={confirmation.pending}
          onClick={() => void confirmation.run(async () => {
            if (confirm === 'reset') onInvite(await workspaceMutation<Invitation>(`${endpoint}/reset-password`, 'POST', {}))
            else {
              await workspaceMutation(`${endpoint}/status`, 'PATCH', { isActive: !worker.isActive, confirmed: true })
              onStatus(!worker.isActive)
            }
            setConfirm(null)
          })}>{confirmation.pending ? 'Saving…' : confirm === 'reset' ? 'Issue temporary password' : statusLabel}</button>
      </div>
    </SaleDialog>}
  </>
}

export function TeamPage({ path, shopName, locations, copy }: { path: string; shopName: string; locations: Location[]; copy: Copy }) {
  const adding = path === '/app/team/new'
  const team = useWorkspaceQuery<Team>(adding ? null : '/team')
  const [invite, setInvite] = useState<Invitation>()
  const [status, setStatus] = useState<boolean>()
  if (invite) return <InviteCard invite={invite} copy={copy} />
  if (adding) return <WorkerEditor shopName={shopName} locations={locations} onInvite={setInvite} onStatus={setStatus} />
  const worker = team.data?.workers.find(({ id }) => path === `/app/team/${id}`)
  if (worker) return <WorkerEditor worker={{ ...worker, isActive: status ?? worker.isActive }} shopName={shopName} locations={locations} onInvite={setInvite} onStatus={setStatus} />
  return <>
    <PageHeader title="Team" detail="Manage workers and what they can access."
      action={<a className="button add" href="/app/team/new">+ Add worker</a>} />
    {team.loading && <p role="status">Loading team…</p>}
    {team.error && <p className="form-status" role="alert">{team.error} <button className="button" onClick={team.refresh}>Try again</button></p>}
    {team.data && (path === '/app/team' ? <TeamList data={team.data} copy={copy} /> :
      <p className="operation-notice">That worker is unavailable. <a className="staff-back" href="/app/team">Back to team</a></p>)}
  </>
}

type Activity = { types: Record<string, string>; events: { id: string; action: string; actorName: string; record: string; createdAt: string }[]; hasMore: boolean }

export function ActivityPage() {
  const [query, setQuery] = useState('')
  const [applied, setApplied] = useState('')
  const [action, setAction] = useState('')
  const [days, setDays] = useState('7')
  const activity = useWorkspacePage<Activity>(`/activity?${new URLSearchParams({ q: applied, action, days })}`)
  const types = activity.latestData?.types ?? {}
  return <>
    <PageHeader title="Activity log" detail="Review staff and inventory changes in this shop." />
    <section className="workspace-card">
      <form className="staff-filters" onSubmit={(event) => { event.preventDefault(); setApplied(query.trim()) }}>
        <label className="field">Find activity<input type="search" value={query} maxLength={120} onChange={(event) => { setQuery(event.target.value); if (!event.target.value) setApplied('') }} placeholder="Search action, record, or staff" /></label>
        <button className="button" type="submit">Search</button>
        <label className="field">Type<select value={action} onChange={(event) => setAction(event.target.value)}><option value="">All types</option>{action && !types[action] && <option value={action}>{action.replaceAll('_', ' ')}</option>}{Object.entries(types).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <label className="field">Date range<select value={days} onChange={(event) => setDays(event.target.value)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="">All time</option></select></label>
      </form>
      {activity.loading && <p role="status">Loading activity…</p>}
      {activity.error && <p className="form-status" role="alert">{activity.error} <button className="button" onClick={activity.refresh}>Try again</button></p>}
      {activity.data && (activity.data.events.length ? <StaffTable columns={['Time', 'Action', 'Record', 'Staff member']}>
        {activity.data.events.map((event) => <tr key={event.id}>
          <td><time dateTime={event.createdAt}>{formatSaleDate(event.createdAt)}</time></td><td>{event.action}</td><td>{event.record}</td><td>{event.actorName}</td>
        </tr>)}
      </StaffTable> : <p className="staff-empty">No activity matches these filters.</p>)}
      <WorkspacePagination navigation={activity.pagination} items="activity" />
    </section>
  </>
}
