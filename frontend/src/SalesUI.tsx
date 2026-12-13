import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { formatMoney } from './sales-client'
import type { StockIssue, Totals } from './sales-client'

export function SaleDialog({ id, title, onClose, children, tone }: { id: string; title: string; onClose: () => void; children: ReactNode; tone?: 'scan' | 'hold' }) {
  const element = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = element.current
    const opener = document.activeElement
    dialog?.showModal()
    dialog?.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    return () => {
      dialog?.close()
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])
  return (
    <dialog className={`sale-dialog ${tone ?? ''}`} aria-labelledby={id} ref={element} onCancel={(event) => { event.preventDefault(); onClose() }}>
      <h2 id={id}>{title}</h2>
      {children}
    </dialog>
  )
}

export function SaleTotals({ totals, currency, estimate, totalEstimate }: { totals?: Totals; currency: string; estimate?: number; totalEstimate?: number }) {
  const amount = (value?: number) => value === undefined ? '—' : formatMoney(value, currency)
  const mixedRates = totals?.taxByRate && totals.taxByRate.length > 1 ? totals.taxByRate : undefined
  const inclusive = totals?.taxMode === 'inclusive' ? ', included' : ''
  const tax = totals && !mixedRates ? `Tax (${totals.taxRateBps / 100}%${inclusive})` : 'Tax'
  return (
    <dl className="sale-totals">
      <div><dt>Subtotal</dt><dd>{amount(totals?.subtotalMinor ?? estimate)}</dd></div>
      <div><dt>Discount</dt><dd>{amount(totals?.discountMinor)}</dd></div>
      {mixedRates ? mixedRates.map(({ taxRateBps, taxMinor }) =>
        <div key={taxRateBps}><dt>Tax ({taxRateBps / 100}%{inclusive})</dt><dd>{amount(taxMinor)}</dd></div>) :
        <div><dt>{tax}</dt><dd>{amount(totals?.taxMinor)}</dd></div>}
      <div className="sale-totals-total"><dt>Total</dt><dd>{amount(totals?.totalMinor ?? totalEstimate)}</dd></div>
    </dl>
  )
}

export function StockConflict({ items }: { items: StockIssue[] }) {
  if (!items.length) return null
  return (
    <section className="sale-alert" role="alert">
      <h3>Stock changed. Review your cart.</h3>
      <ul>{items.map((item) => (
        <li key={item.skuId}><strong>{item.productName ?? item.skuCode ?? 'Unavailable item'}{item.productName && item.skuCode ? ` · ${item.skuCode}` : ''}</strong>
          {item.reason === 'unavailable' ? ' is no longer available.' : ` · requested ${item.requested}, available ${item.available}.`}
        </li>
      ))}</ul>
    </section>
  )
}

export function SalesLoad({ loading, error, retry }: { loading: boolean; error?: string; retry: () => void }) {
  return loading ? <p className="operation-notice" role="status">Loading…</p> : error ? (
    <div className="sale-error-state"><p className="form-status" role="alert">{error}</p><button className="button" type="button" onClick={retry}>Try again</button></div>
  ) : null
}
