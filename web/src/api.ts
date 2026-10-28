// Types mirror the server's JSON responses.

export interface User {
  id: string
  email: string
  /** A throwaway account from "Explore a live demo". */
  demo: boolean
}

export interface Config {
  demo: boolean
}

export interface App {
  id: string
  name: string
  createdAt: string
}

export interface ApiKey {
  id: string
  prefix: string
  createdAt: string
  lastUsedAt: string | null
}

export interface Endpoint {
  id: string
  url: string
  description: string
  secret: string
  eventTypes: string[]
  disabled: boolean
  disabledReason: string | null
  createdAt: string
}

export type DeliveryStatus = 'pending' | 'delivering' | 'succeeded' | 'failed'

export interface EventSummary {
  id: string
  type: string
  payload: unknown
  idempotencyKey: string | null
  createdAt: string
  deliveries: Partial<Record<DeliveryStatus, number>>
}

export interface Attempt {
  id: string
  attempt: number
  startedAt: string
  durationMs: number
  responseStatus: number | null
  responseBody: string | null
  error: string | null
}

export interface Delivery {
  id: string
  endpointId: string
  endpointUrl: string
  status: DeliveryStatus
  attemptCount: number
  nextAttemptAt: string
  lastError: string | null
  createdAt: string
  completedAt: string | null
  attempts: Attempt[]
}

export interface EventDetail {
  event: Omit<EventSummary, 'deliveries'>
  deliveries: Delivery[]
}

export interface Stats {
  events: number
  attempts: number
  successRate: number | null
  latencyMs: { p50: number | null; p95: number | null }
  deliveries: Partial<Record<DeliveryStatus, number>>
  hourly: { hour: string; ok: number; failed: number }[]
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: init.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: 'same-origin',
  })
  const data = res.status === 204 ? null : await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`)
  return data as T
}
