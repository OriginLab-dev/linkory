import { useWorkspaceQuery } from './auth'
import type { Workspace } from './auth'
import { formatMoney, formatSaleDate } from './sales-client'
import type { SaleSummary } from './sales-client'
import type { StockAlert, StockAlerts } from './WorkspaceTools'

type Receipt = { _id: string; receiptNumber: string; supplierName: string; totalQuantity: number }

export function AccessDenied({ backTo = '/app' }: { backTo?: string }) {
  return <section className="workspace-card staff-denied" role="alert">
    <h2>Access denied</h2>
    <p>Your shop owner can change your workspace permissions.</p>
    <a className="button primary" href={backTo}>{backTo === '/app/sales' ? 'Back to My sales' : 'Back to overview'}</a>
  </section>
}

export function WorkerOverview({ session, locationId, alerts, alertsError }: {
  session: Workspace; locationId: string; alerts?: StockAlerts; alertsError?: string
}) {
  const permissions = session.membership.permissions
  const locationQuery = new URLSearchParams(locationId ? { locationId } : {})
  const sales = useWorkspaceQuery<{ sales: SaleSummary[] }>(permissions.pos ? `/sales?${locationQuery}` : null)
  const receipts = useWorkspaceQuery<{ receipts: Receipt[] }>(locationId && permissions.receiveStock ? `/receipts?${locationQuery}` : null)
  const stockAlerts = alerts?.alerts.filter((item): item is StockAlert => item.type === 'out' || item.type === 'low')
  const stockCount = alerts ? (alerts.lowCount ?? 0) + (alerts.outCount ?? 0) : undefined

  return <div className="staff-stack">
    <section className="staff-quick-actions" aria-label="Quick actions">
      {permissions.pos && <a className="workspace-card" href="/app/pos"><strong>Point of sale</strong><span>Open the register →</span></a>}
      {permissions.pos && <a className="workspace-card" href="/app/sales"><strong>My sales</strong><span>View your invoices →</span></a>}
      {locationId && <a className="workspace-card" href="/app/stock"><strong>Stock levels</strong><span>{stockCount !== undefined ? `${stockCount} low or out of stock →` : 'Check stock on hand →'}</span></a>}
      {locationId && permissions.receiveStock && <a className="workspace-card" href="/app/receipts/new"><strong>Receive stock</strong><span>Post a stock receipt →</span></a>}
    </section>
    {!locationId && <p className="operation-notice">Ask your shop owner to assign you to a stock location.</p>}
    <div className="staff-columns">
      {permissions.pos && <section className="workspace-card">
        <h2>My latest sales</h2>
        {sales.loading && <p role="status">Loading your invoices…</p>}
        {sales.error && <p role="alert">{sales.error} <button className="button" onClick={sales.refresh}>Try again</button></p>}
        {sales.data && (sales.data.sales.length ? <ul className="staff-summary-list">{sales.data.sales.slice(0, 5).map((sale) => <li key={sale._id}>
          <div><a href={`/app/sales/${sale._id}`}>{sale.invoiceNumber}</a><small>{formatSaleDate(sale.createdAt, sale.timeZone)}</small></div>
          <strong>{formatMoney(sale.totalMinor, sale.currency)}</strong>
        </li>)}</ul> : <p>You haven’t recorded any sales yet.</p>)}
      </section>}
      {locationId && <section className="workspace-card">
        <h2>Stock attention</h2>
        {alertsError && <p role="alert">{alertsError}</p>}
        {stockAlerts && (stockAlerts.length ? <ul className="staff-summary-list">{stockAlerts.slice(0, 5).map((item) => <li key={item.skuId}>
          <div><a href={`/app/products/${item.productId}`}>{item.productName}</a><small>{item.skuCode}</small></div>
          <span className={`stock-badge ${item.type}`}>{item.type === 'out' ? 'Out of stock' : `${item.quantity} left`}</span>
        </li>)}</ul> : <p>No low-stock alerts at this location.</p>)}
        {!alerts && !alertsError && <p role="status">Loading stock alerts…</p>}
      </section>}
      {locationId && permissions.receiveStock && <section className="workspace-card">
        <h2>Receiving activity</h2>
        {receipts.loading && <p role="status">Loading stock receipts…</p>}
        {receipts.error && <p role="alert">{receipts.error} <button className="button" onClick={receipts.refresh}>Try again</button></p>}
        {receipts.data && (receipts.data.receipts.length ? <ul className="staff-summary-list">{receipts.data.receipts.slice(0, 5).map((receipt) => <li key={receipt._id}>
          <div><a href={`/app/receipts/${receipt._id}`}>{receipt.receiptNumber}</a><small>{receipt.supplierName}</small></div>
          <strong>{receipt.totalQuantity} units</strong>
        </li>)}</ul> : <p>No receipts at this location yet.</p>)}
      </section>}
    </div>
  </div>
}
