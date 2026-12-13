import { useEffect, useState } from 'react'
import { AuthRequestError, workspaceMutation, workspaceRequest } from './auth'
import type { Workspace } from './auth'
import { conflictItems } from './sales-client'
import type { Invoice, Payment, Quote, StockIssue } from './sales-client'
import { notifyError, notifySuccess } from './toast'

/** A sale finalized on this device that the server has not confirmed yet. */
export type PendingSaleLine = {
  skuId: string
  skuCode: string
  productName: string
  variantLabel?: string
  unitPriceMinor: number
  available?: number
  quantity: number
  discountMinor: number
}

export type PendingSaleStatus = 'pending' | 'syncing' | 'conflict' | 'failed'

export type PendingSale = {
  requestId: string
  locationId: string
  locationName: string
  items: PendingSaleLine[]
  discountMinor: number
  paymentMethod: Payment
  customerName: string
  note: string
  heldId?: string
  createdAt: string
  /** Locally estimated total. The server prices the sale again when it syncs. */
  totalMinor: number
  currency: string
  status: PendingSaleStatus
  error?: string
  issues?: StockIssue[]
}

export const queueEvent = 'linkory-pos-queue'
export const syncedEvent = 'linkory-pos-synced'
export type SyncedSale = { invoice: Invoice; requestId: string }
const storagePrefix = 'linkory.pos.'
const syncRetryNotice = 'Waiting to sync. This sale stays on this device until the server confirms it.'
const retryDelayMs = 15_000

export function saleQueueKey(session: Workspace) {
  return `${storagePrefix}queue.${session.shop.id}.${session.user.id}`
}

/** The local placeholder shown until the server assigns the real invoice number. */
export function localInvoiceNumber(requestId: string) {
  return `LOCAL-${requestId}`
}

function isPendingSale(value: unknown): value is PendingSale {
  if (!value || typeof value !== 'object') return false
  const sale = value as Partial<PendingSale>
  return typeof sale.requestId === 'string' && typeof sale.locationId === 'string' &&
    Array.isArray(sale.items) && typeof sale.paymentMethod === 'string' &&
    (sale.status === 'pending' || sale.status === 'syncing' || sale.status === 'conflict' || sale.status === 'failed')
}

export function readQueue(key: string): PendingSale[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]')
    return Array.isArray(value) ? value.filter(isPendingSale) : []
  } catch {
    return []
  }
}

function writeQueue(key: string, queue: PendingSale[]) {
  try {
    sessionStorage.setItem(key, JSON.stringify(queue))
  } catch { /* The queue still lives in memory for this page view. */ }
  window.dispatchEvent(new Event(queueEvent))
}

export function enqueuePendingSale(key: string, sale: PendingSale) {
  const queue = readQueue(key)
  const existing = queue.findIndex(({ requestId }) => requestId === sale.requestId)
  writeQueue(key, existing === -1
    ? [...queue, sale]
    : queue.map((entry) => entry.requestId === sale.requestId ? sale : entry))
}

export function updatePendingSale(key: string, requestId: string, changes: Partial<PendingSale>) {
  writeQueue(key, readQueue(key).map((sale) => sale.requestId === requestId ? { ...sale, ...changes } : sale))
}

export function removePendingSale(key: string, requestId: string) {
  writeQueue(key, readQueue(key).filter((sale) => sale.requestId !== requestId))
}

export function retryPendingSale(key: string, requestId: string) {
  updatePendingSale(key, requestId, { status: 'pending', error: undefined, issues: [] })
}

/** Clear every POS key for this tab when the user signs out. */
export function clearPosStorage() {
  try {
    for (const storageKey of Object.keys(sessionStorage)) {
      if (storageKey.startsWith(storagePrefix)) sessionStorage.removeItem(storageKey)
    }
  } catch { /* Storage may be unavailable in private browsing. */ }
}

export function useOnlineStatus() {
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const reconnect = () => setOnline(true)
    const disconnect = () => setOnline(false)
    window.addEventListener('online', reconnect)
    window.addEventListener('offline', disconnect)
    return () => {
      window.removeEventListener('online', reconnect)
      window.removeEventListener('offline', disconnect)
    }
  }, [])
  return online
}

export function usePendingSales(key: string) {
  const [sales, setSales] = useState<PendingSale[]>(() => readQueue(key))
  useEffect(() => {
    const update = () => setSales(readQueue(key))
    update()
    window.addEventListener(queueEvent, update)
    return () => window.removeEventListener(queueEvent, update)
  }, [key])
  return sales
}

const running = new Map<string, Promise<void>>()
const timers = new Map<string, number>()

/** A dropped connection, an expired sign-in, or a busy server is worth retrying. */
function retryable(error: unknown) {
  if (!(error instanceof AuthRequestError)) return true
  return error.status === 401 || error.status === 429 || error.status >= 500
}

function salePayload(sale: PendingSale) {
  return {
    locationId: sale.locationId,
    items: sale.items.map(({ skuId, quantity, discountMinor }) => ({ skuId, quantity, discountMinor })),
    discountMinor: sale.discountMinor,
  }
}

async function confirmSale(sale: PendingSale): Promise<Invoice> {
  const quote = await workspaceRequest<Quote>('/sales/quote', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(salePayload(sale)),
  })
  const body = {
    ...salePayload(sale), paymentMethod: sale.paymentMethod, customerName: sale.customerName, note: sale.note,
    quoteId: quote.quoteId, requestId: sale.requestId, ...(sale.heldId && { heldId: sale.heldId }),
  }
  try {
    return await workspaceMutation<Invoice>('/sales', 'POST', body)
  } catch (error) {
    // Prices or tax can move between the quote above and this post. Retry once with the
    // revised quote; the request ID makes the replay safe.
    const revised = (error instanceof AuthRequestError && error.code === 'QUOTE_CHANGED'
      ? (error.details as { quote?: Quote } | undefined)?.quote : undefined)
    if (!revised || revised.quoteId === quote.quoteId) throw error
    return await workspaceMutation<Invoice>('/sales', 'POST', { ...body, quoteId: revised.quoteId })
  }
}

/**
 * Send queued sales when the connection returns. Each sale is quoted again so the server prices
 * it with current tax and stock, then posted with its original request ID so a retry cannot
 * create a second sale.
 */
export function syncPendingSales(key: string): Promise<void> {
  const active = running.get(key)
  if (active) return active
  const timer = timers.get(key)
  if (timer) { window.clearTimeout(timer); timers.delete(key) }
  // Register the task before the drain starts: status writes dispatch queue events that
  // would otherwise start a second drain before this one is recorded.
  const task = Promise.resolve().then(() => drainQueue(key)).finally(() => {
    if (running.get(key) === task) running.delete(key)
  })
  running.set(key, task)
  return task
}

function scheduleRetry(key: string) {
  if (!navigator.onLine || timers.has(key)) return
  if (!readQueue(key).some(({ status }) => status === 'pending')) return
  timers.set(key, window.setTimeout(() => { timers.delete(key); void syncPendingSales(key) }, retryDelayMs))
}

async function drainQueue(key: string) {
  if (!navigator.onLine) return
  for (const sale of readQueue(key)) {
    // A conflict waits for the cashier to review the cart. A failed sale waits for a manual retry.
    if (sale.status === 'conflict' || sale.status === 'failed') continue
    updatePendingSale(key, sale.requestId, { status: 'syncing', error: undefined, issues: [] })
    try {
      const invoice = await confirmSale(sale)
      removePendingSale(key, sale.requestId)
      notifySuccess(`Offline sale ${invoice.invoiceNumber} synced.`)
      window.dispatchEvent(new CustomEvent<SyncedSale>(syncedEvent, { detail: { invoice, requestId: sale.requestId } }))
    } catch (error) {
      const issues = conflictItems(error)
      if (issues.length) {
        updatePendingSale(key, sale.requestId, {
          status: 'conflict', issues,
          error: 'Stock changed. Review your cart before this sale can sync.',
        })
        notifyError('Stock changed. Review the affected offline sale.')
        continue
      }
      if (!retryable(error)) {
        updatePendingSale(key, sale.requestId, {
          status: 'failed', issues: [],
          error: error instanceof Error ? error.message : 'The server rejected this sale. Review it in the register.',
        })
        continue
      }
      // A dropped connection or a busy server keeps the sale queued for the next attempt.
      updatePendingSale(key, sale.requestId, { status: 'pending', issues: [], error: syncRetryNotice })
      break
    }
  }
  scheduleRetry(key)
}

/** Runs in the workspace shell so queued sales sync on any page, not only the register. */
export function useOfflineSync(key: string) {
  useEffect(() => {
    const trigger = () => { if (navigator.onLine) void syncPendingSales(key) }
    window.addEventListener('online', trigger)
    window.addEventListener(queueEvent, trigger)
    trigger()
    return () => {
      window.removeEventListener('online', trigger)
      window.removeEventListener(queueEvent, trigger)
    }
  }, [key])
}
