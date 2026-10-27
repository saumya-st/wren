import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { request, type DeliveryStatus, type EventDetail, type EventSummary } from '../api.ts'
import { Button, Card, Code, Empty, ErrorText, HttpBadge, StatusBadge, timeAgo } from '../components/ui.tsx'
import { Link } from '../router.tsx'

const ORDER: DeliveryStatus[] = ['failed', 'pending', 'delivering', 'succeeded']

export function EventList({ appId }: { appId: string }) {
  const events = useQuery({ queryKey: ['events', appId], queryFn: () => request<EventSummary[]>(`/api/apps/${appId}/events`), refetchInterval: 3000 })
  return (
    <Card title="Events" actions={<span className="text-xs text-zinc-500">Updates every few seconds</span>}>
      {events.isLoading ? (
        <Empty>Loading…</Empty>
      ) : events.data?.length ? (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-zinc-500">
            <tr>
              <th className="pb-2 font-medium">Type</th>
              <th className="pb-2 font-medium">Deliveries</th>
              <th className="pb-2 font-medium">Id</th>
              <th className="pb-2 text-right font-medium">Sent</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {events.data.map((e) => (
              <tr key={e.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/50">
                <td className="py-2.5">
                  <Link to={`/apps/${appId}/events/${e.id}`} className="font-mono font-medium hover:text-teal-700 dark:hover:text-teal-400">
                    {e.type}
                  </Link>
                </td>
                <td className="py-2.5">
                  <div className="flex flex-wrap gap-1">
                    {ORDER.filter((s) => e.deliveries[s]).map((s) => (
                      <StatusBadge key={s} status={s} count={e.deliveries[s]} />
                    ))}
                    {Object.keys(e.deliveries).length === 0 && <span className="text-xs text-zinc-500">no endpoints</span>}
                  </div>
                </td>
                <td className="py-2.5 font-mono text-xs text-zinc-500">{e.id}</td>
                <td className="py-2.5 text-right text-xs text-zinc-500">{timeAgo(e.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty>No events yet. Send one with your API key, or use “Send test event” on the overview.</Empty>
      )}
    </Card>
  )
}

export function EventPage({ appId, eventId }: { appId: string; eventId: string }) {
  const queryClient = useQueryClient()
  const detail = useQuery({
    queryKey: ['event', appId, eventId],
    queryFn: () => request<EventDetail>(`/api/apps/${appId}/events/${eventId}`),
    refetchInterval: 3000,
  })
  const replay = useMutation({
    mutationFn: (deliveryId: string) => request(`/api/apps/${appId}/deliveries/${deliveryId}/replay`, { body: {} }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['event', appId, eventId] }),
  })

  if (detail.error) return <ErrorText error={detail.error} />
  if (!detail.data) return <Empty>Loading…</Empty>
  const { event, deliveries } = detail.data

  return (
    <div className="space-y-6">
      <div>
        <Link to={`/apps/${appId}/events`} className="text-sm text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">
          ← Events
        </Link>
        <h2 className="mt-2 font-mono text-xl font-semibold">{event.type}</h2>
        <p className="mt-1 font-mono text-xs text-zinc-500">
          {event.id} · {new Date(event.createdAt).toLocaleString()}
          {event.idempotencyKey && ` · idempotency key ${event.idempotencyKey}`}
        </p>
      </div>

      <Card title="Payload">
        <Code>{JSON.stringify(event.payload, null, 2)}</Code>
      </Card>

      {deliveries.length === 0 && <Empty>No endpoint was subscribed to this event type.</Empty>}
      {deliveries.map((d) => (
        <Card
          key={d.id}
          title={
            <span className="flex items-center gap-2">
              <StatusBadge status={d.status} />
              <span className="truncate font-mono text-xs font-normal">{d.endpointUrl}</span>
            </span>
          }
          actions={
            <Button variant="secondary" onClick={() => replay.mutate(d.id)} disabled={replay.isPending}>
              Replay
            </Button>
          }
        >
          <p className="mb-3 text-xs text-zinc-500">
            {d.status === 'pending' && `Attempt ${d.attemptCount + 1} ${timeAgo(d.nextAttemptAt)}. `}
            {d.lastError && `Last error: ${d.lastError}`}
          </p>
          <ol className="space-y-2">
            {d.attempts.map((a) => (
              <li key={a.id} className="rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="flex items-center gap-2">
                    <span className="text-xs text-zinc-500">#{a.attempt}</span>
                    <HttpBadge status={a.responseStatus} />
                    <span className="text-xs text-zinc-500">{a.durationMs} ms</span>
                  </span>
                  <span className="text-xs text-zinc-500">{new Date(a.startedAt).toLocaleTimeString()}</span>
                </div>
                {(a.error || a.responseBody) && (
                  <pre className="mt-2 max-h-32 overflow-auto font-mono text-xs whitespace-pre-wrap text-zinc-600 dark:text-zinc-400">{a.error ?? a.responseBody}</pre>
                )}
              </li>
            ))}
            {d.attempts.length === 0 && <li className="text-xs text-zinc-500">Not attempted yet.</li>}
          </ol>
        </Card>
      ))}
      <ErrorText error={replay.error} />
    </div>
  )
}
