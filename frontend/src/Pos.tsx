import { WorkspacePagination } from './WorkspacePagination'
import { useWorkspacePage } from './auth'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AuthRequestError, workspaceMutation, workspaceRequest } from './auth'
import type { Workspace } from './auth'
import { checkoutError, conflictItems, formatMoney, formatSaleDate, moneyInput, paymentNames, stableRequest } from './sales-client'
import type { CatalogSku, Invoice, Payment, Quote, StockIssue } from './sales-client'
import { SaleDialog, SaleTotals, SalesLoad, StockConflict } from './SalesUI'
import { enqueuePendingSale, localInvoiceNumber, removePendingSale, retryPendingSale, saleQueueKey, syncPendingSales, syncedEvent, useOnlineStatus, usePendingSales } from './offline-sales'
import type { PendingSale, PendingSaleStatus, SyncedSale } from './offline-sales'
import { notifySuccess } from './toast'
import './Sales.css'

type CartLine = {
  skuId: string
  skuCode: string
  productName: string
  variantLabel?: string
  unitPriceMinor: number
  available: number
  quantity: string
  discount: string
}
type Catalog = { skus: CatalogSku[]; categories: string[]; hasMore: boolean }
type Modal = 'scan' | 'payment' | 'hold' | 'held'
type HeldSummary = { _id: string; label: string; note: string; itemCount: number; createdAt: string }
type HeldDetail = {
  id: string
  label: string
  note: string
  discountMinor: number
  issues: StockIssue[]
  items: (Omit<CartLine, 'quantity' | 'discount'> & { quantity: number; discountMinor: number })[]
}
type Draft = { cart: CartLine[]; cartDiscount: string; heldId?: string }

const pendingStatusNames: Record<PendingSaleStatus, string> = {
  pending: 'Pending sync', syncing: 'Syncing…', conflict: 'Stock changed', failed: 'Sync failed',
}

function makeDraftId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function existingDraft(key: string): Draft {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Draft | null
    if (value && Array.isArray(value.cart)) return value
  } catch { /* Start a new cart if storage is unavailable. */ }
  return { cart: [], cartDiscount: '' }
}

function quantityValid(value: string) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 && number <= 1_000_000_000 && Math.round(number * 1000) / 1000 === number
}

function SkuIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5m8 4.5v9" /></svg>
}

function PlusIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
}

function DisabledAddIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="m6.4 6.4 11.2 11.2" /></svg>
}

function SkuThumbnail({ photoUrl }: { photoUrl?: string | null }) {
  const [failedUrl, setFailedUrl] = useState('')
  if (!photoUrl || failedUrl === photoUrl) {
    return <span className="sale-product-fallback"><SkuIcon /></span>
  }
  return <img src={photoUrl} alt="" loading="lazy" decoding="async" onError={() => setFailedUrl(photoUrl)} />
}

function ScanIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M3 4v16M7 4v16m3-16v16m4-16v16m4-16v16m3-16v16" /></svg>
}

export default function Pos({ session, locationId, locationName }: { session: Workspace; locationId: string; locationName: string }) {
  const key = `linkory.pos.${session.shop.id}.${session.user.id}.${locationId}`
  const online = useOnlineStatus()
  const queueKey = saleQueueKey(session)
  const pendingSales = usePendingSales(queueKey)
  const [draft, setDraft] = useState(() => existingDraft(key))
  const { cart, cartDiscount, heldId } = draft
  const canDiscount = session.membership.role === 'owner'
  const [query, setQuery] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  const [category, setCategory] = useState('')
  const [modal, setModal] = useState<Modal>()
  const [barcode, setBarcode] = useState('')
  const [payment, setPayment] = useState<Payment>('cash')
  const [customerName, setCustomerName] = useState('')
  const [note, setNote] = useState('')
  const [holdLabel, setHoldLabel] = useState('')
  const [holdNote, setHoldNote] = useState('')
  const [issues, setIssues] = useState<StockIssue[]>([])
  const [actionError, setActionError] = useState('')
  const [actionPending, setActionPending] = useState(false)
  const [retryingCheckout, setRetryingCheckout] = useState(false)
  const [completed, setCompleted] = useState<Invoice>()
  const [queued, setQueued] = useState<PendingSale>()
  const [reviewing, setReviewing] = useState<PendingSale>()
  const [lastSynced, setLastSynced] = useState<Invoice>()
  const [quoteAttempt, setQuoteAttempt] = useState(0)
  const [quoteState, setQuoteState] = useState<{ key: string; quote?: Quote; error?: string; issues?: StockIssue[] }>()
  const actionLock = useRef(false)
  const confirmation = useRef<{ key: string; id: string } | undefined>(undefined)
  const holdDraftId = useRef<string | undefined>(undefined)
  const catalogParams = new URLSearchParams({ q: appliedQuery, category, locationId })
  const catalog = useWorkspacePage<Catalog>(`/skus/search?${catalogParams}`)
  const heldList = useWorkspacePage<{ carts: HeldSummary[] }>(modal === 'held' ? `/held-carts?${new URLSearchParams({ locationId })}` : null)
  const searchInput = useRef<HTMLInputElement>(null)
  const saleComplete = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    try { sessionStorage.setItem(key, JSON.stringify(draft)) } catch { /* The current cart remains in memory. */ }
  }, [draft, key])

  const itemInputs = cart.map((item) => ({
    skuId: item.skuId, quantity: Number(item.quantity), discountMinor: canDiscount ? moneyInput(item.discount) : 0,
  }))
  const discountMinor = canDiscount ? moneyInput(cartDiscount) : 0
  const mixedDiscounts = discountMinor > 0 && itemInputs.some((item) => item.discountMinor > 0)
  const formValid = cart.length > 0 && cart.every((item) => quantityValid(item.quantity)) &&
    itemInputs.every((item) => Number.isSafeInteger(item.discountMinor)) && Number.isSafeInteger(discountMinor) && !mixedDiscounts
  const payload = { locationId, items: itemInputs, discountMinor }
  const serialized = formValid ? JSON.stringify(payload) : ''
  const quoteKey = serialized ? `${quoteAttempt}|${serialized}` : ''
  const activeQuote = quoteState?.key === quoteKey ? quoteState : undefined
  const quote = activeQuote?.quote
  const conflicts = activeQuote ? activeQuote.issues ?? [] : issues
  const currency = quote?.currency ?? completed?.business.currency ?? 'INR'

  useEffect(() => {
    if (!serialized || !online) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      workspaceRequest<Quote>('/sales/quote', {
        signal: controller.signal, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: serialized,
      }).then((quote) => {
        if (!controller.signal.aborted) setQuoteState({ key: quoteKey, quote })
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) setQuoteState({ key: quoteKey, error: checkoutError(error, 'Could not price the cart.'), issues: conflictItems(error) })
      })
    }, 180)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [serialized, quoteKey, online])

  useEffect(() => {
    if (completed) saleComplete.current?.focus()
  }, [completed])

  useEffect(() => {
    const onSynced = (event: Event) => {
      const { invoice, requestId } = (event as CustomEvent<SyncedSale>).detail
      if (invoice.locationName === locationName) setLastSynced(invoice)
      if (queued?.requestId !== requestId) return
      setQueued(undefined)
      setCompleted(invoice)
    }
    window.addEventListener(syncedEvent, onSynced)
    return () => window.removeEventListener(syncedEvent, onSynced)
  }, [locationName, queued?.requestId])

  function updateCart(next: CartLine[]) {
    setDraft((current) => ({ ...current, cart: next }))
    setIssues([])
    setActionError('')
  }

  function availableFor(line: CartLine) {
    return conflicts.find(({ skuId }) => skuId === line.skuId)?.available ??
      catalog.data?.skus.find(({ _id }) => _id === line.skuId)?.quantity ?? line.available
  }

  function addSku(sku: CatalogSku) {
    const existing = cart.find((line) => line.skuId === sku._id)
    const onCart = Number(existing?.quantity || 0)
    const remaining = Math.round((sku.quantity - onCart) * 1000) / 1000
    if (remaining <= 0) {
      setActionError(`No more stock is available for ${sku.skuCode}.`)
      return false
    }
    const quantity = String(Math.round((onCart + Math.min(remaining, 1)) * 1000) / 1000)
    updateCart(existing
      ? cart.map((line) => line.skuId === sku._id ? { ...line, quantity, available: sku.quantity } : line)
      : [...cart, {
        skuId: sku._id, skuCode: sku.skuCode, productName: sku.productName, variantLabel: sku.variantLabel,
        unitPriceMinor: sku.sellingPriceMinor, available: sku.quantity, quantity, discount: '',
      }])
    return true
  }

  function updateLine(line: CartLine, changes: Partial<CartLine>) {
    if (changes.quantity && Number(changes.quantity) > availableFor(line) && Number(changes.quantity) > Number(line.quantity)) {
      setActionError(`Only ${availableFor(line)} of ${line.skuCode} is available.`)
      return
    }
    updateCart(cart.map((entry) => entry.skuId === line.skuId ? { ...entry, ...changes } : entry))
  }

  function changeQuantity(line: CartLine, increment: number) {
    const amount = Math.round((Number(line.quantity) + increment) * 1000) / 1000
    if (amount <= 0) updateCart(cart.filter(({ skuId }) => skuId !== line.skuId))
    else updateLine(line, { quantity: String(amount) })
  }

  async function run(work: () => Promise<void>) {
    if (actionLock.current) return
    actionLock.current = true
    setActionPending(true)
    setActionError('')
    try {
      await work()
    } catch (error) {
      const stock = conflictItems(error)
      if (stock.length) {
        setIssues(stock)
        setQuoteState({ key: quoteKey, issues: stock })
        setModal(undefined)
      } else if (error instanceof AuthRequestError && error.code === 'QUOTE_CHANGED') {
        const revised = (error.details as { quote?: Quote } | undefined)?.quote
        if (revised) setQuoteState({ key: quoteKey, quote: revised })
        setActionError(error.message)
      } else {
        setActionError(checkoutError(error, 'Could not complete this action.'))
      }
    } finally {
      actionLock.current = false
      setActionPending(false)
    }
  }

  function open(next: Modal) {
    setActionError('')
    setModal(next)
  }

  function close() {
    if (actionLock.current || (modal === 'payment' && retryingCheckout)) return
    setModal(undefined)
    setActionError('')
  }

  function startNewSale() {
    setCompleted(undefined)
    setQueued(undefined)
    setReviewing(undefined)
    confirmation.current = undefined
    setCustomerName('')
    setNote('')
    setPayment('cash')
    requestAnimationFrame(() => searchInput.current?.focus())
  }

  function clearCart() {
    setDraft({ cart: [], cartDiscount: '' })
    setIssues([])
    holdDraftId.current = undefined
    setHoldLabel('')
    setHoldNote('')
  }

  function submitPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (conflicts.length) return
    if (!online) {
      if (!formValid) return
      const sale = pendingSaleDraft()
      enqueuePendingSale(queueKey, sale)
      clearCart()
      setReviewing(undefined)
      setQueued(sale)
      setModal(undefined)
      return
    }
    if (!quote) return
    const checkout = { ...payload, paymentMethod: payment, customerName, note, quoteId: quote.quoteId, ...(heldId && { heldId }) }
    if (!reviewing) confirmation.current = stableRequest(confirmation.current, checkout)
    // A reviewed offline sale keeps its request ID so a resubmit cannot create a second sale.
    const requestId = reviewing?.requestId ?? confirmation.current!.id
    void run(async () => {
      let result
      try {
        result = await workspaceMutation<Invoice>('/sales', 'POST', { ...checkout, requestId })
      } catch (error) {
        if (!(error instanceof AuthRequestError) || error.status >= 500) {
          setRetryingCheckout(true)
          throw new Error('The sale confirmation could not be verified. Retry confirmation to check the same sale.', { cause: error })
        }
        setRetryingCheckout(false)
        throw error
      }
      setRetryingCheckout(false)
      setCompleted(result)
      removePendingSale(queueKey, requestId)
      setReviewing(undefined)
      clearCart()
      setModal(undefined)
      catalog.refresh()
    })
  }

  /** Build the sale this device will keep until the server confirms it. */
  function pendingSaleDraft(): PendingSale {
    const items = cart.map((line) => ({
      skuId: line.skuId, skuCode: line.skuCode, productName: line.productName,
      ...(line.variantLabel && { variantLabel: line.variantLabel }),
      unitPriceMinor: quote?.items.find(({ skuId }) => skuId === line.skuId)?.unitPriceMinor ?? line.unitPriceMinor,
      available: availableFor(line),
      quantity: Number(line.quantity), discountMinor: canDiscount ? moneyInput(line.discount) : 0,
    }))
    const subtotal = items.reduce((total, item) => total + Math.round(item.quantity * item.unitPriceMinor), 0)
    const itemDiscounts = items.reduce((total, item) => total + item.discountMinor, 0)
    return {
      requestId: reviewing?.requestId ?? crypto.randomUUID(), locationId, locationName, items, discountMinor,
      paymentMethod: payment, customerName, note, ...(heldId && { heldId }),
      createdAt: new Date().toISOString(), currency: quote?.currency ?? 'INR',
      totalMinor: quote?.totalMinor ?? Math.max(0, subtotal - itemDiscounts - discountMinor),
      status: 'pending',
    }
  }

  /** Load a queued sale that needs a stock review back into the register. */
  function reviewSale(sale: PendingSale) {
    if (cart.length && !window.confirm('Replace the current cart with this offline sale?')) return
    setDraft({
      cart: sale.items.map((item) => ({
        skuId: item.skuId, skuCode: item.skuCode, productName: item.productName,
        ...(item.variantLabel && { variantLabel: item.variantLabel }),
        unitPriceMinor: item.unitPriceMinor, available: item.available ?? item.quantity,
        quantity: String(item.quantity),
        discount: item.discountMinor ? String(item.discountMinor / 100) : '',
      })),
      cartDiscount: sale.discountMinor ? String(sale.discountMinor / 100) : '',
      ...(sale.heldId && { heldId: sale.heldId }),
    })
    setPayment(sale.paymentMethod)
    setCustomerName(sale.customerName)
    setNote(sale.note)
    setIssues(sale.issues ?? [])
    setReviewing(sale)
    setActionError('')
  }

  function scan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const code = barcode.trim()
    if (!code) {
      setActionError('Enter or scan a barcode.')
      return
    }
    void run(async () => {
      const result = await workspaceRequest<Catalog>(`/skus/search?${new URLSearchParams({ q: code, mode: 'barcode', locationId })}`)
      const sku = result.skus[0]
      if (!sku) throw new Error('No active item matches this barcode.')
      if (addSku(sku)) { setBarcode(''); setModal(undefined) }
    })
  }

  function hold(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    holdDraftId.current ??= makeDraftId()
    const draftId = holdDraftId.current
    void run(async () => {
      await workspaceMutation('/held-carts', 'POST', { ...payload, draftId, ...(heldId && { heldId }), label: holdLabel, note: holdNote })
      clearCart()
      setModal(undefined)
      notifySuccess('Sale held.')
    })
  }

  function resume(id: string) {
    if (cart.length && !window.confirm('Replace the current cart with this held sale? Hold the current cart first to keep it.')) return
    void run(async () => {
      const result = await workspaceRequest<HeldDetail>(`/held-carts/${id}?${new URLSearchParams({ locationId })}`)
      setDraft({
        cart: result.items.map(({ quantity, discountMinor, ...item }) => ({
          ...item, quantity: String(quantity), discount: discountMinor ? String(discountMinor / 100) : '',
        })),
        cartDiscount: result.discountMinor ? String(result.discountMinor / 100) : '',
        heldId: result.id,
      })
      setHoldLabel(result.label)
      setHoldNote(result.note)
      setIssues(result.issues)
      setModal(undefined)
      if (!result.issues.length) notifySuccess('Held sale resumed.')
    })
  }

  function discard(id: string) {
    if (!window.confirm('Discard this held sale?')) return
    void run(async () => {
      await workspaceMutation(`/held-carts/${id}/discard`, 'POST', { locationId })
      if (heldId === id) setDraft((current) => ({ cart: current.cart, cartDiscount: current.cartDiscount }))
      heldList.refresh()
      notifySuccess('Held sale discarded.')
    })
  }

  const queuedEntry = queued ? pendingSales.find(({ requestId }) => requestId === queued.requestId) : undefined
  if (queued) return (
    <section className="sale-complete sale-pending workspace-card" aria-labelledby="sale-pending-title">
      <h2 id="sale-pending-title">Sale saved on this device</h2>
      <p role="status"><strong>{queuedEntry ? pendingStatusNames[queuedEntry.status] : 'Pending sync'}</strong> · {formatMoney(queued.totalMinor, queued.currency)}</p>
      <p className="sale-sku">{localInvoiceNumber(queued.requestId)}</p>
      <p className="operation-notice">The real invoice number appears after the server confirms this sale. It stays on this device until then.</p>
      {queuedEntry?.status === 'syncing' && <p className="sale-sku" role="status">Syncing…</p>}
      {queuedEntry?.status === 'conflict' && <>
        <p className="form-status" role="alert">{queuedEntry.error}</p>
        <button type="button" className="button primary" onClick={() => { reviewSale(queuedEntry); setQueued(undefined) }}>Review cart</button>
      </>}
      {queuedEntry?.status === 'failed' && <>
        <p className="form-status" role="alert">{queuedEntry.error}</p>
        <div className="sale-queue-actions">
          <button type="button" className="button primary" onClick={() => { reviewSale(queuedEntry); setQueued(undefined) }}>Review cart</button>
          <button type="button" className="button" onClick={() => retryPendingSale(queueKey, queued.requestId)}>Retry sync</button>
        </div>
      </>}
      <div className="actions sale-actions">
        <button type="button" className="button primary" onClick={startNewSale}>Start new sale</button>
      </div>
    </section>
  )

  if (completed) return (
    <section className="sale-complete workspace-card" aria-labelledby="sale-complete-title">
      <h2 id="sale-complete-title" tabIndex={-1} ref={saleComplete}>Sale complete</h2>
      <p><strong>{formatMoney(completed.totalMinor, completed.business.currency)}</strong> recorded for {completed.invoiceNumber}.</p>
      <div className="actions sale-actions">
        <a className="button add" href={`/app/sales/${completed._id}/receipt?print=1`}>Print receipt</a>
        <a className="button" href={`/app/sales/${completed._id}`}>View invoice</a>
        <button type="button" className="button primary" onClick={startNewSale}>Start new sale</button>
      </div>
    </section>
  )

  const estimatedSubtotal = cart.reduce((total, line) => total + Math.round(Number(line.quantity || 0) * line.unitPriceMinor), 0)
  const estimatedTotal = Math.max(0, estimatedSubtotal -
    itemInputs.reduce((total, item) => total + (Number.isSafeInteger(item.discountMinor) ? item.discountMinor : 0), 0) -
    (Number.isSafeInteger(discountMinor) ? discountMinor : 0))
  const canReview = conflicts.length === 0 && !actionPending && (online ? Boolean(quote) : formValid)
  return (
    <div className="sale-page">
      {!online && <p className="sale-offline" role="status">Offline — your cart is saved on this device and will sync when you reconnect.</p>}
      <div className="sale-register-tools">
        {session.shop.locationCount > 1 && <span>{locationName}</span>}
        <button type="button" className="button sale-hold" disabled={!online} onClick={() => open('held')}>Held sales</button>
      </div>
      {pendingSales.length > 0 && <section className="workspace-card sale-queue" aria-labelledby="sale-queue-title">
        <div className="sale-cart-heading">
          <h2 id="sale-queue-title">Offline sales</h2>
          {online && <button type="button" className="button" onClick={() => void syncPendingSales(queueKey)}>Sync now</button>}
        </div>
        <ul className="sale-queue-list">
          {pendingSales.map((sale) => <li key={sale.requestId}>
            <div className="sale-cart-heading">
              <strong>{localInvoiceNumber(sale.requestId)}</strong>
              <span className={`stock-badge ${sale.status === 'conflict' || sale.status === 'failed' ? 'out' : sale.status === 'syncing' ? 'low' : 'in_stock'}`}>{pendingStatusNames[sale.status]}</span>
            </div>
            <p className="sale-sku">{formatMoney(sale.totalMinor, sale.currency)} · {sale.items.length} {sale.items.length === 1 ? 'item' : 'items'} · {sale.locationName}</p>
            {sale.error && <p className="form-status" role="alert">{sale.error}</p>}
            {(sale.status === 'conflict' || sale.status === 'failed') && <div className="sale-queue-actions">
              <button type="button" className="button" onClick={() => reviewSale(sale)}>Review cart</button>
              {sale.status === 'failed' && <button type="button" className="button" onClick={() => retryPendingSale(queueKey, sale.requestId)}>Retry sync</button>}
            </div>}
          </li>)}
        </ul>
        <p className="sale-sku" role="status">{pendingSales.some(({ status }) => status === 'conflict')
          ? 'Review the affected carts before these sales can sync.'
          : online ? 'These sales sync automatically.' : 'Offline — these sales will sync when you reconnect.'}</p>
        {lastSynced && <p className="sale-sku" role="status">Last synced: {lastSynced.invoiceNumber}.</p>}
      </section>}
      <div className="sale-register">
        <section className="sale-catalog" aria-label="Products">
          <form className="sale-search" onSubmit={(event) => { event.preventDefault(); setAppliedQuery(query.trim()) }}>
            <div className="field">
              <label className="visually-hidden" htmlFor="pos-search">Search products, SKU, or barcode</label>
              <input ref={searchInput} id="pos-search" maxLength={120} type="search" placeholder="Product, SKU, or barcode" value={query} onChange={(event) => {
                const value = event.target.value
                setQuery(value)
                if (!value) setAppliedQuery('')
              }} />
            </div>
            <button className="button" type="submit" disabled={!online}>Search</button>
            <button className="button sale-scan" type="button" disabled={!online} onClick={() => open('scan')}><ScanIcon /> Scan barcode</button>
          </form>
          <div className="sale-categories" aria-label="Product categories">
            {['', ...new Set([...(catalog.data?.categories ?? []), category].filter(Boolean))].map((name) => <button type="button" disabled={!online} className={`button ${category === name ? 'primary' : ''}`} aria-pressed={category === name} key={name} onClick={() => setCategory(name)}>{name || 'All items'}</button>)}
          </div>
          <SalesLoad loading={catalog.loading} error={catalog.error} retry={catalog.refresh} />
          {catalog.data && !catalog.data.skus.length && <p className="operation-notice">No active items match this search.</p>}
          <WorkspacePagination navigation={catalog.pagination} items="register SKUs" />
          <div className="sale-product-grid">
            {catalog.data?.skus.map((sku) => {
              const level = sku.quantity <= 0 ? 'out' : sku.quantity <= sku.reorderLevel ? 'low' : 'in_stock'
              const inCart = Number(cart.find(({ skuId }) => skuId === sku._id)?.quantity || 0)
              return (
                <article className="sale-product" key={sku._id}>
                  <div className="sale-product-media"><SkuThumbnail photoUrl={sku.photoUrl} /></div>
                  <div className="sale-product-header">
                    <h3>{sku.productName}{sku.variantLabel ? ` · ${sku.variantLabel}` : ''}</h3>
                    <strong className="sale-product-price">{formatMoney(sku.sellingPriceMinor, currency)}</strong>
                  </div>
                  <p className="sale-product-meta">
                    <span>{sku.skuCode}</span>
                    {' · '}
                    {level === 'out' ? (
                      <span className="sale-stock-out">Out of stock</span>
                    ) : level === 'low' ? (
                      <span className="sale-stock-low">Low stock · {sku.quantity} left</span>
                    ) : (
                      <span>{sku.quantity} in stock</span>
                    )}
                  </p>
                  <button className="button sale-product-add" type="button" disabled={sku.quantity <= inCart || actionPending}
                    aria-label={`Add ${sku.productName}, ${sku.skuCode}`} onClick={() => addSku(sku)}>
                    {sku.quantity <= inCart ? <DisabledAddIcon /> : <PlusIcon />} Add
                  </button>
                </article>
              )
            })}
          </div>
        </section>

        <section className="workspace-card sale-cart" aria-labelledby="cart-title">
          <h2 id="cart-title">Current sale</h2>
          {reviewing && <div className="sale-review" role="status">
            <p>Reviewing offline sale {localInvoiceNumber(reviewing.requestId)}. Edit the cart, then finish the sale to resubmit it.</p>
            <button type="button" className="button" onClick={() => setReviewing(undefined)}>Cancel review</button>
          </div>}
          <p className="sale-sku">{cart.length} {cart.length === 1 ? 'item' : 'items'}{heldId ? ' · Resumed sale' : ''}</p>
          <StockConflict items={conflicts} />
          {!modal && actionError && <p className="form-status" role="alert">{actionError}</p>}
          {!cart.length && <p className="operation-notice">Search or scan an item to start a sale.</p>}
          <ul className="sale-cart-lines">
            {cart.map((line, index) => {
              const maximum = availableFor(line)
              const priced = quote?.items.find(({ skuId }) => skuId === line.skuId)
              return (
                <li key={line.skuId} className="sale-cart-item">
                  <div className="sale-cart-heading">
                    <strong>{line.productName}{line.variantLabel ? ` · ${line.variantLabel}` : ''}</strong>
                    <strong>{formatMoney(priced?.lineTotalMinor ?? Math.round(Number(line.quantity || 0) * line.unitPriceMinor), currency)}</strong>
                  </div>
                  <p className="sale-sku">{line.skuCode} · {formatMoney(priced?.unitPriceMinor ?? line.unitPriceMinor, currency)} each</p>
                  <div className="sale-quantity">
                    <button type="button" className="button" disabled={actionPending} aria-label={`Decrease quantity for ${line.skuCode}`} onClick={() => changeQuantity(line, -1)}>−</button>
                    <label className="visually-hidden" htmlFor={`cart-quantity-${index}`}>Quantity for {line.skuCode}</label>
                    <input id={`cart-quantity-${index}`} type="number" inputMode="decimal" min="0.001" step="0.001" value={line.quantity}
                      aria-invalid={!quantityValid(line.quantity) || Number(line.quantity) > maximum || undefined}
                      onChange={(event) => updateLine(line, { quantity: event.target.value })} disabled={actionPending} />
                    <button type="button" className="button" disabled={actionPending || Number(line.quantity) >= maximum} aria-label={`Increase quantity for ${line.skuCode}`}
                      onClick={() => changeQuantity(line, Math.min(1, maximum - Number(line.quantity)))}>+</button>
                    <button type="button" className="button remove" disabled={actionPending} aria-label={`Remove ${line.skuCode}`} onClick={() => updateCart(cart.filter(({ skuId }) => skuId !== line.skuId))}>Remove</button>
                  </div>
                  {canDiscount && <div className="field sale-discount-field">
                    <label htmlFor={`item-discount-${index}`}>Item discount (₹)</label>
                    <input id={`item-discount-${index}`} type="number" min="0" step="0.01" inputMode="decimal" value={line.discount}
                      onChange={(event) => updateLine(line, { discount: event.target.value })} disabled={actionPending} />
                  </div>}
                </li>
              )
            })}
          </ul>
          {canDiscount && cart.length > 0 && <div className="field sale-discount-field">
            <label htmlFor="cart-discount">Cart discount (₹)</label>
            <input id="cart-discount" type="number" min="0" step="0.01" inputMode="decimal" value={cartDiscount}
              onChange={(event) => { setDraft((current) => ({ ...current, cartDiscount: event.target.value })); setActionError('') }} disabled={actionPending} />
          </div>}
          {mixedDiscounts && <p role="alert" className="form-status">Use item discounts or a cart discount for this sale.</p>}
          {cart.length > 0 && !mixedDiscounts && !formValid && <p className="form-status" role="alert">Check quantities and discount amounts before continuing.</p>}
          {formValid && !activeQuote && <p className="sale-sku" role="status">Checking stock and totals…</p>}
          {activeQuote?.error && !conflicts.length && <SalesLoad loading={false} error={activeQuote.error} retry={() => setQuoteAttempt((value) => value + 1)} />}
          {cart.length > 0 && <SaleTotals totals={quote} currency={currency} estimate={Number.isFinite(estimatedSubtotal) ? estimatedSubtotal : undefined} />}
          <div className="sale-cart-actions">
            <button type="button" className="button primary full" disabled={!canReview} onClick={() => open('payment')}>Review payment</button>
            <button type="button" className="button sale-hold full" disabled={!online || !formValid || actionPending} onClick={() => open('hold')}>Hold sale</button>
          </div>
        </section>
      </div>

      {modal === 'scan' && <SaleDialog id="scan-title" title="Scan barcode" tone="scan" onClose={close}>
        <p>Scan with a keyboard-wedge reader or type the barcode and press Enter.</p>
        <form className="sale-dialog-form" onSubmit={scan}>
          <div className="field"><label htmlFor="scan-barcode">Barcode</label><input data-initial-focus id="scan-barcode" value={barcode} maxLength={120}
            aria-invalid={Boolean(actionError)} aria-describedby={actionError ? 'scan-barcode-error' : undefined}
            autoComplete="off" spellCheck={false} onChange={(event) => { setBarcode(event.target.value); setActionError('') }} />
            {actionError && <p className="form-status" id="scan-barcode-error" role="alert">{actionError}</p>}
          </div>
          <div className="actions sale-actions"><button className="button" type="button" onClick={close} disabled={actionPending}>Cancel</button>
            <button type="submit" className="button sale-scan" disabled={actionPending}>{actionPending ? 'Looking up…' : 'Add scanned item'}</button></div>
        </form>
      </SaleDialog>}
      {modal === 'payment' && (quote || (!online && formValid)) && <SaleDialog id="payment-title" title="Review payment" onClose={close}>
        <p className="sale-due">{online ? 'Amount due' : 'Estimated amount'} · {formatMoney(quote?.totalMinor ?? estimatedTotal, currency)}</p>
        <form className="sale-dialog-form" onSubmit={submitPayment}>
          <fieldset className="form-fields" disabled={actionPending}>
            <div className="field"><label htmlFor="pos-payment">Payment method</label><select id="pos-payment" data-initial-focus value={payment} disabled={retryingCheckout} onChange={(event) => setPayment(event.target.value as Payment)}>
              {Object.entries(paymentNames).map(([method, label]) => <option key={method} value={method}>{label}</option>)}
            </select></div>
            <div className="field"><label htmlFor="pos-customer">Customer name (optional)</label><input id="pos-customer" value={customerName} disabled={retryingCheckout} maxLength={120} onChange={(event) => setCustomerName(event.target.value)} /></div>
            <div className="field"><label htmlFor="pos-sale-note">Note (optional)</label><textarea id="pos-sale-note" value={note} disabled={retryingCheckout} maxLength={500} rows={2} onChange={(event) => setNote(event.target.value)} /></div>
            <SaleTotals totals={quote} currency={currency} estimate={estimatedSubtotal} totalEstimate={estimatedTotal} />
            {!online && <p className="operation-notice" role="status">Finalize offline to save this sale on the device. Stock and the invoice number are confirmed when it syncs.</p>}
            {online && actionPending && <p className="operation-notice" role="status">Pending confirmation — the sale is not complete until the server confirms it.</p>}
            {actionError && <p className="form-status" role="alert">{actionError}</p>}
            <div className="actions sale-actions"><button className="button" type="button" onClick={close} disabled={retryingCheckout}>Back to cart</button><button className="button primary" type="submit" disabled={!online ? !formValid : retryingCheckout || !quote}>{online ? retryingCheckout ? 'Retry confirmation' : actionPending ? 'Sending…' : 'Complete sale' : 'Finalize offline'}</button></div>
          </fieldset>
        </form>
      </SaleDialog>}
      {modal === 'hold' && <SaleDialog id="hold-title" title="Hold sale" tone="hold" onClose={close}>
        <p>A held sale can be resumed at this location. Stock remains available to other sales.</p>
        <form className="sale-dialog-form" onSubmit={hold}>
          <div className="field"><label htmlFor="hold-label">Label (optional)</label><input data-initial-focus id="hold-label" value={holdLabel} maxLength={80} onChange={(event) => setHoldLabel(event.target.value)} /></div>
          <div className="field"><label htmlFor="hold-note">Note (optional)</label><textarea id="hold-note" value={holdNote} maxLength={500} rows={2} onChange={(event) => setHoldNote(event.target.value)} /></div>
          {actionError && <p className="form-status" role="alert">{actionError}</p>}
          <div className="actions sale-actions"><button className="button" type="button" onClick={close} disabled={actionPending}>Cancel</button><button type="submit" className="button sale-hold" disabled={actionPending}>{actionPending ? 'Holding…' : 'Hold sale'}</button></div>
        </form>
      </SaleDialog>}
      {modal === 'held' && <SaleDialog id="held-title" title="Held sales" tone="hold" onClose={close}>
        <SalesLoad loading={heldList.loading} error={heldList.error} retry={heldList.refresh} />
        <WorkspacePagination navigation={heldList.pagination} items="held sales" />
        {heldList.data && !heldList.data.carts.length && <p className="operation-notice">No held sales at this location.</p>}
        <ul className="sale-held-list">{heldList.data?.carts.map((item) => <li key={item._id}>
          <strong>{item.label || 'Held sale'}</strong>
          <p>{formatSaleDate(item.createdAt)} · {item.itemCount} {item.itemCount === 1 ? 'item' : 'items'}</p>
          {item.note && <p>{item.note}</p>}
          <div className="actions sale-actions"><button type="button" className="button sale-hold" disabled={actionPending} onClick={() => resume(item._id)}>Resume</button><button type="button" className="button remove" disabled={actionPending} onClick={() => discard(item._id)}>Discard</button></div>
        </li>)}</ul>
        {actionError && <p className="form-status" role="alert">{actionError}</p>}
        <button className="button" type="button" data-initial-focus onClick={close} disabled={actionPending}>Close</button>
      </SaleDialog>}
    </div>
  )
}
