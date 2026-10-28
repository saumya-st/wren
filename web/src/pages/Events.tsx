import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { request, type DeliveryStatus, type EventDetail, type EventSummary } from '../api.ts'
import { Button, Card, Code, Empty, ErrorText, HttpBadge, StatusBadge, timeAgo } from '../components/ui.tsx'
import { Link } from '../router.tsx'

const ORDER: DeliveryStatus[] = ['failed', 'pending', 'delivering', 'succeeded']
const PAGE = 50

const FILTERS = [
  ['', 'All'],
  ['failed', 'Failed'],
  ['pending', 'Retrying'],
  ['succeeded', 'Succeeded'],
] as const
type Filter = (typeof FILTERS)[number][0]

/** The status filter lives in the URL (?status=failed), so it survives opening an event and coming back. */
function useFilter(): [Filter, (f: Filter) => void] {
  const initial = new URLSearchParams(window.location.search).get('status') ?? ''
  const [filter, setFilter] = useState<Filter>(FILTERS.some(([f]) => f === initial) ? (initial as Filter) : '')
  return [
    filter,
    (f) => {
      window.history.replaceState(null, '', f ? `?status=${f}` : window.location.pathname)
      setFilter(f)
    },
  ]
}

export function EventList({ appId }: { appId: string }) {
  const [filter, setFilter] = useFilter()
  const events = useInfiniteQuery({
    queryKey: ['events', appId, filter],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(PAGE) })
      if (pageParam) params.set('before', pageParam)
      if (filter) params.set('status', filter)
      return request<EventSummary[]>(`/api/apps/${appId}/events?${params}`)
    },
    initialPageParam: '',
    getNextPageParam: (last) => (last.length === PAGE ? last[last.length - 1].id : undefined),
    refetchInterval: 3000,
  })
  const rows = events.data?.pages.flat()

  return (
    <Card
      title="Events"
      actions={
        <div className="flex gap-1" role="group" aria-label="Filter by delivery status">
          {FILTERS.map(([value, label]) => (
            <button
              key={value}
              onClick={() => setFilter(value)}
              aria-pressed={filter === value}
              className={`rounded-md px-2.5 py-1 text-xs font-medium ${filter === value ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'}`}
            >
              {label}
            </button>
          ))}
        </div>
      }
    >
      {events.isLoading ? (
        <Empty>Loading…</Empty>
      ) : rows?.length ? (
        <>
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-zinc-500">
            <tr>
              <th className="pb-2 font-medium">Type</th>
              <th className="pb-2 font-medium">Deliveries</th>
              <th className="hidden pb-2 font-medium md:table-cell">Id</th>
              <th className="pb-2 text-right font-medium">Sent</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {rows.map((e) => (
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
                <td className="hidden py-2.5 font-mono text-xs text-zinc-500 md:table-cell">{e.id}</td>
                <td className="py-2.5 text-right text-xs whitespace-nowrap text-zinc-500" title={new Date(e.createdAt).toLocaleString()}>
                  {timeAgo(e.createdAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {events.hasNextPage && (
          <div className="mt-4 text-center">
            <Button variant="secondary" onClick={() => events.fetchNextPage()} disabled={events.isFetchingNextPage}>
              {events.isFetchingNextPage ? 'Loading…' : 'Load older events'}
            </Button>
          </div>
        )}
        </>
      ) : filter ? (
        <Empty>No events with a {FILTERS.find(([f]) => f === filter)![1].toLowerCase()} delivery.</Empty>
      ) : (
        <Empty>No events yet. Send one with your API key, or use “Send test event” on the overview.</Empty>
      )}
      <ErrorText error={events.error} />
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
