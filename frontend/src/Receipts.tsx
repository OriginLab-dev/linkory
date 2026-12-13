import { WorkspacePagination } from './WorkspacePagination'
import { useWorkspacePage } from './auth'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { workspaceMutation, workspaceRequest } from './auth'
import { navigateWithSuccess } from './toast'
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
type Supplier = {
  _id: string
  name: string
  contactName?: string
  phone?: string
  email?: string
  category?: string
  address?: string
  gstin?: string
  notes?: string
  isArchived: boolean
}
type ReceiptItem = {
  skuId: string
  skuCode: string
  productName: string
  variantLabel?: string
  quantity: number
  unitCostMinor?: number
}
type Receipt = {
  _id: string
  receiptNumber: string
  supplierId: string
  supplierName: string
  supplierReference?: string
  receivedAt: string
  notes?: string
  items: ReceiptItem[]
  totalQuantity: number
  totalCostMinor?: number
  actorUserId: string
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

function useRemote<T>(route: string | null) {
  const [version, setVersion] = useState(0)
  const [snapshot, setSnapshot] = useState<{ key: string; data: T | null; error: string } | null>(null)
  const key = route === null ? '' : `${route}\u0000${version}`

  useEffect(() => {
    if (route === null) return
    let active = true
    workspaceRequest<T>(route).then((result) => {
      if (active) setSnapshot({ key, data: result, error: '' })
    }).catch((failure: unknown) => {
      if (active) setSnapshot({
        key,
        data: null,
        error: failure instanceof Error ? failure.message : 'Could not load this page.',
      })
    })
    return () => { active = false }
  }, [route, version, key])

  if (route === null) {
    return {
      data: null,
      loading: false,
      error: '',
      refresh: () => setVersion((currentVersion) => currentVersion + 1),
    }
  }
  const current = snapshot?.key === key ? snapshot : null
  return {
    data: current?.data ?? null,
    loading: current === null,
    error: current?.error ?? '',
    refresh: () => setVersion((currentVersion) => currentVersion + 1),
  }
}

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

function money(minor: number | undefined) {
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

function localDateValue() {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function TableFrame({ children }: { children: ReactNode }) {
  return <div className="operation-table-scroll"><table className="operation-table" role="table">{children}</table></div>
}

function TableCell({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <td role="cell" className={className}><span className="operation-cell-label" aria-hidden="true">{label}</span><div>{children}</div></td>
}

export function ReceiptList({ canSeeCosts, locationId }: { canSeeCosts: boolean; locationId: string }) {
  const remote = useWorkspacePage<{ receipts: Receipt[] }>(withLocation('/receipts', locationId))
  return (
    <FeaturePage intro="Posted supplier deliveries and their stock movements." actions={<a className="button add" href="/app/receipts/new">+ Receive stock</a>}>
      <ErrorNotice message={remote.error} retry={remote.refresh} />
      <WorkspacePagination navigation={remote.pagination} items="receipts" />
      {remote.loading ? <LoadingNotice /> : remote.error ? null : remote.data?.receipts.length ? (
        <TableFrame><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Receipt</th><th scope="col" role="columnheader">Supplier</th><th scope="col" role="columnheader">Date</th><th scope="col" role="columnheader">Items</th><th scope="col" role="columnheader">Total units</th>{canSeeCosts && <th scope="col" role="columnheader">Total cost</th>}</tr></thead><tbody role="rowgroup">
          {remote.data.receipts.map((receipt) => <tr role="row" key={receipt._id}>
            <TableCell label="Receipt"><a href={`/app/receipts/${receipt._id}`}>{receipt.receiptNumber}</a></TableCell><TableCell label="Supplier">{receipt.supplierName}</TableCell><TableCell label="Date">{dateLabel(receipt.receivedAt)}</TableCell><TableCell label="Items">{receipt.items.length}</TableCell><TableCell label="Total units">{receipt.totalQuantity}</TableCell>{canSeeCosts && <TableCell label="Total cost">{receipt.totalCostMinor === undefined ? '—' : money(receipt.totalCostMinor)}</TableCell>}
          </tr>)}
        </tbody></TableFrame>
      ) : <EmptyNotice>No supplier deliveries yet.</EmptyNotice>}
    </FeaturePage>
  )
}

type ReceiptLineForm = { key: number; skuId: string; skuLabel?: string; quantity: string; unitCost: string }

export function ReceiptForm({ canManage, canSeeCosts, locationId }: { canManage: boolean; canSeeCosts: boolean; locationId: string }) {
  const [supplierSearch, setSupplierSearch] = useState({ query: '', applied: '' })
  const [skuSearch, setSkuSearch] = useState({ query: '', applied: '' })
  const [selectedSupplier, setSelectedSupplier] = useState({ id: '', label: '' })
  const suppliers = useWorkspacePage<{ suppliers: Supplier[] }>(`/suppliers?${new URLSearchParams({ q: supplierSearch.applied })}`)
  const stock = useWorkspacePage<{ stock: Sku[]; location: Location }>(withLocation(`/stock?${new URLSearchParams({ q: skuSearch.applied })}`, locationId))
  const action = useAction()
  const nextLineKey = useRef(1)
  const [lines, setLines] = useState<ReceiptLineForm[]>([{ key: 0, skuId: '', quantity: '', unitCost: '' }])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const body = {
      supplierId: values.get('supplierId'),
      locationId,
      supplierReference: values.get('supplierReference'),
      receivedAt: values.get('receivedAt'),
      notes: values.get('notes'),
      items: lines.map((line) => ({
        skuId: line.skuId, quantity: Number(line.quantity),
        ...(canSeeCosts && line.unitCost !== '' && { unitCostMinor: Math.round(Number(line.unitCost) * 100) }),
      })),
    }
    await action.run(async () => {
      const { receipt } = await workspaceMutation<{ receipt: Receipt }>('/receipts', 'POST', body)
      navigateWithSuccess(`/app/receipts/${receipt._id}`, 'Stock receipt posted.')
    })
  }
  const items = stock.data?.stock ?? []
  const supplierOptions = suppliers.data?.suppliers ?? []
  return (
    <FeaturePage title="Receive stock" intro="Post a delivery to update on-hand quantities and record its movement history.">
        <form className="operation-form" onSubmit={submit} aria-busy={action.pending}>
          {stock.data && <p className="operation-hint">Receiving at <strong>{stock.data.location.name}</strong></p>}
          <div className="operation-filters">
            <div className="field">
              <label htmlFor="receipt-supplier-search">Find a supplier</label>
              <input id="receipt-supplier-search" value={supplierSearch.query} maxLength={120} onChange={(event) => setSupplierSearch({ ...supplierSearch, query: event.target.value })} onKeyDown={(event) => {
                if (event.key === 'Enter') { event.preventDefault(); setSupplierSearch({ ...supplierSearch, applied: supplierSearch.query.trim() }) }
              }} />
            </div>
            <button className="button" type="button" onClick={() => setSupplierSearch({ ...supplierSearch, applied: supplierSearch.query.trim() })}>Search suppliers</button>
          </div>
          <ErrorNotice message={suppliers.error} retry={suppliers.refresh} />
          {suppliers.loading && <LoadingNotice />}
          <WorkspacePagination navigation={suppliers.pagination} items="suppliers" />
          <div className="operation-form-grid">
            <div className="field"><label htmlFor="receipt-supplier">Supplier</label><select id="receipt-supplier" name="supplierId" required value={selectedSupplier.id} onChange={(event) => setSelectedSupplier({ id: event.target.value, label: event.target.selectedOptions[0]?.text ?? '' })}>
              <option value="" disabled>Select a supplier</option>
              {selectedSupplier.id && !supplierOptions.some(({ _id }) => _id === selectedSupplier.id) && <option value={selectedSupplier.id}>{selectedSupplier.label}</option>}
              {supplierOptions.map((supplier) => <option value={supplier._id} key={supplier._id}>{supplier.name}</option>)}
            </select>{suppliers.data && !supplierOptions.length && <small>{supplierSearch.applied ? 'No suppliers match this search.' :
              canManage ? <><a href="/app/suppliers/new">Add a supplier</a> first.</> : 'Ask your shop owner to add a supplier.'}</small>}</div>
            <div className="field"><label htmlFor="receipt-date">Delivery date</label><input id="receipt-date" name="receivedAt" type="date" defaultValue={localDateValue()} required /></div>
            <div className="field"><label htmlFor="receipt-reference">Supplier reference</label><input id="receipt-reference" name="supplierReference" maxLength={120} /></div>
            <div className="field"><label htmlFor="receipt-notes">Notes</label><input id="receipt-notes" name="notes" maxLength={1000} /></div>
          </div>
          <h3 className="operation-subheading">Delivery items</h3>
          <div className="operation-filters">
            <div className="field">
              <label htmlFor="receipt-item-search">Find a product or SKU</label>
              <input id="receipt-item-search" value={skuSearch.query} maxLength={120} onChange={(event) => setSkuSearch({ ...skuSearch, query: event.target.value })} onKeyDown={(event) => {
                if (event.key === 'Enter') { event.preventDefault(); setSkuSearch({ ...skuSearch, applied: skuSearch.query.trim() }) }
              }} placeholder="Name, SKU, or barcode" />
            </div>
            <button className="button" type="button" onClick={() => setSkuSearch({ ...skuSearch, applied: skuSearch.query.trim() })}>Search items</button>
          </div>
          <ErrorNotice message={stock.error} retry={stock.refresh} />
          {stock.loading && <LoadingNotice />}
          <WorkspacePagination navigation={stock.pagination} items="SKUs" />
          {stock.data && !items.length && <EmptyNotice>{skuSearch.applied ? 'No SKUs match this search.' : 'Add an active product before receiving stock.'}</EmptyNotice>}
          <div className="operation-sku-list">{lines.map((line, index) => {
            const parsedQuantity = Number(line.quantity)
            const parsedUnitCost = line.unitCost === '' ? NaN : Number(line.unitCost)
            const lineTotalMinor = Number.isFinite(parsedQuantity) && parsedQuantity > 0 && Number.isFinite(parsedUnitCost) && parsedUnitCost >= 0
              ? Math.round(parsedQuantity * Math.round(parsedUnitCost * 100))
              : undefined
            return (
              <fieldset className="operation-sku-card" key={line.key}>
                <legend>Item {index + 1}</legend>
                <div className="operation-form-grid">
                  <div className="field"><label htmlFor={`receipt-sku-${line.key}`}>SKU</label><select id={`receipt-sku-${line.key}`} required value={line.skuId} onChange={(event) => {
                    const skuId = event.target.value
                    const skuLabel = event.target.selectedOptions[0]?.text
                    setLines((current) => current.map((item) => item.key === line.key ? { ...item, skuId, skuLabel } : item))
                  }}><option value="" disabled>Select an item</option>
                    {line.skuId && !items.some(({ _id }) => _id === line.skuId) && <option value={line.skuId}>{line.skuLabel}</option>}
                    {items.map((sku) => <option value={sku._id} key={sku._id} disabled={lines.some((other) => other.key !== line.key && other.skuId === sku._id)}>{sku.productName} · {sku.skuCode}{sku.variantLabel ? ` · ${sku.variantLabel}` : ''}</option>)}
                  </select></div>
                  <div className="field"><label htmlFor={`receipt-quantity-${line.key}`}>Quantity</label><input id={`receipt-quantity-${line.key}`} type="number" min="0.001" step="0.001" required value={line.quantity} onChange={(event) => setLines((current) => current.map((item, at) => at === index ? { ...item, quantity: event.target.value } : item))} /></div>
                  {canSeeCosts && <div className="field"><label htmlFor={`receipt-cost-${line.key}`}>Unit cost (₹)</label><input id={`receipt-cost-${line.key}`} type="number" min="0" step="0.01" value={line.unitCost} onChange={(event) => setLines((current) => current.map((item, at) => at === index ? { ...item, unitCost: event.target.value } : item))} /></div>}
                </div>
                <div className="operation-line-footer">
                  {canSeeCosts && <span className="operation-line-total">{lineTotalMinor === undefined ? 'Line total: —' : `Line total: ${money(lineTotalMinor)}`}</span>}
                  {lines.length > 1 && <button className="button remove" type="button" aria-label={`Remove item ${index + 1}`} disabled={action.pending} onClick={() => {
                    const next = lines[index + 1] ?? lines[index - 1]
                    setLines((current) => current.filter(({ key }) => key !== line.key))
                    if (next) requestAnimationFrame(() => document.getElementById(`receipt-sku-${next.key}`)?.focus())
                  }}>Remove item</button>}
                </div>
              </fieldset>
            )
          })}</div>
          <div className="operation-receipt-summary">
            <span>Total units: {Math.round(lines.reduce((total, line) => total + (Number.isFinite(Number(line.quantity)) && Number(line.quantity) > 0 ? Number(line.quantity) : 0), 0) * 1000) / 1000}</span>
            {canSeeCosts && (
              <span>
                Total cost:{' '}
                {lines.every((line) => line.unitCost !== '' && Number.isFinite(Number(line.unitCost)) && Number(line.unitCost) >= 0 && Number.isFinite(Number(line.quantity)) && Number(line.quantity) > 0)
                  ? money(lines.reduce((total, line) => total + Math.round(Number(line.quantity) * Math.round(Number(line.unitCost) * 100)), 0))
                  : '—'}
              </span>
            )}
          </div>
          <button className="button add" type="button" onClick={() => {
            const key = nextLineKey.current++
            setLines((current) => [...current, { key, skuId: '', quantity: '', unitCost: '' }])
            requestAnimationFrame(() => document.getElementById(`receipt-sku-${key}`)?.focus())
          }} disabled={action.pending || lines.length >= 100}>+ Add another item</button>
          <ErrorNotice message={action.error} />
          <div className="actions operation-form-actions"><a className="button" href="/app/receipts">Cancel</a><button className="button add" type="submit" disabled={action.pending || !stock.data}>{action.pending ? 'Posting receipt…' : 'Post receipt'}</button></div>
        </form>
    </FeaturePage>
  )
}

export function ReceiptDetail({ receiptId, canSeeCosts }: { receiptId: string; canSeeCosts: boolean }) {
  const remote = useRemote<{ receipt: Receipt; movements: Movement[] }>(`/receipts/${encodeURIComponent(receiptId)}`)
  const receipt = remote.data?.receipt
  return (
    <FeaturePage title={receipt?.receiptNumber ?? 'Stock receipt'} intro={receipt ? `${receipt.supplierName} · ${dateLabel(receipt.receivedAt)}` : undefined}>
      <ErrorNotice message={remote.error} retry={remote.refresh} />
      {remote.loading ? <LoadingNotice /> : receipt && remote.data ? <>
        <dl className="operation-summary">
          <div><dt>Supplier</dt><dd><a href={`/app/suppliers/${receipt.supplierId}`}>{receipt.supplierName}</a></dd></div>
          <div><dt>Supplier reference</dt><dd>{receipt.supplierReference || '—'}</dd></div>
          <div><dt>Total units</dt><dd>{receipt.totalQuantity}</dd></div>
          {canSeeCosts && <div><dt>Total cost</dt><dd>{receipt.totalCostMinor === undefined ? '—' : money(receipt.totalCostMinor)}</dd></div>}
          {receipt.notes && <div><dt>Notes</dt><dd>{receipt.notes}</dd></div>}
        </dl>
        <h3 className="operation-subheading">Received items</h3>
        <TableFrame><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Product</th><th scope="col" role="columnheader">SKU</th><th scope="col" role="columnheader">Quantity</th>{canSeeCosts && <th scope="col" role="columnheader">Unit cost</th>}</tr></thead><tbody role="rowgroup">
          {receipt.items.map((item) => <tr role="row" key={item.skuId}><TableCell label="Product">{item.productName}</TableCell><TableCell label="SKU">{item.skuCode}{item.variantLabel && <small>{item.variantLabel}</small>}</TableCell><TableCell label="Quantity">{item.quantity}</TableCell>{canSeeCosts && <TableCell label="Unit cost">{item.unitCostMinor === undefined ? '—' : money(item.unitCostMinor)}</TableCell>}</tr>)}
        </tbody></TableFrame>
        <h3 className="operation-subheading">Related movements</h3><MovementTable movements={remote.data.movements} />
      </> : null}
    </FeaturePage>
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