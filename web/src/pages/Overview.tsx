import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { request, type Stats } from '../api.ts'
import { Button, Card, ErrorText } from '../components/ui.tsx'

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
      <p className="text-xs font-medium tracking-wide text-zinc-500 uppercase">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-zinc-500">{hint}</p>}
    </div>
  )
}

/** Attempts per hour over the last day: succeeded in teal, failed in red, stacked. */
function HourlyChart({ hourly }: { hourly: Stats['hourly'] }) {
  // The server groups by UTC hour, so the buckets here must be UTC hours too;
  // local hours never line up in time zones like India's (UTC+5:30).
  const now = new Date()
  now.setUTCMinutes(0, 0, 0)
  const hours = Array.from({ length: 24 }, (_, i) => new Date(now.getTime() - (23 - i) * 3600_000))
  const byHour = new Map(hourly.map((h) => [new Date(h.hour).getTime(), h]))
  const max = Math.max(1, ...hourly.map((h) => h.ok + h.failed))
  return (
    <div>
      <div className="flex h-32 items-end gap-1" role="img" aria-label="Delivery attempts per hour, last 24 hours">
        {hours.map((h) => {
          const row = byHour.get(h.getTime())
          const ok = row?.ok ?? 0
          const failed = row?.failed ?? 0
          return (
            <div key={h.getTime()} className="flex h-full flex-1 flex-col justify-end" title={`${h.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${ok} ok, ${failed} failed`}>
              <div className="rounded-t-sm bg-red-400 dark:bg-red-500" style={{ height: `${(failed / max) * 100}%` }} />
              <div className={`bg-teal-600 ${failed ? '' : 'rounded-t-sm'}`} style={{ height: `${(ok / max) * 100}%`, minHeight: ok ? 2 : 0 }} />
            </div>
          )
        })}
      </div>
      <div className="mt-2 flex justify-between text-xs text-zinc-500">
        <span>24h ago</span>
        <span>now</span>
      </div>
    </div>
  )
}

export function Overview({ appId }: { appId: string }) {
  const queryClient = useQueryClient()
  const stats = useQuery({ queryKey: ['stats', appId], queryFn: () => request<Stats>(`/api/apps/${appId}/stats`), refetchInterval: 5000 })
  const test = useMutation({
    mutationFn: () => request<{ deliveries: number }>(`/api/apps/${appId}/test-event`, { body: {} }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['events', appId] }),
  })
  const s = stats.data
  const rate = s?.successRate === null || s?.successRate === undefined ? '—' : `${(s.successRate * 100).toFixed(1)}%`
  const ms = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v} ms`)

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Events, 24h" value={String(s?.events ?? '—')} />
        <Stat label="Success rate" value={rate} hint={s ? `${s.attempts} attempts` : undefined} />
        <Stat label="Latency p50" value={ms(s?.latencyMs.p50)} />
        <Stat label="Latency p95" value={ms(s?.latencyMs.p95)} />
      </div>
      <Card title="Attempts per hour" actions={<span className="text-xs text-zinc-500">{s?.deliveries.pending ? `${s.deliveries.pending} waiting to retry` : ''}</span>}>
        {s && <HourlyChart hourly={s.hourly} />}
      </Card>
      <Card title="Try it">
        <p className="mb-3 text-sm text-zinc-600 dark:text-zinc-400">Send a <code className="font-mono">wren.test</code> event to every endpoint of this app.</p>
        <Button onClick={() => test.mutate()} disabled={test.isPending}>
          Send test event
        </Button>
        {test.data && <p className="mt-2 text-sm text-zinc-500">Queued for {test.data.deliveries} endpoint{test.data.deliveries === 1 ? '' : 's'}.</p>}
        <ErrorText error={test.error} />
      </Card>
    </div>
  )
}
