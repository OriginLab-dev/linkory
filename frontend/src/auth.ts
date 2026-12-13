import { startTransition, useCallback, useEffect, useRef, useState } from 'react'
import { navigate } from './router'

export type Workspace = {
  type: 'workspace'
  user: { id: string; fullName: string }
  shop: { id: string; displayName: string; shopCode?: string; locationCount: number }
  membership: { role: 'owner' | 'worker'; preset?: 'cashier' | 'inventory'; permissions: Record<string, boolean>; assignedLocationIds: string[] }
}

export type AuthSession = Workspace | { type: 'first_password' } |
  { type: 'workspace_selection'; shops: { id: string; displayName: string }[] }

export class AuthRequestError extends Error {
  readonly status: number
  readonly code?: string
  readonly details: unknown

  constructor(message: string, status: number, code?: string, details?: unknown) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

async function request<T>(route: string, options: RequestInit) {
  const unavailable = 'Account services are temporarily unavailable. Try again shortly.'
  const response = await fetch('/api/' + route, options).catch(() => { throw new Error(unavailable) })
  if (response.status === 204) return undefined as T
  const json = await response.json().catch(() => undefined)
  if (!response.ok || !json) {
    if (response.status === 401 && route.startsWith('workspace') && window.location.pathname.startsWith('/app')) {
      navigate('/login', { replace: true })
    }
    throw new AuthRequestError(typeof json?.message === 'string' ? json.message : unavailable, response.status, json?.code, json?.details)
  }
  return json as T
}

export function authPost<T>(route: string, values = {}) {
  return request<T>('auth/' + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(values),
  })
}

export function authGet<T>(route: string) {
  return request<T>('auth/' + route, {})
}

export function workspaceGet<T>(settings = false) {
  return request<T>(settings ? 'workspace/settings' : 'workspace', {})
}

export function workspaceRequest<T>(route: string, options: RequestInit = {}) {
  return request<T>('workspace' + route, options)
}

export function workspaceMutation<T>(route: string, method: 'POST' | 'PATCH', values: unknown) {
  return workspaceRequest<T>(route, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(values),
  }).then((result) => {
    if (/^\/(?:products(?:\/|$)|stock\/(?:opening|adjustments)$|stock\/counts\/[^/]+\/post$|receipts$|sales(?:$|\/[^/]+\/returns$)|transfers\/[^/]+\/(?:dispatch|receive)$)/.test(route)) {
      window.dispatchEvent(new Event('linkory-stock-updated'))
    }
    return result
  })
}

export function useWorkspaceQuery<T>(route: string | null) {
  const [attempt, setAttempt] = useState(0)
  const [snapshot, setSnapshot] = useState<{ route: string; attempt: number; value?: T; error?: string; status?: number }>()
  const refresh = useCallback(() => setAttempt((count) => count + 1), [])
  useEffect(() => {
    if (!route) return
    const controller = new AbortController()
    workspaceRequest<T>(route, { signal: controller.signal }).then((value) => {
      if (!controller.signal.aborted) setSnapshot({ route, attempt, value })
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setSnapshot({ route, attempt, error: error instanceof Error ? error.message : 'Could not load this page.',
          status: error instanceof AuthRequestError ? error.status : undefined })
      }
    })
    return () => controller.abort()
  }, [route, attempt])
  const active = snapshot?.route === route && snapshot.attempt === attempt ? snapshot : undefined
  return { data: active?.value, latestData: snapshot?.value, error: active?.error, status: active?.status, loading: route !== null && !active, refresh }
}

type PageResult = { nextCursor?: string }

export function useWorkspacePage<T>(route: string | null) {
  const [state, setState] = useState<{ route: string | null; cursors: string[] }>({ route, cursors: [] })
  const cursors = state.route === route ? state.cursors : []
  useEffect(() => {
    startTransition(() => setState((current) => current.route === route ? current : { route, cursors: [] }))
  }, [route])
  const cursor = cursors.at(-1)
  const page = useWorkspaceQuery<T & PageResult>(route && cursor
    ? `${route}${route.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}`
    : route)
  const nextCursor = page.data?.nextCursor
  return {
    ...page,
    pagination: {
      canPrevious: cursors.length > 0,
      canNext: Boolean(nextCursor),
      previous: () => setState({ route, cursors: cursors.slice(0, -1) }),
      next: () => { if (nextCursor) setState({ route, cursors: [...cursors, nextCursor] }) },
    },
  }
}

export function useSession() {
  const [session, setSession] = useState<AuthSession | null>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    request<AuthSession>('auth/me', {}).then((session) => {
      if (active) setSession(session)
    }).catch((error: unknown) => {
      if (!active) return
      if (error instanceof AuthRequestError && error.status === 401) setSession(null)
      else setError(error instanceof Error ? error.message : 'Could not check your session.')
    })
    return () => { active = false }
  }, [attempt])

  return { session, error, retry: () => { setError(''); setAttempt(attempt + 1) } }
}

export function useAuthAction() {
  const lock = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function run(action: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setPending(true)
    setError('')
    try {
      await action()
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Something went wrong. Try again.')
    } finally {
      lock.current = false
      setPending(false)
    }
  }

  return { pending, error, setError, run }
}
