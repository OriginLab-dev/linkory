import { invoicePath } from './workspace-routes'
import { WorkspacePagination } from './WorkspacePagination'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { AuthRequestError, useWorkspacePage, useWorkspaceQuery, workspaceMutation, workspaceRequest } from './auth'
import type { Workspace } from './auth'
import { checkoutError, formatMoney, formatSaleDate, paymentNames, stableRequest, statusNames } from './sales-client'
import type { Invoice, PersonalSalesToday, SaleStatus, SaleSummary } from './sales-client'
import { SaleDialog, SaleTotals, SalesLoad } from './SalesUI'
import { notifySuccess } from './toast'
import { AccessDenied } from './WorkerOverview'
import './Sales.css'

function rows(data: Record<string, string>) {
  return Object.entries(data).filter(([, value]) => value)
}

function SaleTable({ headings, children }: { headings: string[]; children: ReactNode }) {
  return (
    <table className="sale-table" role="table">
      <thead role="rowgroup"><tr role="row">{headings.map((heading) => <th key={heading} role="columnheader" scope="col">{heading}</th>)}</tr></thead>
      <tbody role="rowgroup">{children}</tbody>
    </table>
  )
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return <td role="cell"><span className="sale-cell-label" aria-hidden="true">{label}</span><div>{children}</div></td>
}

function SaleBadge({ status }: { status: SaleStatus }) {
  return <span className={`stock-badge ${status === 'none' ? 'in_stock' : status === 'partial' ? 'low' : 'out'}`}>{statusNames[status]}</span>
}

function SalesHistory({ session, locationId }: { session: Workspace; locationId: string }) {
  const [filters, setFilters] = useState({ q: '', from: '', to: '', payment: '', status: '' })
  const [submitted, setSubmitted] = useState(filters)
  const params = new URLSearchParams(rows(submitted))
  if (locationId) params.set('locationId', locationId)
  const owner = session.membership.role === 'owner'
  if (!owner) params.set('summary', 'true')
  const remote = useWorkspacePage<{ sales: SaleSummary[]; today?: PersonalSalesToday }>(`/sales?${params}`)
  const today = remote.data?.today
  const showLocation = owner || session.shop.locationCount > 1
  const amountLabel = owner ? 'Total' : 'Recorded amount'

  return (
    <section className="sale-page" aria-label={owner ? 'Sales history' : 'My sales'}>
      {today && <dl className="staff-quick-actions staff-sales-summary" aria-label="My sales today">
        <div className="workspace-card"><dt>My sales today</dt><dd>{formatMoney(today.amountMinor, today.currency)}</dd></div>
        <div className="workspace-card"><dt>My invoices today</dt><dd>{today.invoices}</dd></div>
        {(['cash', 'upi', 'card'] as const).filter((method) => method !== 'card' || today.byPayment.card !== undefined).map((method) =>
          <div className="workspace-card" key={method}><dt>{paymentNames[method]} recorded</dt><dd>{formatMoney(today.byPayment[method] ?? 0, today.currency)}</dd></div>)}
      </dl>}
      <form className="operation-filters" onSubmit={(event) => { event.preventDefault(); setSubmitted(filters) }}>
        <div className="field"><label htmlFor="sale-search">Invoice number</label><input id="sale-search" type="search" value={filters.q} maxLength={80} onChange={(event) => setFilters({ ...filters, q: event.target.value })} /></div>
        <div className="field"><label htmlFor="sale-from">From</label><input id="sale-from" type="date" value={filters.from} max={filters.to || undefined} onChange={(event) => setFilters({ ...filters, from: event.target.value })} /></div>
        <div className="field"><label htmlFor="sale-to">To</label><input id="sale-to" type="date" value={filters.to} min={filters.from || undefined} onChange={(event) => setFilters({ ...filters, to: event.target.value })} /></div>
        <div className="field"><label htmlFor="sale-method">Payment</label><select id="sale-method" value={filters.payment} onChange={(event) => setFilters({ ...filters, payment: event.target.value })}>
          <option value="">All methods</option>{Object.entries(paymentNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></div>
        <div className="field"><label htmlFor="sale-status">Status</label><select id="sale-status" value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
          <option value="">All statuses</option>{Object.entries(statusNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></div>
        <button className="button" type="submit">Apply filters</button>
      </form>
      <SalesLoad loading={remote.loading} error={remote.error} retry={remote.refresh} />
      {remote.data && !remote.data.sales.length && <p className="operation-notice">No sales match these filters.</p>}
      <WorkspacePagination navigation={remote.pagination} items="sales" />
      {!!remote.data?.sales.length && <SaleTable headings={['Invoice', 'Date', ...(showLocation ? ['Location'] : []), ...(owner ? ['Cashier'] : []), 'Payment', amountLabel, 'Status']}>
        {remote.data.sales.map((sale) => <tr key={sale._id} role="row">
          <Cell label="Invoice"><a href={`/app/sales/${sale._id}`}>{sale.invoiceNumber}</a></Cell>
          <Cell label="Date">{formatSaleDate(sale.createdAt, sale.timeZone)}</Cell>
          {showLocation && <Cell label="Location">{sale.locationName}</Cell>}
          {owner && <Cell label="Cashier">{sale.cashierName}</Cell>}<Cell label="Payment">{paymentNames[sale.paymentMethod]}</Cell>
          <Cell label={amountLabel}>{formatMoney(sale.totalMinor, sale.currency)}</Cell><Cell label="Status"><SaleBadge status={sale.returnStatus} /></Cell>
        </tr>)}
      </SaleTable>}
    </section>
  )
}

type ReturnLine = { key: number; skuId: string; quantity: string; condition: 'sellable' | 'damaged'; reason: string }

function returnQuantity(value: string) {
  return Math.round(Number(value) * 1000)
}

function refundEstimate(sale: Invoice, lines: ReturnLine[]) {
  const counts = new Map(sale.items.map((item) => [item.skuId, returnQuantity(String(item.returnedQuantity))]))
  let total = 0
  for (const line of lines) {
    const item = sale.items.find((item) => item.skuId === line.skuId)
    const before = counts.get(line.skuId) ?? 0
    const amount = returnQuantity(line.quantity)
    const after = before + amount
    if (!item || !Number.isSafeInteger(amount) || amount <= 0 || amount / 1000 !== Number(line.quantity) || after > item.quantityMilli) return undefined
    const proportional = (value: number) => Number((BigInt(item.lineTotalMinor) * BigInt(value) * 2n + BigInt(item.quantityMilli)) / (2n * BigInt(item.quantityMilli)))
    total += proportional(after) - proportional(before)
    counts.set(line.skuId, after)
  }
  return total
}

function ReturnDialog({ sale, onClose, onUpdate, onSaved }: { sale: Invoice; onClose: () => void; onUpdate: (sale: Invoice) => void; onSaved: () => void }) {
  const [lines, setLines] = useState<ReturnLine[]>([{ key: 0, skuId: sale.items.find((item) => item.remainingQuantity > 0)?.skuId ?? '', quantity: '', condition: 'sellable', reason: '' }])
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const lock = useRef(false)
  const request = useRef<{ key: string; id: string } | undefined>(undefined)
  const nextKey = useRef(1)
  const estimate = refundEstimate(sale, lines)
  const duplicate = new Set(lines.map(({ skuId, condition }) => `${skuId}:${condition}`)).size !== lines.length
  const update = (key: number, changes: Partial<ReturnLine>) => {
    setError('')
    setLines((current) => current.map((line) => line.key === key ? { ...line, ...changes } : line))
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current || estimate === undefined || duplicate) return
    const payload = { items: lines.map(({ skuId, quantity, condition, reason }) => ({ skuId, quantity: Number(quantity), condition, reason })) }
    request.current = stableRequest(request.current, payload)
    const requestId = request.current.id
    lock.current = true
    setPending(true)
    setError('')
    void workspaceMutation<Invoice>(`/sales/${sale._id}/returns`, 'POST', { ...payload, requestId }).then((invoice) => {
      onUpdate(invoice)
      notifySuccess('Refund recorded.')
      onSaved()
    }).catch(async (failure: unknown) => {
      setError(checkoutError(failure, 'Could not record the refund.'))
      if (failure instanceof AuthRequestError && failure.code === 'RETURN_QUANTITY_CHANGED') {
        try { onUpdate(await workspaceRequest<Invoice>(`/sales/${sale._id}`)) } catch { /* Keep the existing return form and explain the conflict. */ }
      }
    }).finally(() => {
      lock.current = false
      setPending(false)
    })
  }

  return (
    <SaleDialog id="return-title" title="Return items" onClose={() => { if (!lock.current) onClose() }}>
      <p>{sale.invoiceNumber} · Refund to the original {paymentNames[sale.paymentMethod]} payment</p>
      <form className="sale-dialog-form" onSubmit={submit}>
        <fieldset className="form-fields" disabled={pending}>
          <div className="sale-return-lines">
            {lines.map((line, index) => {
              const selected = sale.items.find((item) => item.skuId === line.skuId)
              return (
                <fieldset className="operation-sku-card" key={line.key}>
                  <legend>Return item {index + 1}</legend>
                  <div className="sale-form-grid">
                    <div className="field"><label htmlFor={`return-sku-${line.key}`}>Invoice item</label><select id={`return-sku-${line.key}`} data-initial-focus={index === 0 ? '' : undefined} value={line.skuId} required onChange={(event) => update(line.key, { skuId: event.target.value })}>
                      <option value="">Choose an item</option>{sale.items.filter((item) => item.remainingQuantity > 0 || item.skuId === line.skuId).map((item) => (
                        <option key={item.skuId} value={item.skuId}>{item.productName} · {item.skuCode} · {item.remainingQuantity} returnable</option>
                      ))}
                    </select></div>
                    <div className="field"><label htmlFor={`return-qty-${line.key}`}>Quantity</label><input id={`return-qty-${line.key}`} type="number" min="0.001" max={selected?.remainingQuantity} step="0.001" required value={line.quantity} onChange={(event) => update(line.key, { quantity: event.target.value })} /></div>
                    <div className="field"><label htmlFor={`return-condition-${line.key}`}>Condition</label><select id={`return-condition-${line.key}`} value={line.condition} onChange={(event) => update(line.key, { condition: event.target.value as ReturnLine['condition'] })}>
                      <option value="sellable">Sellable · return to stock</option><option value="damaged">Damaged or unsellable</option>
                    </select></div>
                    <div className="field"><label htmlFor={`return-reason-${line.key}`}>Reason</label><input id={`return-reason-${line.key}`} required maxLength={300} value={line.reason} onChange={(event) => update(line.key, { reason: event.target.value })} /></div>
                  </div>
                  {lines.length > 1 && <button className="button remove" type="button" aria-label={`Remove return item ${index + 1}`} onClick={() => setLines((current) => current.filter((entry) => entry.key !== line.key))}>Remove item</button>}
                </fieldset>
              )
            })}
          </div>
          <button className="button add sale-return-add" type="button" disabled={lines.length >= 200} onClick={() => {
            const key = nextKey.current++
            setLines((current) => [...current, { key, skuId: '', quantity: '', condition: 'sellable', reason: '' }])
            requestAnimationFrame(() => document.getElementById(`return-sku-${key}`)?.focus())
          }}>+ Add return item</button>
          <p className="sale-due">Refund estimate · {estimate === undefined ? '—' : formatMoney(estimate, sale.business.currency)}</p>
          {duplicate && <p className="form-status" role="alert">Combine quantities for the same item and condition.</p>}
          {!duplicate && estimate === undefined && lines.every((line) => line.quantity && line.skuId) && <p className="form-status" role="alert">Check the remaining returnable quantities.</p>}
          {error && <p className="form-status" role="alert">{error}</p>}
          <div className="actions sale-actions"><button className="button" type="button" onClick={onClose}>Cancel</button>
            <button className="button primary" type="submit" disabled={estimate === undefined || duplicate}>{pending ? 'Recording refund…' : 'Record refund'}</button></div>
        </fieldset>
      </form>
    </SaleDialog>
  )
}

function InvoiceDetail({ initial, canReturn }: { initial: Invoice; canReturn: boolean }) {
  const [sale, setSale] = useState(initial)
  const [returning, setReturning] = useState(false)
  const { currency, timeZone } = sale.business
  const costVisible = sale.items.some((item) => item.costPriceMinor !== undefined)
  const labels = ['Product', 'Quantity', 'Unit price', ...(costVisible ? ['Unit cost'] : []), 'Discount', 'Tax', 'Line total', 'Returnable']
  return (
    <section className="sale-page" aria-labelledby="invoice-title">
      <a href="/app/sales" className="sale-back">← Back to sales</a>
      <div className="operation-heading">
        <div><h2 id="invoice-title">Invoice {sale.invoiceNumber}</h2><p>{sale.locationName} · {formatSaleDate(sale.createdAt, timeZone)}</p></div>
        <div className="actions sale-actions">
          <a className="button" href={`/app/sales/${sale._id}/receipt?print=1`}>Print receipt</a>
          {canReturn && sale.returnStatus !== 'full' && <button className="button sale-hold" type="button" onClick={() => setReturning(true)}>Return items</button>}
        </div>
      </div>
      <div className="sale-invoice-grid">
        <section className="workspace-card" aria-labelledby="invoice-items-title">
          <h2 id="invoice-items-title">Invoice items</h2>
          <SaleTable headings={labels}>
            {sale.items.map((item) => <tr key={item.skuId} role="row">
              <Cell label="Product"><strong>{item.productName}</strong><p>{item.skuCode}{item.variantLabel ? ` · ${item.variantLabel}` : ''}</p>{item.hsn && <small>HSN {item.hsn}</small>}</Cell>
              <Cell label="Quantity">{item.quantity} {item.unit}</Cell>
              <Cell label="Unit price">{formatMoney(item.unitPriceMinor, currency)}</Cell>
              {costVisible && <Cell label="Unit cost">{item.costPriceMinor === undefined ? '—' : formatMoney(item.costPriceMinor, currency)}</Cell>}
              <Cell label="Discount">{formatMoney(item.discountMinor, currency)}</Cell><Cell label="Tax">{formatMoney(item.taxMinor, currency)}{item.taxRateBps !== undefined && <small>{item.taxRateBps / 100}%</small>}</Cell>
              <Cell label="Line total">{formatMoney(item.lineTotalMinor, currency)}</Cell><Cell label="Returnable">{item.remainingQuantity}</Cell>
            </tr>)}
          </SaleTable>
        </section>
        <section className="workspace-card" aria-labelledby="payment-summary-title">
          <h2 id="payment-summary-title">Payment summary</h2>
          <dl className="shop-profile">
            <div><dt>Status</dt><dd><SaleBadge status={sale.returnStatus} /></dd></div>
            <div><dt>Method</dt><dd>{paymentNames[sale.paymentMethod]}</dd></div>
            <div><dt>Cashier</dt><dd>{sale.cashierName}</dd></div>
            {sale.customerName && <div><dt>Customer</dt><dd>{sale.customerName}</dd></div>}
            {sale.note && <div><dt>Note</dt><dd>{sale.note}</dd></div>}
          </dl>
          <SaleTotals currency={currency} totals={sale} />
          {sale.returns.length > 0 && <dl className="sale-totals">
            <div><dt>Refunded</dt><dd>{formatMoney(sale.refundedMinor, currency)}</dd></div>
            <div><dt>Net paid</dt><dd>{formatMoney(sale.totalMinor - sale.refundedMinor, currency)}</dd></div>
          </dl>}
        </section>
      </div>
      <section className="workspace-card" aria-labelledby="return-history-title">
        <h2 id="return-history-title">Return history</h2>
        {!sale.returns.length ? <p>No returns have been recorded.</p> : <ul className="sale-held-list">{sale.returns.map((entry) => (
          <li key={entry._id}>
            <strong>{formatMoney(entry.refundTotalMinor, currency)} refunded</strong>
            <p>{formatSaleDate(entry.createdAt, timeZone)} · {entry.actorName}</p>
            <ul>{entry.items.map((item) => <li key={`${item.skuId}:${item.condition}`}>
              {sale.items.find((line) => line.skuId === item.skuId)?.productName} · {item.quantity} · {item.condition === 'sellable' ? 'Restocked' : 'Damaged or unsellable'} · {item.reason}
            </li>)}</ul>
          </li>
        ))}</ul>}
      </section>
      {returning && <ReturnDialog sale={sale} onClose={() => setReturning(false)} onUpdate={setSale} onSaved={() => setReturning(false)} />}
    </section>
  )
}

function PrintableReceipt({ sale }: { sale: Invoice }) {
  const { business } = sale
  const printed = useRef(false)
  useEffect(() => {
    if (printed.current || new URLSearchParams(window.location.search).get('print') !== '1') return
    const frame = requestAnimationFrame(() => {
      printed.current = true
      window.print()
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  return (
    <article className="sale-receipt" aria-labelledby="receipt-title">
      <div className="actions sale-actions receipt-controls"><a className="button" href={`/app/sales/${sale._id}`}>Back to invoice</a><button className="button primary" type="button" onClick={() => window.print()}>Print receipt</button></div>
      <header className="sale-receipt-header">
        <h2 id="receipt-title">{business.businessName}</h2>
        {business.displayName !== business.businessName && <p>{business.displayName}</p>}
        {business.address && <p>{business.address}</p>}
        {business.gstin && <p>GSTIN {business.gstin}</p>}
      </header>
      <dl className="sale-totals">
        <div><dt>Invoice</dt><dd>{sale.invoiceNumber}</dd></div>
        <div><dt>Date</dt><dd>{formatSaleDate(sale.createdAt, business.timeZone)}</dd></div>
        <div><dt>Payment</dt><dd>{paymentNames[sale.paymentMethod]}</dd></div>
        {sale.customerName && <div><dt>Customer</dt><dd>{sale.customerName}</dd></div>}
      </dl>
      <table className="sale-print-table">
        <thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Amount</th></tr></thead>
        <tbody>{sale.items.map((item) => <tr key={item.skuId}>
          <td>{item.productName}{item.variantLabel && <small>{item.variantLabel}</small>}{item.hsn && <small>HSN {item.hsn}</small>}</td><td>{item.quantity}</td><td>{formatMoney(item.lineTotalMinor, business.currency)}</td>
        </tr>)}</tbody>
      </table>
      <SaleTotals currency={business.currency} totals={sale} />
      {sale.refundedMinor > 0 && <p>Refunds recorded · {formatMoney(sale.refundedMinor, business.currency)}</p>}
      {business.receiptFooter && <p className="sale-receipt-footer">{business.receiptFooter}</p>}
    </article>
  )
}

export default function Sales({ path, session, locationId }: { path: string; session: Workspace; locationId: string }) {
  const match = invoicePath.exec(path)
  const remote = useWorkspaceQuery<Invoice>(match ? `/sales/${match[1]}` : null)
  if (path === '/app/sales') return <SalesHistory session={session} locationId={locationId} />
  if (!match) return <p className="operation-notice">This invoice is not available.</p>
  if (remote.status === 403) return <AccessDenied backTo="/app/sales" />
  if (!remote.data) return <SalesLoad loading={remote.loading} error={remote.error} retry={remote.refresh} />
  return match[2] ? <PrintableReceipt sale={remote.data} /> : <InvoiceDetail initial={remote.data} canReturn={session.membership.permissions.returns === true} />
}
