import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { request, type Config, type User } from '../api.ts'
import { Button, ErrorText, Input } from '../components/ui.tsx'
import { Logo } from '../components/Logo.tsx'
import { navigate } from '../router.tsx'

const POINTS = [
  ['Signed', 'HMAC-SHA256 in the Standard Webhooks format, so receivers can prove a request came from you.'],
  ['Retried', '8 attempts over about 28 hours with jittered backoff. 410 Gone disables an endpoint at once.'],
  ['Logged', 'Every attempt’s status, latency and response body, with one-click replay.'],
] as const

function DemoButton() {
  const queryClient = useQueryClient()
  const start = useMutation({
    mutationFn: () => request<{ appId: string }>('/api/demo', { body: {} }),
    onSuccess: async ({ appId }) => {
      navigate(`/apps/${appId}`)
      await queryClient.invalidateQueries({ queryKey: ['me'] })
    },
  })
  return (
    <div>
      <Button className="px-4 py-2" onClick={() => start.mutate()} disabled={start.isPending}>
        {start.isPending ? 'Setting up your sandbox…' : 'Explore a live demo →'}
      </Button>
      <p className="mt-2 text-xs text-zinc-500">No sign-up. A private sandbox with a day of traffic, deleted after 24 hours.</p>
      <ErrorText error={start.error} />
    </div>
  )
}

export function AuthPage() {
  useEffect(() => {
    document.title = 'Wren · Webhooks that always find their way'
  }, [])
  const [mode, setMode] = useState<'login' | 'signup'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const queryClient = useQueryClient()
  const config = useQuery({ queryKey: ['config'], queryFn: () => request<Config>('/api/config') })
  const submit = useMutation({
    mutationFn: () => request<User>(`/api/auth/${mode}`, { body: { email, password } }),
    onSuccess: (user) => queryClient.setQueryData(['me'], user),
  })

  return (
    <main className="mx-auto grid min-h-dvh max-w-5xl items-center gap-12 px-4 py-12 md:grid-cols-[1fr_22rem]">
      <section>
        <div className="mb-6 flex items-center gap-2 text-lg font-semibold">
          <Logo className="h-8 w-8" />
          Wren
        </div>
        <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">Webhooks that always find their way.</h1>
        <p className="mt-4 max-w-xl text-zinc-600 dark:text-zinc-400">
          Send an event once. Wren delivers it to every subscribed endpoint, signs each request, retries failures with backoff and keeps a log of every attempt.
        </p>
        <dl className="mt-8 grid gap-4 sm:grid-cols-3">
          {POINTS.map(([title, text]) => (
            <div key={title}>
              <dt className="text-sm font-semibold text-teal-700 dark:text-teal-400">{title}</dt>
              <dd className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{text}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-8 flex flex-wrap items-start gap-x-6 gap-y-3">
          {config.data?.demo && <DemoButton />}
          <a href="https://github.com/saumya-st/wren" className="py-2 text-sm font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">
            Source on GitHub ↗
          </a>
        </div>
      </section>

      <section>
        <form
          className="space-y-4 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
          onSubmit={(e) => {
            e.preventDefault()
            submit.mutate()
          }}
        >
          <h2 className="font-semibold">{mode === 'login' ? 'Sign in' : 'Create an account'}</h2>
          <Input label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input
            label="Password"
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            minLength={8}
            required
            hint={mode === 'signup' ? 'At least 8 characters.' : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <ErrorText error={submit.error} />
          <Button type="submit" className="w-full" disabled={submit.isPending}>
            {mode === 'login' ? 'Sign in' : 'Create account'}
          </Button>
        </form>
        <p className="mt-4 text-center text-sm text-zinc-500">
          {mode === 'login' ? 'New here? ' : 'Have an account? '}
          <button className="font-medium text-teal-700 hover:underline dark:text-teal-400" onClick={() => (submit.reset(), setMode(mode === 'login' ? 'signup' : 'login'))}>
            {mode === 'login' ? 'Create an account' : 'Sign in'}
          </button>
        </p>
      </section>
    </main>
  )
}
