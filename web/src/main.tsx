import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ApiError, request, type App, type User } from './api.ts'
import { Logo } from './components/Logo.tsx'
import { Empty } from './components/ui.tsx'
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

function AppScreen({ appId, tab, eventId }: { appId: string; tab: string; eventId?: string }) {
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => request<App[]>('/api/apps') })
  const app = apps.data?.find((a) => a.id === appId)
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
      <nav className="flex gap-1 border-b border-zinc-200 dark:border-zinc-800">
        {TABS.map(([slug, label]) => (
          <Link
            key={slug}
            to={`/apps/${appId}${slug ? `/${slug}` : ''}`}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${tab === slug ? 'border-teal-600 text-teal-700 dark:text-teal-400' : 'border-transparent text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'}`}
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
            Homing
          </Link>
          <div className="flex items-center gap-3 text-sm">
            <span className="hidden text-zinc-500 sm:inline">{me.data.email}</span>
            <button className="text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100" onClick={() => logout.mutate()}>
              Sign out
            </button>
          </div>
        </div>
      </header>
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
