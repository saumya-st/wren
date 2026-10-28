import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { ApiError, request, type App, type User } from './api.ts'
import { Logo } from './components/Logo.tsx'
import { Button, Empty, ErrorText } from './components/ui.tsx'
import './index.css'
import { AppsPage } from './pages/Apps.tsx'
import { AuthPage } from './pages/Auth.tsx'
import { Endpoints } from './pages/Endpoints.tsx'
import { EventList, EventPage } from './pages/Events.tsx'
import { Keys } from './pages/Keys.tsx'
import { Overview } from './pages/Overview.tsx'
import { Link, usePath } from './router.tsx'

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2 } },
})

const TABS = [
  ['', 'Overview'],
  ['events', 'Events'],
  ['endpoints', 'Endpoints'],
  ['keys', 'API keys'],
] as const

function useTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · Wren` : 'Wren'
  }, [title])
}

/** Shown across the top for demo accounts: what is real, and a way to make more traffic. */
function DemoBanner() {
  const client = useQueryClient()
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => request<App[]>('/api/apps') })
  const appId = apps.data?.[0]?.id
  const traffic = useMutation({
    mutationFn: () => request<{ events: number }>(`/api/apps/${appId}/demo-traffic`, { body: {} }),
    onSuccess: () => client.invalidateQueries(),
  })
  return (
    <div className="border-b border-teal-200 bg-teal-50 dark:border-teal-900 dark:bg-teal-950/40">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 text-sm">
        <p className="text-teal-900 dark:text-teal-200">
          <strong className="font-semibold">Demo sandbox.</strong> The history before you arrived is simulated; new events are delivered for real to test receivers that Wren hosts. Deleted after 24 hours.
        </p>
        <span className="flex items-center gap-3">
          {traffic.data && <span className="text-xs text-teal-800 dark:text-teal-300">Sent {traffic.data.events} events</span>}
          <Button onClick={() => traffic.mutate()} disabled={!appId || traffic.isPending}>
            Send 10 events
          </Button>
        </span>
        <ErrorText error={traffic.error} />
      </div>
    </div>
  )
}

function AppScreen({ appId, tab, eventId }: { appId: string; tab: string; eventId?: string }) {
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => request<App[]>('/api/apps') })
  const app = apps.data?.find((a) => a.id === appId)
  useTitle(eventId ? 'Event' : `${TABS.find(([slug]) => slug === tab)?.[1] ?? 'Overview'}${app ? ` · ${app.name}` : ''}`)
  if (apps.data && !app) return <Empty>App not found.</Empty>
  return (
    <div className="space-y-6">
      <div>
        <Link to="/" className="text-sm text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">
          ← Apps
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">{app?.name ?? ' '}</h1>
        <p className="font-mono text-xs text-zinc-500">{appId}</p>
      </div>
      <nav className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-zinc-200 dark:border-zinc-800">
        {TABS.map(([slug, label]) => (
          <Link
            key={slug}
            to={`/apps/${appId}${slug ? `/${slug}` : ''}`}
            className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium ${tab === slug ? 'border-teal-600 text-teal-700 dark:text-teal-400' : 'border-transparent text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'}`}
          >
            {label}
          </Link>
        ))}
      </nav>
      {eventId ? (
        <EventPage appId={appId} eventId={eventId} />
      ) : tab === 'events' ? (
        <EventList appId={appId} />
      ) : tab === 'endpoints' ? (
        <Endpoints appId={appId} />
      ) : tab === 'keys' ? (
        <Keys appId={appId} />
      ) : (
        <Overview appId={appId} />
      )}
    </div>
  )
}

function Shell() {
  const path = usePath()
  const client = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: () => request<User>('/api/auth/me') })
  const logout = useMutation({
    mutationFn: () => request('/api/auth/logout', { body: {} }),
    onSuccess: () => client.clear(),
  })

  if (me.isLoading) return null
  if (!me.data) return <AuthPage />

  const match = /^\/apps\/([^/]+)(?:\/(events|endpoints|keys))?(?:\/([^/]+))?\/?$/.exec(path)
  return (
    <div className="min-h-dvh">
      <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <Link to="/" className="flex items-center gap-2 font-semibold">
            <Logo className="h-6 w-6" />
            Wren
          </Link>
          <div className="flex items-center gap-3 text-sm">
            <span className="hidden text-zinc-500 sm:inline">{me.data.demo ? 'Demo sandbox' : me.data.email}</span>
            <button className="text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100" onClick={() => logout.mutate()}>
              {me.data.demo ? 'Leave demo' : 'Sign out'}
            </button>
          </div>
        </div>
      </header>
      {me.data.demo && <DemoBanner />}
      <main className="mx-auto max-w-5xl px-4 py-8">
        {match ? <AppScreen appId={match[1]} tab={match[2] ?? ''} eventId={match[2] === 'events' ? match[3] : undefined} /> : <AppsPage />}
      </main>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>
  </StrictMode>,
)
