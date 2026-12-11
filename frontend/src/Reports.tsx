import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useWorkspaceQuery } from './auth'
import type { Workspace } from './auth'
import { exportReportsCSV, formatMoney, formatSaleDate, reportCsvName, reportCsvUrl, reportPath } from './sales-client'
import type { ReportData, ReconciliationData } from './sales-client'
import { SalesLoad } from './SalesUI'
import { AccessDenied } from './WorkerOverview'
import type { StockAlerts } from './WorkspaceTools'
import './Operations.css'

type Location = { id: string; name: string; isMain?: boolean }
type StockOption = { _id: string; skuCode: string; productName: string; variantLabel?: string }
type StockResponse = { stock: StockOption[] }

function dayValue(offsetDays: number) {
  const date = new Date()
  date.setDate(date.getDate() + offsetDays)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function unit(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

function signed(value: number) {
  return `${value > 0 ? '+' : ''}${unit(value)}`
}

function TableFrame({ children }: { children: ReactNode }) {
  return <div className="operation-table-scroll"><table className="operation-table" role="table">{children}</table></div>
}

function TableCell({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <td role="cell" className={className}><span className="operation-cell-label" aria-hidden="true">{label}</span><div>{children}</div></td>
}

function Kpi({ label, value, meta, tone }: { label: string; value: string | number; meta?: string; tone?: 'warn' | 'danger' }) {
  return <div className={`operation-kpi-card${tone ? ` ${tone}` : ''}`}>
    <p className="operation-kpi-label">{label}</p>
    <p className="operation-kpi-value">{value}</p>
    {meta && <p className="operation-kpi-meta">{meta}</p>}
  </div>
}

function ReportTables({ data }: { data: ReportData }) {
  const { totals, popularProducts, salesByDay, currency } = data
  return <div className="staff-stack">
    <section className="workspace-card" aria-labelledby="report-days-title">
      <h2 id="report-days-title">Sales by day</h2>
      {!salesByDay.length && <p className="operation-notice">No sales were recorded in this period.</p>}
      {salesByDay.length > 0 && <TableFrame>
        <thead role="rowgroup"><tr role="row">
          <th scope="col" role="columnheader">Date</th><th scope="col" role="columnheader">Invoices</th>
          <th scope="col" role="columnheader">Net sales</th><th scope="col" role="columnheader">Refunds</th>
          {totals.hasCostData && <th scope="col" role="columnheader">Margin</th>}
        </tr></thead>
        <tbody role="rowgroup">{salesByDay.map((day) => <tr role="row" key={day.date}>
          <TableCell label="Date">{day.date}</TableCell>
          <TableCell label="Invoices">{day.invoices}</TableCell>
          <TableCell label="Net sales">{formatMoney(day.netSalesMinor, currency)}</TableCell>
          <TableCell label="Refunds">{formatMoney(day.refundedMinor, currency)}</TableCell>
          {totals.hasCostData && <TableCell label="Margin">{formatMoney(day.grossMarginMinor ?? 0, currency)}</TableCell>}
        </tr>)}</tbody>
      </TableFrame>}
    </section>
    <section className="workspace-card" aria-labelledby="report-products-title">
      <h2 id="report-products-title">Popular products</h2>
      {!popularProducts.length && <p className="operation-notice">No products were sold in this period.</p>}
      {popularProducts.length > 0 && <TableFrame>
        <thead role="rowgroup"><tr role="row">
          <th scope="col" role="columnheader">Product</th><th scope="col" role="columnheader">SKU</th>
          <th scope="col" role="columnheader">Units sold</th><th scope="col" role="columnheader">Revenue</th>
        </tr></thead>
        <tbody role="rowgroup">{popularProducts.map((item) => <tr role="row" key={item.skuId}>
          <TableCell label="Product">{item.productName}</TableCell>
          <TableCell label="SKU">{item.skuCode}</TableCell>
          <TableCell label="Units sold">{unit(item.unitsSold)}</TableCell>
          <TableCell label="Revenue">{formatMoney(item.revenueMinor, currency)}</TableCell>
        </tr>)}</tbody>
      </TableFrame>}
    </section>
  </div>
}

export function ReportsPage({ session, locationId, locations }: {
  session: Workspace; locationId: string; locations: Location[]
}) {
  const owner = session.membership.role === 'owner'
  const permitted = session.membership.permissions.viewReports === true
  const [from, setFrom] = useState(() => dayValue(-29))
  const [to, setTo] = useState(() => dayValue(0))
  const [location, setLocation] = useState(locationId)
  const [filters, setFilters] = useState({ from: dayValue(-29), to: dayValue(0), locationId })
  const [csvPending, setCsvPending] = useState(false)
  const [csvError, setCsvError] = useState('')
  const query = useWorkspaceQuery<ReportData>(permitted ? reportPath(filters) : null)
  const alerts = useWorkspaceQuery<StockAlerts>(owner && location ? `/notifications?summary=true&locationId=${location}` : null)
  const invalidRange = from > to
  const data = query.data

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (invalidRange) return
    setFilters({ from, to, locationId: location })
  }

  if (!permitted || query.status === 403) return <AccessDenied />

  function download() {
    setCsvError('')
    setCsvPending(true)
    void exportReportsCSV({ from: filters.from, to: filters.to, locationId: filters.locationId || undefined })
      .catch((error: unknown) => setCsvError(error instanceof Error ? error.message : 'The CSV report could not be downloaded.'))
      .finally(() => setCsvPending(false))
  }

  return <section className="staff-stack" aria-label="Sales report">
    <section className="workspace-card" aria-labelledby="report-filters-title">
      <h2 id="report-filters-title">{owner ? 'Sales report' : 'My sales report'}</h2>
      <p>{owner ? 'Shop sales for the chosen period and location.' : 'Invoices you recorded for the chosen period.'}</p>
      <form className="operation-filters" onSubmit={apply}>
        <label className="field">From<input type="date" value={from} max={to} onChange={(event) => setFrom(event.target.value)} /></label>
        <label className="field">To<input type="date" value={to} min={from} onChange={(event) => setTo(event.target.value)} /></label>
        {locations.length > 1 && <label className="field">Location<select value={location} onChange={(event) => setLocation(event.target.value)}>
          {locations.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select></label>}
        <button className="button primary" type="submit" disabled={invalidRange || query.loading}>Apply filters</button>
        <button className="button" type="button" disabled={csvPending} onClick={download}>
          {csvPending ? 'Preparing CSV…' : 'Export CSV'}
        </button>
      </form>
      {invalidRange && <p className="form-status" role="alert">The end date must be on or after the start date.</p>}
      {csvError && <p className="form-status" role="alert">{csvError}</p>}
    </section>

    <SalesLoad loading={query.loading} error={query.error} retry={query.refresh} />

    {data && <>
      <section className="operation-kpis" aria-label="Report totals">
        <Kpi label="Net sales" value={formatMoney(data.totals.netSalesMinor, data.currency)} meta={`${data.totals.invoices} ${data.totals.invoices === 1 ? 'invoice' : 'invoices'}`} />
        <Kpi label="Invoices" value={data.totals.invoices} meta="Recorded in period" />
        <Kpi label="Average sale" value={formatMoney(data.totals.averageSaleMinor, data.currency)} meta="Per invoice" />
        <Kpi label="Refunds" value={formatMoney(data.totals.refundedMinor, data.currency)} meta="On these invoices" />
        {data.totals.hasCostData && data.totals.grossMarginMinor !== null && <Kpi label="Gross margin" value={formatMoney(data.totals.grossMarginMinor, data.currency)}
          meta={`Cost ${formatMoney(data.totals.costOfGoodsMinor ?? 0, data.currency)}`} />}
        {owner && alerts.data && <Kpi label="Low or out of stock" value={`${alerts.data.lowCount ?? 0} low · ${alerts.data.outCount ?? 0} out`}
          meta="At this location" tone={(alerts.data.lowCount ?? 0) + (alerts.data.outCount ?? 0) ? 'warn' : undefined} />}
      </section>
      <p className="operation-notice">
        {data.period?.from ?? data.from} to {data.period?.to ?? data.to}{data.location ? ` · ${data.location.name}` : ''}. Gross margin = recorded sales total − cost of goods sold
        (item cost × quantity sold). It is not net profit, which needs expense data Linkory does not track.
      </p>
      {!data.totals.invoices ? <p className="operation-notice">No sales in this period.</p> : <ReportTables data={data} />}
    </>}
  </section>
}

export function OwnerDashboard({ locationId, alerts }: { locationId: string; alerts?: StockAlerts }) {
  const from = dayValue(-6)
  const to = dayValue(0)
  const report = useWorkspaceQuery<ReportData>(reportPath({ from, to, locationId: locationId || undefined }))
  const data = report.data

  return <section className="staff-stack" aria-label="Shop dashboard">
    <section className="operation-kpis" aria-label="Key figures">
      <Kpi label="Net sales (7 days)" value={data ? formatMoney(data.totals.netSalesMinor, data.currency) : '—'} meta={data ? `${data.totals.invoices} invoices` : 'Loading…'} />
      <Kpi label="Average sale" value={data ? formatMoney(data.totals.invoices ? Math.round(data.totals.netSalesMinor / data.totals.invoices) : 0, data.currency) : '—'} meta="Per invoice" />
      <Kpi label="Low or out of stock" value={alerts ? `${alerts.lowCount ?? 0} low · ${alerts.outCount ?? 0} out` : '—'} meta="At this location" tone={alerts && ((alerts.lowCount ?? 0) + (alerts.outCount ?? 0)) ? 'warn' : undefined} />
      <Kpi label="Transfers to receive" value={alerts?.transferCount ?? 0} meta="Dispatched, not received" tone={alerts?.transferCount ? 'warn' : undefined} />
    </section>
    <div className="staff-columns">
      <section className="workspace-card" aria-labelledby="dashboard-products-title">
        <h2 id="dashboard-products-title">Popular products</h2>
        <SalesLoad loading={report.loading} error={report.error} retry={report.refresh} />
        {data && (data.popularProducts.length ? <ul className="staff-summary-list">{data.popularProducts.map((item) => <li key={item.skuId}>
          <div>{item.productName}<small>{item.skuCode} · {unit(item.unitsSold)} sold</small></div>
          <strong>{formatMoney(item.revenueMinor, data.currency)}</strong>
        </li>)}</ul> : <p>No sales in the last 7 days.</p>)}
      </section>
      <section className="workspace-card" aria-labelledby="dashboard-days-title">
        <h2 id="dashboard-days-title">Sales by day</h2>
        {data && (data.salesByDay.length ? <TableFrame>
          <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Date</th><th scope="col" role="columnheader">Invoices</th><th scope="col" role="columnheader">Net sales</th></tr></thead>
          <tbody role="rowgroup">{data.salesByDay.map((day) => <tr role="row" key={day.date}>
            <TableCell label="Date">{day.date}</TableCell>
            <TableCell label="Invoices">{day.invoices}</TableCell>
            <TableCell label="Net sales">{formatMoney(day.netSalesMinor, data.currency)}</TableCell>
          </tr>)}</tbody>
        </TableFrame> : <p>No sales in the last 7 days.</p>)}
      </section>
    </div>
    <section className="workspace-card" aria-labelledby="dashboard-links-title">
      <h2 id="dashboard-links-title">Reports and stock</h2>
      <div className="actions">
        <a className="button primary" href="/app/reports">Open reports</a>
        <a className="button" href={reportCsvUrl({ from, to, locationId: locationId || undefined })} download={reportCsvName(from, to)}>Export CSV</a>
        <a className="button" href="/app/reconciliation">Reconcile stock</a>
        <a className="button" href="/app/counts">Stock counts</a>
        <a className="button" href="/app/transfers">Transfers</a>
      </div>
    </section>
  </section>
}

export function ReconciliationPage({ session, locationId, locations }: {
  session: Workspace; locationId: string; locations: Location[]
}) {
  const allowed = session.membership.role === 'owner' ||
    session.membership.permissions.viewReports === true || session.membership.permissions.adjustStock === true
  const [location, setLocation] = useState(locationId)
  const [applied, setApplied] = useState(locationId)
  const [skuId, setSkuId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [period, setPeriod] = useState({ from: '', to: '' })
  const stock = useWorkspaceQuery<StockResponse>(applied ? `/stock?locationId=${applied}&pageSize=500` : null)
  const params = new URLSearchParams({ ...(applied && { locationId: applied }), ...(skuId && { skuId }), ...(period.from && { from: period.from }), ...(period.to && { to: period.to }) })
  const remote = useWorkspaceQuery<ReconciliationData>(applied ? `/reconciliation?${params}` : null)
  const data = remote.data
  const invalidRange = Boolean(from && to && from > to)
  const entries = data ? data.skus ?? data.entries : []
  const options: StockOption[] = stock.data?.stock ??
    entries.map((entry) => ({ _id: entry.skuId, skuCode: entry.skuCode, productName: entry.productName, variantLabel: entry.variantLabel }))

  if (!allowed) return <AccessDenied />
  if (remote.status === 403) return <AccessDenied />

  return <section className="staff-stack" aria-label="Stock reconciliation">
    <section className="workspace-card" aria-labelledby="reconciliation-title">
      <h2 id="reconciliation-title">Explain your stock balance</h2>
      <p>Expected stock is the sum of every posted movement. On-hand stock is the current balance. When they differ, check the movement list for a missing or duplicated entry.</p>
      <form className="operation-filters" onSubmit={(event) => {
        event.preventDefault()
        if (invalidRange) return
        setPeriod({ from, to })
        setApplied(location)
      }}>
        {locations.length > 1 && <label className="field">Location<select value={location} onChange={(event) => {
          setLocation(event.target.value)
          setSkuId('')
        }}>
          {locations.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select></label>}
        <label className="field">SKU<select value={skuId} onChange={(event) => setSkuId(event.target.value)}>
          <option value="">All SKUs with movements</option>
          {options.map((entry) => <option key={entry._id} value={entry._id}>
            {entry.productName} · {entry.skuCode}
          </option>)}
        </select></label>
        <label className="field">From<input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} /></label>
        <label className="field">To<input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} /></label>
        <button className="button primary" type="submit" disabled={invalidRange || remote.loading}>Check stock</button>
      </form>
      {invalidRange && <p className="form-status" role="alert">The end date must be on or after the start date.</p>}
    </section>
    <SalesLoad loading={remote.loading} error={remote.error} retry={remote.refresh} />
    {data && (entries.length ? entries.map((entry) => <article className="workspace-card" key={entry.skuId}>
      <h2>{entry.productName} · {entry.skuCode}</h2>
      <section className="operation-kpis" aria-label={`Stock reconciliation for ${entry.skuCode}`}>
        <Kpi label="Expected quantity" value={unit(entry.expectedQuantity)} meta="Sum of posted movements" />
        <Kpi label="Current quantity" value={unit(entry.currentQuantity)} meta="On-hand balance" />
        <Kpi label="Variance" value={signed(entry.variance)} meta={entry.balanced ? 'Balances match' : 'Needs review'}
          tone={entry.balanced ? undefined : 'danger'} />
        {entry.countedQuantity !== undefined && <>
          <Kpi label="Counted quantity" value={unit(entry.countedQuantity)} meta={entry.countNumber ? `Count ${entry.countNumber}` : 'Last posted count'} />
          <Kpi label="Count variance" value={signed(entry.countVariance ?? 0)} meta="Counted − expected" />
        </>}
      </section>
      {entry.countedAt && <p className="operation-notice">Last posted count recorded {formatSaleDate(entry.countedAt)}.</p>}
      <details open>
        <summary>Movement history ({entry.movements.length})</summary>
        {entry.movements.length ? <TableFrame>
          <thead role="rowgroup"><tr role="row">
            <th scope="col" role="columnheader">When</th><th scope="col" role="columnheader">Type</th>
            <th scope="col" role="columnheader">Reference</th><th scope="col" role="columnheader">Change</th>
            <th scope="col" role="columnheader">Balance</th><th scope="col" role="columnheader">By</th>
          </tr></thead>
          <tbody role="rowgroup">{entry.movements.map((movement, index) => <tr role="row" key={`${movement.createdAt}-${index}`}>
            <TableCell label="When">{formatSaleDate(movement.createdAt)}</TableCell>
            <TableCell label="Type">{movement.type.replaceAll('_', ' ')}</TableCell>
            <TableCell label="Reference">{movement.sourceRef || movement.sourceType}</TableCell>
            <TableCell label="Change" className={movement.quantityDelta < 0 ? 'quantity-negative' : 'quantity-positive'}>{signed(movement.quantityDelta)}</TableCell>
            <TableCell label="Balance">{unit(movement.balanceAfter)}</TableCell>
            <TableCell label="By">{movement.actorName}</TableCell>
          </tr>)}</tbody>
        </TableFrame> : <p className="operation-notice">No posted movements found for this SKU at this location.</p>}
      </details>
    </article>) : <p className="operation-notice">No stock movements were recorded at this location yet.</p>)}
  </section>
}
