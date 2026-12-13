import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AuthRequestError } from './auth'
import type { Workspace } from './auth'
import { askAI } from './sales-client'
import type { AIAnswer, AISource, AskRequest } from './sales-client'
import './Operations.css'

type Location = { id: string; name: string }
type PeriodChoice = 'week' | 'month' | 'custom'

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
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [limited, setLimited] = useState('')
  const [unavailable, setUnavailable] = useState(false)
  const [forbidden, setForbidden] = useState(false)
  const serial = useRef(0)

  async function ask(request: AskRequest) {
    const id = ++serial.current
    setPending(true)
    setError('')
    setLimited('')
    setUnavailable(false)
    setForbidden(false)
    setAnswer(undefined)
    try {
      const result = await askAI(request)
      if (id !== serial.current) return
      setAnswer(result)
      setPending(false)
    } catch (cause) {
      if (id !== serial.current) return
      setPending(false)
      if (cause instanceof AuthRequestError && cause.status === 403) setForbidden(true)
      else if (cause instanceof AuthRequestError && cause.status === 503) setUnavailable(true)
      else if (cause instanceof AuthRequestError && cause.code === 'AI_DAILY_LIMIT') setLimited(cause.message)
      else setError(cause instanceof Error ? cause.message : 'AI insights could not be loaded.')
    }
  }

  return { answer, pending, error, limited, unavailable, forbidden, ask }
}

type AskState = ReturnType<typeof useAsk>

function SourceList({ sources }: { sources: AISource[] }) {
  return <ul className="ai-sources" aria-label="Source reports">
    {sources.map((source) => <li key={source.url}><a href={source.url}>{source.label}</a></li>)}
  </ul>
}

function AnswerPanel({ result, label }: { result: AIAnswer; label: string }) {
  return <div className="ai-answer-block" role="region" aria-label={label}>
    {result.hasData
      ? <p className="ai-answer">{result.answer}</p>
      : <p className="operation-notice" role="status">No sales or stock data for this period. Try a different date range.</p>}
    <p className="ai-meta">
      <span className="stock-badge in_stock">{result.scope.locationName}</span>
      <span>{result.scope.userScoped ? 'Your sales and assigned locations' : 'Shop-wide'}</span>
      <span>{result.period.from} to {result.period.to} · {result.period.timeZone}</span>
    </p>
    <SourceList sources={result.sources} />
  </div>
}

function AskStatus({ state, onRetry }: { state: AskState; onRetry: () => void }) {
  if (state.pending) return <p className="operation-hint" role="status">Thinking…</p>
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
  const [summaryKey, setSummaryKey] = useState('')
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

  if (!allowed || summary.forbidden || answer.forbidden) {
    return <section className="workspace-card staff-denied" role="alert">
      <h2>AI insights not available</h2>
      <p>Your shop owner has not granted you AI insights access.</p>
      <a className="button primary" href="/app">Back to overview</a>
    </section>
  }

  function runSuggestion(suggestion: typeof suggestions[number]) {
    setQuestion(suggestion.question)
    setPeriod(suggestion.period)
    void answer.ask({ question: suggestion.question, period: suggestion.period, locationId })
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!question.trim() || invalidRange) return
    void answer.ask({
      question: question.trim(), period, locationId,
      ...(period === 'custom' && { from, to }),
    })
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
      <p className="operation-hint">Only aggregated sales and stock figures are sent to AI. Customer details are never included.</p>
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
      <AskStatus state={answer} onRetry={() => void answer.ask({
        question: question.trim() || summaryQuestion, period, locationId,
        ...(period === 'custom' && { from, to }),
      })} />
      {answer.answer && <AnswerPanel result={answer.answer} label="AI answer" />}
    </section>
  </section>
}
