import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { request, type ApiKey } from '../api.ts'
import { Button, Card, Copy, Empty, ErrorText, timeAgo } from '../components/ui.tsx'

export function Keys({ appId }: { appId: string }) {
  const queryClient = useQueryClient()
  const key = ['keys', appId]
  const keys = useQuery({ queryKey: key, queryFn: () => request<ApiKey[]>(`/api/apps/${appId}/keys`) })
  const [fresh, setFresh] = useState<string | null>(null)
  const create = useMutation({
    mutationFn: () => request<{ key: string }>(`/api/apps/${appId}/keys`, { body: {} }),
    onSuccess: (result) => {
      setFresh(result.key)
      queryClient.invalidateQueries({ queryKey: key })
    },
  })
  const revoke = useMutation({
    mutationFn: (id: string) => request(`/api/apps/${appId}/keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  })

  return (
    <Card title="API keys" actions={<Button onClick={() => create.mutate()} disabled={create.isPending}>New key</Button>}>
      {fresh && (
        <div className="mb-4 rounded-md border border-teal-300 bg-teal-50 p-3 dark:border-teal-800 dark:bg-teal-950/40">
          <p className="mb-2 text-sm">
            <strong>Copy this key now.</strong> Homing stores only a hash of it, so it cannot be shown again.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate font-mono text-xs">{fresh}</code>
            <Copy text={fresh} />
          </div>
        </div>
      )}
      {keys.data?.length ? (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {keys.data.map((k) => (
            <li key={k.id} className="flex items-center justify-between py-3">
              <span>
                <code className="font-mono text-sm">{k.prefix}…</code>
                <span className="ml-3 text-xs text-zinc-500">
                  created {timeAgo(k.createdAt)} · {k.lastUsedAt ? `last used ${timeAgo(k.lastUsedAt)}` : 'never used'}
                </span>
              </span>
              <Button variant="danger" onClick={() => confirm('Revoke this key? Requests using it will be rejected.') && revoke.mutate(k.id)}>
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        !keys.isLoading && <Empty>No active keys.</Empty>
      )}
      <ErrorText error={create.error ?? revoke.error} />
    </Card>
  )
}
