import { AuthRequestError, workspaceRequest } from './auth'
export { useWorkspaceQuery as useSalesQuery } from './auth'

export type Payment = 'cash' | 'card' | 'upi'
export const paymentNames: Record<Payment, string> = { cash: 'Cash', card: 'Card', upi: 'UPI' }
export type SaleStatus = 'none' | 'partial' | 'full'
export const statusNames: Record<SaleStatus, string> = { none: 'Paid', partial: 'Partially returned', full: 'Returned' }

export type Totals = {
  subtotalMinor: number
  discountMinor: number
  taxMinor: number
  totalMinor: number
  taxMode: 'inclusive' | 'exclusive'
  taxRateBps: number
  taxByRate?: { taxRateBps: number; taxMinor: number }[]
}
export type Quote = Totals & {
  quoteId: string
  currency: string
  items: { skuId: string; unitPriceMinor: number; lineTotalMinor: number; quantity: number }[]
}
export type CatalogSku = {
  _id: string
  skuCode: string
  productName: string
  variantLabel?: string
  category: string
  unit: string
  photoUrl?: string | null
  sellingPriceMinor: number
  quantity: number
  reorderLevel: number
}
export type StockIssue = {
  skuId: string
  skuCode?: string
  productName?: string
  requested: number
  available: number
  reason: 'short' | 'unavailable'
}
export type SaleSummary = {
  _id: string
  invoiceNumber: string
  cashierName: string
  paymentMethod: Payment
  totalMinor: number
  currency: string
  timeZone: string
  locationName: string
  createdAt: string
  returnStatus: SaleStatus
}
export type PersonalSalesToday = {
  currency: string
  invoices: number
  amountMinor: number
  byPayment: Partial<Record<Payment, number>>
}
export type Invoice = Omit<SaleSummary, 'currency' | 'timeZone'> & Totals & {
  customerName: string
  note: string
  refundedMinor: number
  business: { businessName: string; displayName: string; address: string; gstin: string; currency: string; timeZone: string; receiptFooter: string }
  items: {
    skuId: string; productName: string; skuCode: string; variantLabel?: string; unit: string; quantity: number; quantityMilli: number
    unitPriceMinor: number; costPriceMinor?: number; subtotalMinor: number; taxMinor: number; discountMinor: number; lineTotalMinor: number
    hsn?: string; taxRateBps?: number; returnedQuantity: number; remainingQuantity: number
  }[]
  returns: {
    _id: string; createdAt: string; actorName: string; refundTotalMinor: number
    items: { skuId: string; quantity: number; condition: 'sellable' | 'damaged'; reason: string; refundMinor: number }[]
  }[]
}

export type ReportFilters = { from?: string; to?: string; locationId?: string; format?: 'json' | 'csv' }
export type ReportTotals = {
  invoices: number; grossSalesMinor: number; netSalesMinor: number; refundedMinor: number
  discountMinor: number; taxMinor: number; costOfGoodsMinor: number | null; grossMarginMinor: number | null
  averageSaleMinor: number; hasCostData: boolean
}
export type PopularProduct = {
  skuId: string; skuCode: string; productName: string; unitsSold: number; revenueMinor: number
}
export type SalesByDay = {
  date: string; invoices: number; netSalesMinor: number; refundedMinor: number; grossMarginMinor?: number
}
export type ReportSale = {
  _id: string; date: string; invoiceNumber: string; location: string; customer: string
  paymentMethod: Payment; subtotalMinor: number; discountMinor: number; taxMinor: number; totalMinor: number
  costMinor?: number; marginMinor?: number; status: SaleStatus
}
export type ReportData = {
  period: { from: string; to: string; timeZone: string }
  from: string; to: string; currency: string; timeZone: string
  location: { id: string; name: string } | null
  totals: ReportTotals; popularProducts: PopularProduct[]; salesByDay: SalesByDay[]; sales: ReportSale[]
}
export type ReconciliationMovement = {
  _id: string; type: string; sourceType: string; sourceRef: string; quantityDelta: number; balanceAfter: number
  createdAt: string; actorName: string; note?: string
}
export type ReconciliationEntry = {
  skuId: string; skuCode: string; productName: string; variantLabel?: string
  locationId: string; locationName: string; expectedQuantity: number; currentQuantity: number
  variance: number; balanced: boolean
  countedQuantity?: number; countVariance?: number; countNumber?: string; countedAt?: string
  movements: ReconciliationMovement[]
}
export type ReconciliationData = {
  location: { id: string; name: string }; from?: string; to?: string; checkedAt: string
  skus: ReconciliationEntry[]; entries: ReconciliationEntry[]
}

export function reportQuery(filters: ReportFilters) {
  const params = new URLSearchParams()
  if (filters.from) params.set('from', filters.from)
  if (filters.to) params.set('to', filters.to)
  if (filters.locationId) params.set('locationId', filters.locationId)
  if (filters.format) params.set('format', filters.format)
  const query = params.toString()
  return query ? `?${query}` : ''
}

export function reportPath(filters: ReportFilters) {
  return '/reports' + reportQuery({ ...filters, format: undefined })
}

export function reportCsvUrl(filters: ReportFilters) {
  return '/api/workspace/reports' + reportQuery({ ...filters, format: 'csv' })
}

export function reportCsvName(from: string, to: string) {
  return `linkory-sales-report-${from.replaceAll('-', '')}-to-${to.replaceAll('-', '')}.csv`
}

export function fetchReports(filters: ReportFilters) {
  return workspaceRequest<ReportData>(reportPath(filters))
}

export async function exportReportsCSV(filters: ReportFilters): Promise<void> {
  const response = await fetch(reportCsvUrl(filters), { credentials: 'same-origin' })
  if (!response.ok) {
    const data = await response.json().catch(() => undefined) as { message?: string; code?: string } | undefined
    throw new AuthRequestError(data?.message ?? 'The CSV report could not be downloaded.', response.status, data?.code)
  }
  const disposition = response.headers.get('content-disposition') ?? ''
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ??
    reportCsvName(filters.from ?? '', filters.to ?? '')
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function fetchReconciliation(filters: { locationId: string; skuId?: string; from?: string; to?: string }) {
  const params = new URLSearchParams({ locationId: filters.locationId })
  if (filters.skuId) params.set('skuId', filters.skuId)
  if (filters.from) params.set('from', filters.from)
  if (filters.to) params.set('to', filters.to)
  return workspaceRequest<ReconciliationData>(`/reconciliation?${params}`)
}

export type AIPeriod = { from: string; to: string; timeZone: string }
export type AIScope = { locationId: string | null; locationName: string; userScoped: boolean }
export type AISource = { label: string; url: string }
export type AIFigures = {
  currency: string
  timeZone: string
  currentPeriod: { from: string; to: string }
  previousPeriod: { from: string; to: string }
  current: {
    invoices: number
    grossSales: number
    netSales: number
    refunded: number
    discounts: number
    tax: number
    averageSale: number
    costOfGoods: number | null
    grossMargin: number | null
    refundRatePercent: number | null
  }
  previous: { invoices: number; netSales: number }
  salesChangePercent: number | null
  topProducts: { productName: string; skuCode: string; unitsSold: number; revenue: number }[]
  dailyTrend?: { date: string; invoices: number; netSales: number }[]
  busiestDay: { date: string; invoices: number; netSales: number } | null
  busiestHour: { hour: string; netSales: number } | null
  fastSellersBelowReorder: {
    skuId?: string
    productName: string
    skuCode: string
    onHand: number
    reorderLevel: number
    daysOfStockRemaining?: number | null
    suggestedReorderQty?: number
    isEstimate?: boolean
  }[]
  paymentMix?: { payment: string; invoices: number; amount: number }[]
  slowStock?: {
    count30DayZeroSales: number
    items: { skuId: string; productName: string; skuCode: string; onHand: number; unitsSoldLast30Days: number }[]
  }
  inventoryValue?: {
    costBasis: number | null
    retailBasis: number
    valuedSkuCount: number
    totalStockedSkuCount: number
    basisNote: string
  }
  branchComparison?: { locationId: string; locationName: string; invoices: number; netSales: number }[]
}
export type AIAnswer = {
  answer: string
  answerId?: string
  promptVersion?: string
  fallback?: boolean
  figures?: AIFigures
  period: AIPeriod
  scope: AIScope
  sources: AISource[]
  hasData: boolean
}
export type AIHistoryTurn = { role: 'user' | 'assistant'; content: string }
export type AskRequest = {
  question: string
  period?: 'week' | 'month' | 'custom'
  from?: string
  to?: string
  locationId?: string
  history?: AIHistoryTurn[]
}
export type ReorderAlertItem = {
  skuId: string
  productId: string
  skuCode: string
  productName: string
  variantLabel?: string
  locationId: string
  locationName: string
  onHand: number
  reorderLevel: number
  daysOfStockRemaining: number | null
  suggestedReorderQty: number
  isEstimate: boolean
  type: 'out' | 'low'
  snoozed: boolean
  snoozedUntil?: string
  reorderUrl: string
  productUrl: string
}

export function askAI(request: AskRequest, signal?: AbortSignal) {
  return workspaceRequest<AIAnswer>('/ai/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    ...(signal && { signal }),
  })
}

export async function askAIStream(
  request: AskRequest,
  handlers: {
    signal?: AbortSignal
    onFigures?: (partial: { figures?: AIFigures; period: AIPeriod; scope: AIScope; sources: AISource[]; hasData: boolean }) => void
    onStatus?: (status: { stage: string; characters?: number }) => void
  } = {},
): Promise<AIAnswer> {
  const response = await fetch('/api/workspace/ai/ask/stream', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    ...(handlers.signal && { signal: handlers.signal }),
  })

  if (response.status === 404 || !(response.headers.get('content-type') ?? '').includes('text/event-stream') || !response.body) {
    return askAI(request, handlers.signal)
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let currentEvent = 'message'
  let finalAnswer: AIAnswer | undefined

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) {
          currentEvent = 'message'
          continue
        }
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim()
          continue
        }
        if (line.startsWith('data:')) {
          const raw = line.slice(5).trim()
          if (!raw) continue
          const parsed = JSON.parse(raw) as unknown
          if (currentEvent === 'figures' && handlers.onFigures) {
            handlers.onFigures(parsed as { figures?: AIFigures; period: AIPeriod; scope: AIScope; sources: AISource[]; hasData: boolean })
          } else if (currentEvent === 'status' && handlers.onStatus) {
            handlers.onStatus(parsed as { stage: string; characters?: number })
          } else if (currentEvent === 'done') {
            finalAnswer = parsed as AIAnswer
          } else if (currentEvent === 'error') {
            const err = parsed as { status?: number; code?: string; message?: string }
            throw new AuthRequestError(err.message ?? 'AI insights could not be loaded.', err.status ?? 503, err.code)
          }
        }
      }
    }
  } finally {
    reader.releaseLock()
  }

  if (!finalAnswer) {
    throw new AuthRequestError('AI response ended unexpectedly.', 503, 'AI_UNAVAILABLE')
  }
  return finalAnswer
}

export function sendAIFeedback(payload: {
  answerId: string
  rating: 'up' | 'down'
  fallback?: boolean
  locationId?: string | null
  comment?: string
}) {
  return workspaceRequest<{ ok: boolean; answerId: string; rating: 'up' | 'down' }>('/ai/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export function fetchReorderAlerts(locationId?: string) {
  const params = new URLSearchParams()
  if (locationId) params.set('locationId', locationId)
  const query = params.toString()
  return workspaceRequest<{ location: { id: string; name: string }; alerts: ReorderAlertItem[] }>(
    `/ai/reorder-alerts${query ? `?${query}` : ''}`,
  )
}

export function snoozeReorderAlert(skuId: string, locationId?: string, hours = 24) {
  return workspaceRequest<{ skuId: string; locationId: string; snoozedUntil: string }>(
    `/ai/reorder-alerts/${skuId}/snooze`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(locationId && { locationId }), hours }),
    },
  )
}

export function formatMajorMoney(amount: number, currency = 'INR') {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amount)
}

export function formatMoney(minor: number, currency = 'INR') {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(minor / 100)
}

export function formatSaleDate(value: string, timeZone?: string) {
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(value))
}

export function moneyInput(value: string) {
  if (value === '') return 0
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return NaN
  const minor = Math.round(Number(value) * 100)
  return Number.isSafeInteger(minor) ? minor : NaN
}

export function checkoutError(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback
}

export function conflictItems(error: unknown) {
  if (!(error instanceof AuthRequestError) || (error.code !== 'STOCK_CHANGED' && error.code !== 'STOCK_CONFLICT')) return []
  const details = error.details as { items?: StockIssue[] } | undefined
  return details?.items ?? []
}

export function stableRequest(
  previous: { key: string; id: string } | undefined,
  body: unknown,
) {
  const key = JSON.stringify(body)
  return previous?.key === key ? previous : { key, id: crypto.randomUUID() }
}
