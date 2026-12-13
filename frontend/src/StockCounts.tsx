import { useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useAuthAction, useWorkspacePage, useWorkspaceQuery, workspaceMutation } from './auth'
import type { Workspace } from './auth'
import { formatSaleDate, stableRequest } from './sales-client'
import { SalesLoad } from './SalesUI'
import { notifySuccess } from './toast'
import { navigate } from './router'
import { WorkspacePagination } from './WorkspacePagination'
import { AccessDenied } from './WorkerOverview'
import { countDetailPath } from './workspace-routes'

type Location = { id: string; name: string }
type Stock = { _id: string; skuCode: string; productName: string; quantity: number }
type CountItem = {
  skuId: string; skuCode: string; productName: string
  expectedQuantity: number; countedQuantity: number; variance: number
}
type StockCount = {
  _id: string; countNumber: string; locationId: string; locationName: string
  status: 'draft' | 'posted'; items: CountItem[]; note?: string
  createdAt: string; postedAt?: string
}
type DraftItem = { skuId: string; skuCode: string; productName: string; expected: number; counted: number }

const countUrl = (id: string) => `/app/counts/${id}`
const unit = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
const signed = (value: number) => `${value > 0 ? '+' : ''}${unit(value)}`
const totalVariance = (count: StockCount) => count.items.reduce((sum, item) => sum + item.variance, 0)

function CountStatus({ status }: { status: StockCount['status'] }) {
  return <span className={`stock-badge ${status === 'posted' ? 'in_stock' : 'low'}`}>{status === 'posted' ? 'Posted' : 'Draft'}</span>
}

function TableFrame({ children }: { children: ReactNode }) {
  return <div className="operation-table-scroll"><table className="operation-table" role="table">{children}</table></div>
}

function TableCell({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <td role="cell" className={className}><span className="operation-cell-label" aria-hidden="true">{label}</span><div>{children}</div></td>
}

function CountList({ locationId, canCount }: { locationId: string; canCount: boolean }) {
  const [status, setStatus] = useState('all')
  const params = new URLSearchParams()
  if (locationId) params.set('locationId', locationId)
  if (status !== 'all') params.set('status', status)
  const remote = useWorkspacePage<{ counts: StockCount[] }>(`/stock/counts?${params}`)
  return <section className="staff-stack" aria-label="Stock counts">
    <div className="actions">
      {canCount && <a className="button primary" href="/app/counts/new">New stock count</a>}
      <label className="field">Status<select value={status} onChange={(event) => setStatus(event.target.value)}>
        <option value="all">All counts</option><option value="draft">Draft</option><option value="posted">Posted</option>
      </select></label>
    </div>
    <SalesLoad loading={remote.loading} error={remote.error} retry={remote.refresh} />
    {remote.data && !remote.data.counts.length && <p className="operation-notice">No stock counts for this location yet.</p>}
    {remote.data?.counts.map((count) => <article className="workspace-card" key={count._id}>
      <h2><a href={countUrl(count._id)}>{count.countNumber}</a> <CountStatus status={count.status} /></h2>
      <p>{count.locationName} · {count.items.length} {count.items.length === 1 ? 'SKU' : 'SKUs'} · variance {signed(totalVariance(count))} · {formatSaleDate(count.createdAt)}</p>
      {count.note && <p>{count.note}</p>}
      <p>{count.status === 'posted' ? `Posted ${count.postedAt ? formatSaleDate(count.postedAt) : ''}` : 'Draft — review the variance and post when ready.'}</p>
    </article>)}
    <WorkspacePagination navigation={remote.pagination} items="Stock counts" />
  </section>
}

function NewCount({ locations, locationId }: { locations: Location[]; locationId: string }) {
  const [location, setLocation] = useState(locationId)
  const [search, setSearch] = useState('')
  const [skuId, setSkuId] = useState('')
  const [countedInput, setCountedInput] = useState('')
  const [items, setItems] = useState<DraftItem[]>([])
  const request = useRef<{ key: string; id: string } | undefined>(undefined)
  const action = useAuthAction()
  const params = new URLSearchParams({ q: search, pageSize: '25' })
  if (location) params.set('locationId', location)
  const stock = useWorkspacePage<{ stock: Stock[] }>(`/stock?${params}`)
  const choices = stock.data?.stock.filter((sku) => !items.some((item) => item.skuId === sku._id)) ?? []
  const selected = choices.find((sku) => sku._id === skuId)
  const preview = countedInput === '' ? 0 : Number(countedInput)
  const variance = selected ? preview - selected.quantity : 0

  function addItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected) return
    const amount = Number(countedInput)
    if (countedInput === '' || !Number.isFinite(amount) || amount < 0 || amount > 1_000_000_000) return
    setItems([...items, { skuId: selected._id, skuCode: selected.skuCode, productName: selected.productName, expected: selected.quantity, counted: amount }])
    setCountedInput('')
    setSkuId('')
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const payload = {
      locationId: location,
      note: new FormData(event.currentTarget).get('note'),
      items: items.map(({ skuId: itemSkuId, counted }) => ({ skuId: itemSkuId, countedQuantity: counted })),
    }
    const key = stableRequest(request.current, payload)
    request.current = key
    void action.run(async () => {
      const result = await workspaceMutation<{ count: StockCount }>('/stock/counts', 'POST', { ...payload, requestId: key.id })
      navigate(countUrl(result.count._id))
    })
  }

  if (!location) return <section className="staff-stack"><p className="operation-notice">Choose a location before starting a count.</p></section>

  return <section className="staff-stack" aria-label="New stock count">
    <div className="actions"><a className="button" href="/app/counts">Back to stock counts</a></div>
    <div className="workspace-card">
      <div className="form-fields">
        <label className="field">Location<select value={location} disabled={action.pending} onChange={(event) => {
          setLocation(event.target.value)
          setSearch('')
          setSkuId('')
          setCountedInput('')
          setItems([])
        }}>
          {locations.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select></label>
        <label className="field">Search stock<input type="search" maxLength={120} value={search} onChange={(event) => {
          setSearch(event.target.value)
          setSkuId('')
        }} placeholder="Product, SKU, or barcode" /></label>
      </div>
      <SalesLoad loading={stock.loading} error={stock.error} retry={stock.refresh} />
      {stock.data && <form className="operation-filters" data-count-add onSubmit={addItem}>
        <div className="field"><label htmlFor="count-sku">SKU</label><select id="count-sku" required value={selected?._id ?? ''} onChange={(event) => {
          setSkuId(event.target.value)
          setCountedInput('')
        }}>
          <option value="">{choices.length ? 'Choose a SKU' : 'No SKUs on this page'}</option>
          {choices.map((sku) => <option key={sku._id} value={sku._id}>{sku.productName} · {sku.skuCode} · recorded {unit(sku.quantity)}</option>)}
        </select></div>
        <label className="field">Counted quantity<input name="countedQuantity" type="number" min="0" max="1000000000" step="0.001" required disabled={!selected}
          value={countedInput} onChange={(event) => setCountedInput(event.target.value)} /></label>
        <button className="button" type="submit" disabled={!selected || action.pending || items.length >= 100}>Add to count</button>
        {selected && <p className="operation-notice">Expected {unit(selected.quantity)} · counted {unit(preview)} · variance {signed(variance)}</p>}
      </form>}
      <WorkspacePagination navigation={stock.pagination} items="Stock" />
    </div>
    <form className="workspace-card staff-stack" onSubmit={save}>
      <h2>Counted items</h2>
      <p>Save the count as a draft, review the variance, then post it from the count page.</p>
      {items.length ? <TableFrame>
        <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Product</th><th scope="col" role="columnheader">SKU</th><th scope="col" role="columnheader">Expected</th><th scope="col" role="columnheader">Counted</th><th scope="col" role="columnheader">Variance</th><th scope="col" role="columnheader">Remove</th></tr></thead>
        <tbody role="rowgroup">{items.map((item) => <tr role="row" key={item.skuId}>
          <TableCell label="Product">{item.productName}</TableCell>
          <TableCell label="SKU">{item.skuCode}</TableCell>
          <TableCell label="Expected">{unit(item.expected)}</TableCell>
          <TableCell label="Counted">{unit(item.counted)}</TableCell>
          <TableCell label="Variance" className={item.counted - item.expected < 0 ? 'quantity-negative' : 'quantity-positive'}>{signed(item.counted - item.expected)}</TableCell>
          <TableCell label="Remove"><button className="button" type="button" disabled={action.pending} aria-label={`Remove ${item.skuCode}`} onClick={() => setItems(items.filter(({ skuId: id }) => id !== item.skuId))}>Remove</button></TableCell>
        </tr>)}</tbody>
      </TableFrame> : <p className="operation-notice">Add at least one counted SKU.</p>}
      <label className="field">Note (optional)<textarea name="note" maxLength={500} disabled={action.pending} /></label>
      {action.error && <p className="form-status" role="alert">{action.error}</p>}
      <div className="actions"><button className="button primary" type="submit" disabled={!items.length || action.pending}>
        {action.pending ? 'Saving…' : 'Save count draft'}
      </button></div>
    </form>
  </section>
}

function CountDetail({ id }: { id: string }) {
  const remote = useWorkspaceQuery<{ count: StockCount }>(`/stock/counts/${id}`)
  const action = useAuthAction()
  const [requestId] = useState(() => crypto.randomUUID())
  const count = remote.data?.count
  return <section className="staff-stack" aria-label="Stock count detail">
    <div className="actions"><a className="button" href="/app/counts">Back to stock counts</a></div>
    <SalesLoad loading={remote.loading} error={remote.error} retry={remote.refresh} />
    {count && <>
      <section className="workspace-card staff-stack">
        <h2>{count.countNumber} <CountStatus status={count.status} /></h2>
        <p>{count.locationName} · {formatSaleDate(count.createdAt)}</p>
        {count.note && <p>{count.note}</p>}
        <p>{count.status === 'posted'
          ? `Posted ${count.postedAt ? formatSaleDate(count.postedAt) : ''}.`
          : 'Posting applies each variance to the recorded balance. If stock changed after this draft was saved, posting stops and asks you to recheck.'}</p>
        {count.status === 'draft' && <div className="actions">
          <button type="button" className="button primary" disabled={action.pending} onClick={() => void action.run(async () => {
            await workspaceMutation(`/stock/counts/${id}/post`, 'POST', { requestId })
            notifySuccess('Stock count posted.')
            remote.refresh()
          })}>{action.pending ? 'Posting…' : 'Post stock count'}</button>
        </div>}
        {action.error && <p className="form-status" role="alert">{action.error} <button className="button" type="button" onClick={remote.refresh}>Refresh count</button></p>}
      </section>
      <section className="workspace-card">
        <h2>Counted items</h2>
        <TableFrame>
          <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Product</th><th scope="col" role="columnheader">SKU</th><th scope="col" role="columnheader">Expected</th><th scope="col" role="columnheader">Counted</th><th scope="col" role="columnheader">Variance</th></tr></thead>
          <tbody role="rowgroup">{count.items.map((item) => <tr role="row" key={item.skuId}>
            <TableCell label="Product">{item.productName}</TableCell>
            <TableCell label="SKU">{item.skuCode}</TableCell>
            <TableCell label="Expected">{unit(item.expectedQuantity)}</TableCell>
            <TableCell label="Counted">{unit(item.countedQuantity)}</TableCell>
            <TableCell label="Variance" className={item.variance < 0 ? 'quantity-negative' : 'quantity-positive'}>{signed(item.variance)}</TableCell>
          </tr>)}</tbody>
        </TableFrame>
      </section>
    </>}
  </section>
}

export function CountsPage({ path, session, locations, locationId }: {
  path: string; session: Workspace; locations: Location[]; locationId: string
}) {
  const canCount = session.membership.role === 'owner' || session.membership.permissions.adjustStock === true
  if (!canCount) return <AccessDenied />
  if (path === '/app/counts/new') return <NewCount locations={locations} locationId={locationId} />
  const match = countDetailPath.exec(path)
  if (match) return <CountDetail id={match[1]!} />
  return <CountList locationId={locationId} canCount={canCount} />
}
