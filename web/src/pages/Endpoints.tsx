import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { request, type Endpoint } from '../api.ts'
import { Button, Card, Copy, Empty, ErrorText, Input } from '../components/ui.tsx'

function Secret({ value }: { value: string }) {
  const [shown, setShown] = useState(false)
  return (
    <span className="flex items-center gap-1">
      <code className="truncate font-mono text-xs">{shown ? value : `whsec_${'•'.repeat(16)}`}</code>
      <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setShown(!shown)}>
        {shown ? 'Hide' : 'Reveal'}
      </Button>
      <Copy text={value} />
    </span>
  )
}

export function Endpoints({ appId }: { appId: string }) {
  const queryClient = useQueryClient()
  const key = ['endpoints', appId]
  const list = useQuery({ queryKey: key, queryFn: () => request<Endpoint[]>(`/api/apps/${appId}/endpoints`) })
  const refresh = () => queryClient.invalidateQueries({ queryKey: key })

  const [url, setUrl] = useState('')
  const [types, setTypes] = useState('')
  const create = useMutation({
    mutationFn: () =>
      request<Endpoint>(`/api/apps/${appId}/endpoints`, {
        body: { url, eventTypes: types.split(',').map((t) => t.trim()).filter(Boolean) },
      }),
    onSuccess: () => {
      setUrl('')
      setTypes('')
      refresh()
    },
  })
  const change = useMutation({
    mutationFn: ({ id, action, body }: { id: string; action: 'patch' | 'rotate' | 'delete'; body?: unknown }) =>
      action === 'rotate'
        ? request(`/api/apps/${appId}/endpoints/${id}/rotate-secret`, { body: {} })
        : request(`/api/apps/${appId}/endpoints/${id}`, { method: action === 'patch' ? 'PATCH' : 'DELETE', body }),
    onSuccess: refresh,
  })

  return (
    <div className="space-y-6">
      <Card title="Endpoints">
        {list.isLoading ? (
          <Empty>Loading…</Empty>
        ) : list.data?.length ? (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {list.data.map((e) => (
              <li key={e.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    {e.description && <p className="text-sm font-medium">{e.description}</p>}
                    <p className={`truncate font-mono text-sm ${e.disabled ? 'text-zinc-400 line-through' : ''}`}>{e.url}</p>
                    <p className="mt-1 text-xs text-zinc-500">
                      {e.eventTypes.length ? `Receives ${e.eventTypes.join(', ')}` : 'Receives every event'}
                      {e.disabled && ` · ${e.disabledReason ?? 'Disabled'}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Button variant="secondary" onClick={() => change.mutate({ id: e.id, action: 'patch', body: { disabled: !e.disabled } })}>
                      {e.disabled ? 'Enable' : 'Disable'}
                    </Button>
                    <Button variant="danger" onClick={() => confirm(`Delete ${e.url} and its delivery history?`) && change.mutate({ id: e.id, action: 'delete' })}>
                      Delete
                    </Button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-md bg-zinc-50 px-3 py-1.5 dark:bg-zinc-800/50">
                  <span className="text-xs text-zinc-500">Signing secret</span>
                  <span className="flex items-center gap-1">
                    <Secret value={e.secret} />
                    <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => confirm('Make a new secret? The old one stops working right away.') && change.mutate({ id: e.id, action: 'rotate' })}>
                      Rotate
                    </Button>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No endpoints yet. Add the URL that should receive your events.</Empty>
        )}
        <ErrorText error={change.error} />
      </Card>

      <Card title="Add an endpoint">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            create.mutate()
          }}
        >
          <Input label="URL" type="url" required placeholder="https://example.com/webhooks" value={url} onChange={(e) => setUrl(e.target.value)} />
          <Input
            label="Event types"
            placeholder="payment.*, refund.created"
            hint="Comma separated. Leave empty to receive every event. A trailing .* matches a prefix."
            value={types}
            onChange={(e) => setTypes(e.target.value)}
          />
          <ErrorText error={create.error} />
          <Button type="submit" disabled={create.isPending}>
            Add endpoint
          </Button>
        </form>
      </Card>
    </div>
  )
}
