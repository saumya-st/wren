import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { request, type App } from '../api.ts'
import { Button, Card, Code, Copy, Empty, ErrorText, Input, timeAgo } from '../components/ui.tsx'
import { Link } from '../router.tsx'

export function AppsPage() {
  const queryClient = useQueryClient()
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => request<App[]>('/api/apps') })
  useEffect(() => {
    document.title = 'Apps · Wren'
  }, [])
  const [name, setName] = useState('')
  const [created, setCreated] = useState<{ app: App; apiKey: { key: string } } | null>(null)
  const create = useMutation({
    mutationFn: () => request<{ app: App; apiKey: { key: string } }>('/api/apps', { body: { name } }),
    onSuccess: (result) => {
      setCreated(result)
      setName('')
      queryClient.invalidateQueries({ queryKey: ['apps'] })
    },
  })

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Apps</h1>
        <p className="mt-1 text-sm text-zinc-500">An app is anything that sends events, like your payments service or your store.</p>
      </div>

      {created && (
        <Card title={`${created.app.name} is ready`} className="border-teal-300 dark:border-teal-800">
          <p className="mb-2 text-sm">
            This is its API key. <strong>Copy it now:</strong> it is shown only once.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate rounded bg-zinc-100 px-2 py-1.5 font-mono text-xs dark:bg-zinc-800">{created.apiKey.key}</code>
            <Copy text={created.apiKey.key} />
          </div>
          <div className="mt-3 flex justify-end">
            <Link to={`/apps/${created.app.id}`} className="text-sm font-medium text-teal-700 hover:underline dark:text-teal-400">
              Open {created.app.name} →
            </Link>
          </div>
        </Card>
      )}

      <Card title="Your apps">
        {apps.isLoading ? (
          <Empty>Loading…</Empty>
        ) : apps.data?.length ? (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {apps.data.map((app) => (
              <li key={app.id}>
                <Link to={`/apps/${app.id}`} className="flex items-center justify-between py-3 hover:text-teal-700 dark:hover:text-teal-400">
                  <span className="font-medium">{app.name}</span>
                  <span className="text-xs text-zinc-500">created {timeAgo(app.createdAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No apps yet. Create one below.</Empty>
        )}
      </Card>

      <Card title="New app">
        <form
          className="flex items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            create.mutate()
          }}
        >
          <Input label="Name" placeholder="Acme Payments" required className="flex-1" value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" disabled={create.isPending}>
            Create app
          </Button>
        </form>
        <ErrorText error={create.error} />
      </Card>

      <Card title="Sending your first event">
        <Code>{`curl -X POST ${window.location.origin}/api/v1/events \\
  -H "Authorization: Bearer wk_live_..." \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order-1042" \\
  -d '{"type": "payment.succeeded", "payload": {"orderId": 1042, "amount": 499}}'`}</Code>
      </Card>
    </div>
  )
}
