import { WorkspacePagination } from './WorkspacePagination'
import { StockAdjustment } from './StockAdjustment'
import { useWorkspacePage } from './auth'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { workspaceMutation } from './auth'
import './Operations.css'

type Location = { id: string; name: string }
type Sku = {
  _id: string
  productId: string
  skuCode: string
  variantLabel?: string
  barcode?: string
  sellingPriceMinor: number
  costPriceMinor?: number
  taxRateBps?: number
  hsn?: string
  reorderLevel: number
  isArchived: boolean
  quantity: number
  openingAvailable?: boolean
  status?: 'out' | 'low' | 'in_stock'
  productName?: string
  category?: string
  unit?: string
}
type Movement = {
  _id: string
  skuId: string
  type: string
  quantityDelta: number
  damagedQuantity?: number
  countedQuantity?: number
  balanceAfter: number
  sourceType: string
  sourceId: string
  sourceRef: string
  saleId?: string
  actorName: string
  locationName: string
  createdAt: string
  note?: string
  skuCode?: string
  productName?: string
}
type StockSummary = { totalUnits: number; lowCount: number; outCount: number; activeProducts: number; activeSkus: number }

function useAction() {
  const lock = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  async function run(action: () => Promise<unknown>) {
    if (lock.current) return false
    lock.current = true
    setPending(true)
    setError('')
    setMessage('')
    try {
      await action()
      return true
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save your changes.')
      return false
    } finally {
      lock.current = false
      setPending(false)
    }
  }
  return { pending, error, message, setMessage, run }
}

function FeaturePage({ title, intro, actions, children }: { title?: string; intro?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="operation-page">
      <header className="operation-heading">
        <div>{title && <h2>{title}</h2>}{intro && <p>{intro}</p>}</div>
        {actions && <div className="actions">{actions}</div>}
      </header>
      {children}
    </div>
  )
}

function ErrorNotice({ message, retry }: { message?: string; retry?: () => void }) {
  const notice = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (message && !retry) notice.current?.focus()
  }, [message, retry])
  return message ? <div>
    <p className="form-status" role="alert" tabIndex={-1} ref={notice}>{message}</p>
    {retry && <button className="button cancel-sign-in" type="button" onClick={retry}>Try again</button>}
  </div> : null
}

function LoadingNotice() {
  return <p className="operation-notice" role="status">Loading…</p>
}

function EmptyNotice({ children }: { children: ReactNode }) {
  return <p className="operation-notice">{children}</p>
}

// @ts-expect-error noUnusedLocals - used in Products.tsx
function money(minor: number | undefined) { // eslint-disable-line @typescript-eslint/no-unused-vars
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format((minor ?? 0) / 100)
}

function withLocation(route: string, locationId: string) {
  if (!locationId) return route
  const separator = route.includes('?') ? '&' : '?'
  return `${route}${separator}locationId=${encodeURIComponent(locationId)}`
}

function dateLabel(date: string) {
  const value = new Date(date)
  return Number.isNaN(value.getTime()) ? '—' : new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' }).format(value)
}

function stockLabel(status: Sku['status']) {
  if (status === 'out') return 'Out of stock'
  if (status === 'low') return 'Low stock'
  return 'In stock'
}

function StockBadge({ status }: { status: Sku['status'] }) {
  return <span className={`stock-badge ${status ?? 'in_stock'}`}>{stockLabel(status)}</span>
}

function TableFrame({ children }: { children: ReactNode }) {
  return <div className="operation-table-scroll"><table className="operation-table" role="table">{children}</table></div>
}

function TableCell({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <td role="cell" className={className}><span className="operation-cell-label" aria-hidden="true">{label}</span><div>{children}</div></td>
}

export function StockPage({ canAdjust, canCount, canReceive, locationId }: { canAdjust: boolean; canCount: boolean; canReceive: boolean; locationId: string }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [status, setStatus] = useState('all')
  const [submitted, setSubmitted] = useState({ query: '', category: '', status: 'all' })
  const params = new URLSearchParams({ status: submitted.status })
  if (submitted.query) params.set('q', submitted.query)
  if (submitted.category) params.set('category', submitted.category)
  const remote = useWorkspacePage<{ stock: Sku[]; categories: string[]; summary?: StockSummary; location: Location }>(withLocation(`/stock?${params}`, locationId))
  const categories = [...new Set([...(remote.data?.categories ?? []), category].filter(Boolean))]
  const summary = remote.data?.summary
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSubmitted({ query: query.trim(), category, status })
  }
  return (
    <FeaturePage intro={`On-hand quantities${remote.data ? ` · ${remote.data.location.name}` : ''}`}
      actions={<><a className="button" href="/app/movements">Movement history</a>{canReceive && <a className="button add" href="/app/receipts/new">+ Receive stock</a>}</>}>
    {summary && (
      <div className="operation-kpis">
        <div className="operation-kpi-card"><div className="operation-kpi-label">Units on hand</div><div className="operation-kpi-value">{summary.totalUnits}</div><div className="operation-kpi-meta">{summary.activeSkus} active SKUs</div></div>
        <div className="operation-kpi-card warn"><div className="operation-kpi-label">Low stock</div><div className="operation-kpi-value">{summary.lowCount}</div><div className="operation-kpi-meta">At or below reorder level</div></div>
        <div className="operation-kpi-card danger"><div className="operation-kpi-label">Out of stock</div><div className="operation-kpi-value">{summary.outCount}</div><div className="operation-kpi-meta">Unavailable for sale</div></div>
        <div className="operation-kpi-card"><div className="operation-kpi-label">Active products</div><div className="operation-kpi-value">{summary.activeProducts}</div><div className="operation-kpi-meta">{categories.length} categories</div></div>
      </div>
    )}
    <form className="operation-filters" onSubmit={search}>
      <div className="field"><label htmlFor="stock-search">Search stock</label><input id="stock-search" maxLength={120} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Product, SKU, or barcode" /></div>
      <div className="field"><label htmlFor="stock-category">Category</label><select id="stock-category" value={category} onChange={(event) => setCategory(event.target.value)}><option value="">All categories</option>{categories.map((item) => <option key={item}>{item}</option>)}</select></div>
      <div className="field"><label htmlFor="stock-status">Status</label><select id="stock-status" value={status} onChange={(event) => setStatus(event.target.value)}><option value="all">All stock</option><option value="low">Low stock</option><option value="out">Out of stock</option></select></div>
      <button className="button" type="submit">Apply filters</button>
    </form>
    <ErrorNotice message={remote.error} retry={remote.refresh} />
    <WorkspacePagination navigation={remote.pagination} items="SKUs" />
    {remote.loading ? <LoadingNotice /> : remote.error ? null : remote.data?.stock.length ? (
      <TableFrame><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Product</th><th scope="col" role="columnheader">SKU</th><th scope="col" role="columnheader">On hand</th><th scope="col" role="columnheader">Reorder at</th><th scope="col" role="columnheader">Status</th><th scope="col" role="columnheader">History</th>{canAdjust && <th scope="col" role="columnheader">Stock actions</th>}</tr></thead><tbody role="rowgroup">
        {remote.data.stock.map((sku) => <tr role="row" key={sku._id}>
          <TableCell label="Product"><a href={`/app/products/${sku.productId}`}>{sku.productName}</a><small>{sku.category}{sku.unit ? ` · ${sku.unit}` : ''}</small></TableCell>
          <TableCell label="SKU">{sku.skuCode}{sku.variantLabel && <small>{sku.variantLabel}</small>}</TableCell><TableCell label="On hand">{sku.quantity}</TableCell><TableCell label="Reorder at">{sku.reorderLevel}</TableCell>
          <TableCell label="Status"><StockBadge status={sku.status} /></TableCell><TableCell label="History"><a href={`/app/movements?skuId=${encodeURIComponent(sku._id)}`}>View movements</a></TableCell>
          {canAdjust && <TableCell label="Stock actions">
            {sku.openingAvailable && <OpeningStockForm sku={sku} locationId={locationId} onSaved={remote.refresh} />}
            <StockAdjustment skuId={sku._id} label={sku.skuCode} locationId={locationId} onSaved={remote.refresh} />
            {canCount && <StockAdjustment skuId={sku._id} label={sku.skuCode} locationId={locationId} onHand={sku.quantity} onSaved={remote.refresh} />}
          </TableCell>}
        </tr>)}
      </tbody></TableFrame>
    ) : <EmptyNotice>No stock records match those filters.</EmptyNotice>}
  </FeaturePage>
)
}

function OpeningStockForm({ sku, locationId, onSaved }: { sku: Sku; locationId: string; onSaved: () => void }) {
  const action = useAction()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const result = await action.run(() => workspaceMutation('/stock/opening', 'POST', {
      skuId: sku._id, locationId, quantity: values.get('quantity'), note: values.get('note'),
    }))
    if (result) {
      action.setMessage('Opening stock recorded.')
      onSaved()
    }
  }
  return (
    <form className="operation-inline-form" onSubmit={submit}>
      <div className="field"><label htmlFor={`opening-quantity-${sku._id}`}>Opening quantity</label><input id={`opening-quantity-${sku._id}`} name="quantity" type="number" min="0.001" step="0.001" required /></div>
      <div className="field"><label htmlFor={`opening-note-${sku._id}`}>Note (optional)</label><input id={`opening-note-${sku._id}`} name="note" maxLength={500} /></div>
      <button className="button primary" type="submit" disabled={action.pending}>{action.pending ? 'Saving…' : 'Record opening stock'}</button>
      <ErrorNotice message={action.error} />
      {action.message && <p role="status" className="workspace-note">{action.message}</p>}
    </form>
  )
}

function MovementTable({ movements, canReadReceipts = true }: { movements: Movement[]; canReadReceipts?: boolean }) {
  if (!movements.length) return <EmptyNotice>No stock movements yet.</EmptyNotice>
  return <TableFrame><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Date</th><th scope="col" role="columnheader">Item</th><th scope="col" role="columnheader">Change</th><th scope="col" role="columnheader">Balance</th><th scope="col" role="columnheader">Source</th><th scope="col" role="columnheader">By</th></tr></thead><tbody role="rowgroup">
    {movements.map((movement) => <tr role="row" key={movement._id}>
      <TableCell label="Date">{dateLabel(movement.createdAt)}</TableCell>
      <TableCell label="Item">{movement.productName}<small>{movement.skuCode} · {movement.locationName}</small></TableCell>
      <TableCell label="Change" className={movement.quantityDelta < 0 ? 'quantity-negative' : 'quantity-positive'}>{movement.quantityDelta > 0 ? '+' : ''}{movement.quantityDelta}{movement.damagedQuantity !== undefined && <small>{movement.damagedQuantity} damaged</small>}{movement.type === 'adjustment' && <small>{movement.countedQuantity === undefined ? 'Adjustment' : <>Physical count: {movement.countedQuantity}</>}</small>}{movement.type === 'transfer_out' && <small>Transfer out</small>}{movement.type === 'transfer_in' && <small>Transfer in</small>}</TableCell>
      <TableCell label="Balance">{movement.balanceAfter}</TableCell>
      <TableCell label="Source">{movement.saleId ? <a href={`/app/sales/${movement.saleId}`}>{movement.sourceRef}</a> :
        movement.sourceType === 'stockReceipt' && canReadReceipts ? <a href={`/app/receipts/${movement.sourceId}`}>{movement.sourceRef}</a> : movement.sourceRef}{movement.note && <small>{movement.note}</small>}</TableCell>
      <TableCell label="By">{movement.actorName}</TableCell>
    </tr>)}
  </tbody></TableFrame>
}

export function MovementsPage({ locationId, canReceive, showTransfers }: { locationId: string; canReceive: boolean; showTransfers: boolean }) {
  const current = new URLSearchParams(window.location.search)
  const skuId = current.get('skuId') ?? ''
  const [type, setType] = useState('')
  const [submitted, setSubmitted] = useState('')
  const params = new URLSearchParams()
  if (skuId) params.set('skuId', skuId)
  if (submitted) params.set('type', submitted)
  const remote = useWorkspacePage<{ movements: Movement[] }>(withLocation(`/movements${params.size ? `?${params}` : ''}`, locationId))
  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSubmitted(type)
  }
  return (
    <FeaturePage intro="Every stock change is recorded with its source and actor.">
      <form className="operation-filters" onSubmit={filter}>
        <div className="field"><label htmlFor="movement-type">Movement type</label><select id="movement-type" value={type} onChange={(event) => setType(event.target.value)}><option value="">All movements</option><option value="opening_stock">Opening stock</option><option value="receipt">Stock receipt</option><option value="sale">Sale</option><option value="return">Sellable return</option><option value="damaged_return">Damaged return</option><option value="adjustment">Stock adjustment</option>{showTransfers && <><option value="transfer_out">Transfer out</option><option value="transfer_in">Transfer in</option></>}</select></div>
        <button className="button" type="submit">Apply filter</button>
      </form>
      <ErrorNotice message={remote.error} retry={remote.refresh} />
      <WorkspacePagination navigation={remote.pagination} items="movements" />
      {remote.loading ? <LoadingNotice /> : remote.error ? null : <MovementTable movements={remote.data?.movements ?? []} canReadReceipts={canReceive} />}
    </FeaturePage>
  )
}