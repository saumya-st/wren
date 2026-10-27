import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { request, type User } from '../api.ts'
import { Button, ErrorText, Input } from '../components/ui.tsx'
import { Logo } from '../components/Logo.tsx'

export function AuthPage() {
  const [mode, setMode] = useState<'login' | 'signup'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const queryClient = useQueryClient()
  const submit = useMutation({
    mutationFn: () => request<User>(`/api/auth/${mode}`, { body: { email, password } }),
    onSuccess: (user) => queryClient.setQueryData(['me'], user),
  })

  return (
    <main className="grid min-h-dvh place-items-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <Logo className="mx-auto mb-3 h-10 w-10" />
          <h1 className="text-xl font-semibold">Homing</h1>
          <p className="mt-1 text-sm text-zinc-500">Webhooks that always find their way.</p>
        </div>
        <form
          className="space-y-4 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
          onSubmit={(e) => {
            e.preventDefault()
            submit.mutate()
          }}
        >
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
      </div>
    </main>
  )
}
