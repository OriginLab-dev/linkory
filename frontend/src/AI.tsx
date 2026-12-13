import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AuthRequestError } from './auth'
import type { Workspace } from './auth'
import {
  askAIStream,
  fetchReorderAlerts,
  formatMajorMoney,
  sendAIFeedback,
  snoozeReorderAlert,
} from './sales-client'
import type {
  AIAnswer,
  AIFigures,
  AIHistoryTurn,
  AIScope,
  AISource,
  AIPeriod,
  AskRequest,
  ReorderAlertItem,
} from './sales-client'
import './Operations.css'

type Location = { id: string; name: string }
type PeriodChoice = 'week' | 'month' | 'custom'
type StreamFiguresPreview = {
  figures?: AIFigures
  period: AIPeriod
  scope: AIScope
  sources: AISource[]
  hasData: boolean
}

const suggestions = [
  { label: 'Top sellers this week', question: 'Which products sold the most this week?', period: 'week' as const },
  { label: 'Busiest day and time', question: 'What was my busiest day and time this week?', period: 'week' as const },
  { label: 'Sales vs last week', question: 'How did sales change versus last week?', period: 'week' as const },
  { label: 'Fast sellers below reorder', question: 'Which fast sellers are below reorder level?', period: 'week' as const },
  { label: 'Net sales and margin this month', question: 'What were my net sales and gross margin this month?', period: 'month' as const },
]

const summaryQuestion = 'Summarize this week. Mention the top sellers, the busiest day and time, the sales change versus last week, and any fast sellers below reorder level.'

function dayValue(offsetDays: number) {
  const date = new Date()
  date.setDate(date.getDate() + offsetDays)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function useAsk() {
  const [answer, setAnswer] = useState<AIAnswer>()
  const [preview, setPreview] = useState<StreamFiguresPreview>()
  const [statusNote, setStatusNote] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [limited, setLimited] = useState('')
  const [unavailable, setUnavailable] = useState(false)
  const [forbidden, setForbidden] = useState(false)
  const serial = useRef(0)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => () => {
    controllerRef.current?.abort()
  }, [])

  function cancel() {
    serial.current += 1
    controllerRef.current?.abort()
    controllerRef.current = null
    setPending(false)
    setStatusNote('')
  }

  async function ask(request: AskRequest): Promise<AIAnswer | undefined> {
    const id = ++serial.current
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller

    setPending(true)
    setStatusNote('Loading verified figures…')
    setError('')
    setLimited('')
    setUnavailable(false)
    setForbidden(false)
    setAnswer(undefined)
    setPreview(undefined)
    try {
      const result = await askAIStream(request, {
        signal: controller.signal,
        onFigures: (partial) => {
          if (id !== serial.current) return
          setPreview(partial)
          setStatusNote(partial.hasData ? 'Drafting & verifying explanation…' : '')
        },
        onStatus: () => {
          if (id !== serial.current) return
          setStatusNote('Verifying explanation against store figures…')
        },
      })
      if (id !== serial.current) return undefined
      setAnswer(result)
      setPreview(undefined)
      setStatusNote('')
      setPending(false)
      return result
    } catch (cause) {
      if (id !== serial.current) return undefined
      if (cause instanceof DOMException && cause.name === 'AbortError') return undefined
      setPending(false)
      setStatusNote('')
      if (cause instanceof AuthRequestError && cause.status === 403) setForbidden(true)
      else if (cause instanceof AuthRequestError && cause.status === 503) setUnavailable(true)
      else if (cause instanceof AuthRequestError && cause.code === 'AI_DAILY_LIMIT') setLimited(cause.message)
      else setError(cause instanceof Error ? cause.message : 'AI insights could not be loaded.')
      return undefined
    }
  }

  return { answer, preview, statusNote, pending, error, limited, unavailable, forbidden, ask, cancel }
}

type AskState = ReturnType<typeof useAsk>

function SourceList({ sources }: { sources: AISource[] }) {
  return <ul className="ai-sources" aria-label="Source reports">
    {sources.map((source) => <li key={source.url}><a href={source.url}>{source.label}</a></li>)}
  </ul>
}

function formatChange(percent: number | null) {
  if (percent === null) return 'No prior-period baseline'
  return `${percent >= 0 ? '+' : ''}${percent}% vs prior period`
}

function FiguresPanel({ figures }: { figures: AIFigures }) {
  const { current, currency, topProducts, dailyTrend, busiestDay, busiestHour, fastSellersBelowReorder, paymentMix, slowStock, inventoryValue, branchComparison } = figures
  const maxTrend = dailyTrend && dailyTrend.length > 0 ? Math.max(...dailyTrend.map((d) => d.netSales), 1) : 1
  const maxProduct = topProducts.length > 0 ? Math.max(...topProducts.map((p) => p.revenue), 1) : 1

  return <div className="ai-figures" aria-label="Verified store figures">
    <div className="ai-kpis">
      <div className="operation-kpi-card">
        <p className="operation-kpi-label">Net sales</p>
        <p className="operation-kpi-value">{formatMajorMoney(current.netSales, currency)}</p>
        <p className="operation-kpi-meta">{formatChange(figures.salesChangePercent)}</p>
      </div>
      <div className="operation-kpi-card">
        <p className="operation-kpi-label">Invoices · Avg sale</p>
        <p className="operation-kpi-value">{current.invoices}</p>
        <p className="operation-kpi-meta">Avg {formatMajorMoney(current.averageSale, currency)}</p>
      </div>
      <div className={`operation-kpi-card${current.refunded > 0 ? ' warn' : ''}`}>
        <p className="operation-kpi-label">Refunds</p>
        <p className="operation-kpi-value">{formatMajorMoney(current.refunded, currency)}</p>
        <p className="operation-kpi-meta">{current.refundRatePercent !== null ? `${current.refundRatePercent}% of net sales` : 'No sales baseline'}</p>
      </div>
      <div className="operation-kpi-card">
        <p className="operation-kpi-label">{current.grossMargin !== null ? 'Gross margin' : 'Tax & discounts'}</p>
        <p className="operation-kpi-value">
          {current.grossMargin !== null ? formatMajorMoney(current.grossMargin, currency) : formatMajorMoney(current.tax, currency)}
        </p>
        <p className="operation-kpi-meta">
          {current.grossMargin !== null
            ? `COGS ${formatMajorMoney(current.costOfGoods ?? 0, currency)}`
            : `Discounts ${formatMajorMoney(current.discounts, currency)}`}
        </p>
      </div>
    </div>

    <div className="ai-detail-grid">
      {dailyTrend && dailyTrend.length > 1 && <section className="ai-chart-card" aria-label="Sales trend chart">
        <h3>Daily net sales trend</h3>
        <ul className="ai-bar-list">
          {dailyTrend.slice(-10).map((day) => (
            <li className="ai-bar-row" key={day.date}>
              <div className="ai-bar-head">
                <span className="ai-bar-name">{day.date} ({day.invoices})</span>
                <span className="ai-bar-value">{formatMajorMoney(day.netSales, currency)}</span>
              </div>
              <div className="ai-bar-track" aria-hidden="true">
                <div className="ai-bar-fill" style={{ width: `${Math.max(4, Math.round((day.netSales / maxTrend) * 100))}%` }} />
              </div>
            </li>
          ))}
        </ul>
      </section>}

      {topProducts.length > 0 && <section className="ai-chart-card" aria-label="Top products chart">
        <h3>Top products by revenue</h3>
        <ul className="ai-bar-list">
          {topProducts.slice(0, 5).map((item) => (
            <li className="ai-bar-row" key={item.skuCode}>
              <div className="ai-bar-head">
                <span className="ai-bar-name">{item.productName} ({item.skuCode}) · {item.unitsSold} units</span>
                <span className="ai-bar-value">{formatMajorMoney(item.revenue, currency)}</span>
              </div>
              <div className="ai-bar-track" aria-hidden="true">
                <div className="ai-bar-fill" style={{ width: `${Math.max(4, Math.round((item.revenue / maxProduct) * 100))}%` }} />
              </div>
            </li>
          ))}
        </ul>
      </section>}
    </div>

    <div className="ai-detail-grid">
      {(busiestDay || busiestHour || inventoryValue || slowStock) && <section className="ai-chart-card">
        <h3>Operational highlights</h3>
        <ul className="ai-detail-list">
          {busiestDay && <li>
            <div><strong>Busiest day</strong><div>{busiestDay.date} ({busiestDay.invoices} invoices)</div></div>
            <strong>{formatMajorMoney(busiestDay.netSales, currency)}</strong>
          </li>}
          {busiestHour && <li>
            <div><strong>Busiest hour</strong><div>{busiestHour.hour}</div></div>
            <strong>{formatMajorMoney(busiestHour.netSales, currency)}</strong>
          </li>}
          {inventoryValue && <li>
            <div>
              <strong>Inventory value</strong>
              <div>{inventoryValue.totalStockedSkuCount} stocked SKUs · {inventoryValue.basisNote}</div>
            </div>
            <strong>
              {inventoryValue.costBasis !== null
                ? `${formatMajorMoney(inventoryValue.costBasis, currency)} cost`
                : `${formatMajorMoney(inventoryValue.retailBasis, currency)} retail`}
            </strong>
          </li>}
          {slowStock && <li>
            <div><strong>Slow/dead stock (30d)</strong><div>Stocked SKUs with zero units sold in 30 days</div></div>
            <strong>{slowStock.count30DayZeroSales}</strong>
          </li>}
        </ul>
      </section>}

      {((paymentMix && paymentMix.length > 0) || (branchComparison && branchComparison.length > 1)) && <section className="ai-chart-card">
        <h3>Payment mix & branches</h3>
        <ul className="ai-detail-list">
          {paymentMix?.map((mix) => <li key={mix.payment}>
            <div><strong>{mix.payment.toUpperCase()}</strong><div>{mix.invoices} invoices</div></div>
            <strong>{formatMajorMoney(mix.amount, currency)}</strong>
          </li>)}
          {branchComparison && branchComparison.length > 1 && branchComparison.map((branch) => (
            <li key={branch.locationId}>
              <div><strong>{branch.locationName}</strong><div>{branch.invoices} invoices</div></div>
              <strong>{formatMajorMoney(branch.netSales, currency)}</strong>
            </li>
          ))}
        </ul>
      </section>}
    </div>

    {fastSellersBelowReorder.length > 0 && <section className="ai-chart-card">
      <h3>Fast sellers below reorder level</h3>
      <ul className="ai-detail-list">
        {fastSellersBelowReorder.map((item) => (
          <li key={item.skuCode}>
            <div>
              <strong>{item.productName}</strong>
              <div>
                {item.skuCode} · {item.onHand} on hand · reorder at {item.reorderLevel} ·{' '}
                {item.daysOfStockRemaining === null || item.daysOfStockRemaining === undefined
                  ? '∞ days left'
                  : `${item.daysOfStockRemaining} days left`}
              </div>
            </div>
            {item.suggestedReorderQty !== undefined && (
              <span className="stock-badge low">Est. reorder {item.suggestedReorderQty}</span>
            )}
          </li>
        ))}
      </ul>
    </section>}
  </div>
}

function FeedbackControls({ result }: { result: AIAnswer }) {
  const [rating, setRating] = useState<'up' | 'down' | null>(null)
  const [status, setStatus] = useState('')

  if (!result.hasData || !result.answerId) return null

  async function submitFeedback(choice: 'up' | 'down') {
    if (!result.answerId) return
    setRating(choice)
    setStatus('')
    try {
      await sendAIFeedback({
        answerId: result.answerId,
        rating: choice,
        fallback: result.fallback === true,
        locationId: result.scope.locationId,
      })
      setStatus('Feedback saved.')
    } catch {
      setStatus('Could not save feedback.')
    }
  }

  return <div className="ai-feedback" aria-label="Rate this answer">
    <button
      className={`button${rating === 'up' ? ' primary' : ''}`}
      type="button"
      aria-pressed={rating === 'up'}
      onClick={() => void submitFeedback('up')}
    >
      Helpful
    </button>
    <button
      className={`button${rating === 'down' ? ' primary' : ''}`}
      type="button"
      aria-pressed={rating === 'down'}
      onClick={() => void submitFeedback('down')}
    >
      Not helpful
    </button>
    {status && <span className="operation-hint" role="status">{status}</span>}
  </div>
}

function AnswerPanel({ result, label }: { result: AIAnswer; label: string }) {
  return <div className="ai-answer-block" role="region" aria-label={label}>
    {result.fallback && (
      <p className="operation-notice" role="status">
        Generated from verified store figures while the AI explanation service is unavailable.
      </p>
    )}
    {result.hasData
      ? <p className="ai-answer" dir="auto">{result.answer}</p>
      : <p className="operation-notice" role="status">No sales or stock data for this period. Try a different date range.</p>}
    {result.hasData && result.figures && <FiguresPanel figures={result.figures} />}
    <p className="ai-meta">
      <span className="stock-badge in_stock">{result.scope.locationName}</span>
      <span>{result.scope.userScoped ? 'Your sales and assigned locations' : 'Shop-wide'}</span>
      <span>{result.period.from} to {result.period.to} · {result.period.timeZone}</span>
    </p>
    <FeedbackControls key={result.answerId ?? result.answer} result={result} />
    <SourceList sources={result.sources} />
  </div>
}

function AskStatus({ state, onRetry }: { state: AskState; onRetry: () => void }) {
  if (state.pending) {
    return <div className="ai-answer-block" role="status">
      <div className="ai-feedback">
        <p className="operation-hint">{state.statusNote || 'Thinking…'}</p>
        <button className="button" type="button" onClick={state.cancel}>Cancel</button>
      </div>
      {state.preview?.hasData && state.preview.figures && <FiguresPanel figures={state.preview.figures} />}
    </div>
  }
  if (state.unavailable) return <div>
    <p className="form-status" role="alert">AI insights are temporarily unavailable. Try again later.</p>
    <button className="button" type="button" onClick={onRetry}>Try again</button>
  </div>
  if (state.limited) return <p className="form-status" role="alert">{state.limited}</p>
  if (state.error) return <div>
    <p className="form-status" role="alert">{state.error}</p>
    <button className="button" type="button" onClick={onRetry}>Try again</button>
  </div>
  return null
}

export function AIPage({ session, locationId }: {
  session: Workspace; locationId: string; locations: Location[]
}) {
  const allowed = session.membership.role === 'owner' || session.membership.permissions.aiInsights === true
  const summary = useAsk()
  const answer = useAsk()
  const [period, setPeriod] = useState<PeriodChoice>('week')
  const [from, setFrom] = useState(() => dayValue(-6))
  const [to, setTo] = useState(() => dayValue(0))
  const [question, setQuestion] = useState('')
  const [history, setHistory] = useState<AIHistoryTurn[]>([])
  const [summaryKey, setSummaryKey] = useState('')
  const [reorderAlerts, setReorderAlerts] = useState<ReorderAlertItem[]>([])
  const invalidRange = period === 'custom' && (!from || !to || from > to)
  const summaryRequest: AskRequest = {
    question: summaryQuestion,
    period,
    locationId,
    ...(period === 'custom' && { from, to }),
  }
  const summaryScopeKey = `${locationId}|${period}|${period === 'custom' ? `${from}|${to}` : ''}`
  const summaryTitle = period === 'week' ? 'This week at a glance'
    : period === 'month' ? 'This month at a glance' : 'Custom range at a glance'
  const summaryLabel = period === 'week' ? 'Weekly summary answer'
    : period === 'month' ? 'Monthly summary answer' : 'Custom range summary answer'

  useEffect(() => {
    if (!allowed || invalidRange || summaryKey === summaryScopeKey) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- records the scope that was requested, not derived state
    setSummaryKey(summaryScopeKey)
    void summary.ask(summaryRequest)
    // The summary reloads when the active branch or selected period changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed, invalidRange, summaryScopeKey])

  useEffect(() => {
    if (!allowed) return
    let active = true
    fetchReorderAlerts(locationId || undefined)
      .then((res) => {
        if (active) setReorderAlerts(res.alerts)
      })
      .catch(() => {
        if (active) setReorderAlerts([])
      })
    return () => { active = false }
  }, [allowed, locationId])

  if (!allowed || summary.forbidden || answer.forbidden) {
    return <section className="workspace-card staff-denied" role="alert">
      <h2>AI insights not available</h2>
      <p>Your shop owner has not granted you AI insights access.</p>
      <a className="button primary" href="/app">Back to overview</a>
    </section>
  }

  async function askWithHistory(req: AskRequest, keepHistory: boolean) {
    const activeHistory = keepHistory ? history.slice(-6) : []
    const result = await answer.ask({
      ...req,
      ...(activeHistory.length > 0 && { history: activeHistory }),
    })
    if (result && result.hasData) {
      const nextTurns: AIHistoryTurn[] = [
        ...activeHistory,
        { role: 'user' as const, content: req.question.slice(0, 500) },
        { role: 'assistant' as const, content: result.answer.slice(0, 500) },
      ].slice(-6)
      setHistory(nextTurns)
    }
  }

  function runSuggestion(suggestion: typeof suggestions[number]) {
    setQuestion(suggestion.question)
    setPeriod(suggestion.period)
    setHistory([])
    void askWithHistory({ question: suggestion.question, period: suggestion.period, locationId }, false)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!question.trim() || invalidRange) return
    void askWithHistory({
      question: question.trim(),
      period,
      locationId,
      ...(period === 'custom' && { from, to }),
    }, true)
  }

  async function handleSnooze(alert: ReorderAlertItem) {
    try {
      await snoozeReorderAlert(alert.skuId, alert.locationId, 24)
      setReorderAlerts((prev) => prev.filter((item) => item.skuId !== alert.skuId))
    } catch {
      // Keep alert visible if snooze fails.
    }
  }

  return <section className="staff-stack" aria-label="AI insights">
    <section className="workspace-card" aria-labelledby="ai-summary-title">
      <h2 id="ai-summary-title">{summaryTitle}</h2>
      <p className="operation-hint">A read-only summary of sales and stock for the active branch.</p>
      <AskStatus state={summary} onRetry={() => void summary.ask(summaryRequest)} />
      {summary.answer && <AnswerPanel result={summary.answer} label={summaryLabel} />}
    </section>

    <section className="workspace-card" aria-labelledby="ai-questions-title">
      <h2 id="ai-questions-title">Suggested questions</h2>
      <div className="ai-suggestions">
        {suggestions.map((suggestion) => <button className="button" type="button" key={suggestion.label}
          onClick={() => runSuggestion(suggestion)}>{suggestion.label}</button>)}
      </div>
    </section>

    <section className="workspace-card" aria-labelledby="ai-ask-title">
      <h2 id="ai-ask-title">Ask about sales or stock</h2>
      <p className="operation-hint">
        Ask in English, Hindi, or regional languages. Only aggregated sales and stock figures are sent to NVIDIA AI; customer details are never included.
      </p>
      {history.length > 0 && <div className="ai-thread" aria-label="Recent conversation turns">
        {history.map((turn, idx) => (
          <div className="ai-thread-turn" key={`${turn.role}-${idx}`} dir="auto">
            <strong>{turn.role === 'user' ? 'You' : 'Linkory AI'}:</strong> {turn.content}
          </div>
        ))}
        <div>
          <button className="button" type="button" onClick={() => setHistory([])}>New topic</button>
        </div>
      </div>}
      <form className="operation-filters" onSubmit={submit}>
        <label className="field">Your question
          <input type="text" value={question} maxLength={300} placeholder="Which products sold the most this week?"
            onChange={(event) => setQuestion(event.target.value)} />
        </label>
        <label className="field">Period
          <select value={period} onChange={(event) => setPeriod(event.target.value as PeriodChoice)}>
            <option value="week">This week</option>
            <option value="month">This month</option>
            <option value="custom">Custom range</option>
          </select>
        </label>
        {period === 'custom' && <>
          <label className="field">From<input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} /></label>
          <label className="field">To<input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} /></label>
        </>}
        <button className="button primary" type="submit" disabled={answer.pending || !question.trim() || invalidRange}>
          {answer.pending ? 'Thinking…' : 'Ask Linkory AI'}
        </button>
      </form>
      {invalidRange && <p className="form-status" role="alert">The end date must be on or after the start date.</p>}
      <AskStatus state={answer} onRetry={() => void askWithHistory({
        question: question.trim() || summaryQuestion, period, locationId,
        ...(period === 'custom' && { from, to }),
      }, true)} />
      {answer.answer && <AnswerPanel result={answer.answer} label="AI answer" />}
    </section>

    {reorderAlerts.length > 0 && <section className="workspace-card" aria-labelledby="ai-reorder-title">
      <h2 id="ai-reorder-title">Low-stock reorder alerts</h2>
      <p className="operation-hint">
        Suggested reorder quantities are estimates based on 30-day sales velocity and a 21-day target stock buffer. Review before creating a stock receipt.
      </p>
      <ul className="ai-detail-list">
        {reorderAlerts.slice(0, 10).map((alert) => (
          <li key={`${alert.locationId}:${alert.skuId}`}>
            <div>
              <strong>{alert.productName}{alert.variantLabel ? ` · ${alert.variantLabel}` : ''}</strong>
              <div>
                {alert.locationName} · {alert.skuCode} · {alert.onHand} on hand · reorder at {alert.reorderLevel} ·{' '}
                {alert.daysOfStockRemaining === null ? '∞ days left' : `${alert.daysOfStockRemaining}d left`} ·{' '}
                Est. reorder {alert.suggestedReorderQty}
              </div>
            </div>
            <div className="ai-reorder-actions">
              <a className="button primary" href={alert.reorderUrl}>Receive stock</a>
              <button className="button" type="button" onClick={() => void handleSnooze(alert)}>Snooze 24h</button>
            </div>
          </li>
        ))}
      </ul>
    </section>}
  </section>
}
