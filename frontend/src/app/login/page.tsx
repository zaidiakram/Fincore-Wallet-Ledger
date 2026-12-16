'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '@/lib/api';
import { isStaff, useSession, type User } from '@/lib/session';

export default function LoginPage() {
  const router = useRouter();
  const { signIn } = useSession();
  const [step, setStep] = useState<'password' | 'code'>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [devCode, setDevCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submitPassword(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ challengeId: string; devCode?: string }>('/auth/login', { method: 'POST', body: { email, password } });
      setChallengeId(r.challengeId);
      setDevCode(r.devCode ?? null);
      setStep('code');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the 6-digit code.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const tokens = await api<{ accessToken: string; refreshToken: string }>('/auth/mfa/verify', {
        method: 'POST',
        body: { challengeId, code },
      });
      const me = await api<User | { user: User }>('/auth/me', { token: tokens.accessToken });
      const user = 'user' in me ? me.user : me;
      signIn({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, user });
      router.replace(isStaff(user.role) ? '/operations' : '/dashboard');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto mt-8 max-w-sm rounded-lg border bg-white p-6 shadow-sm">
      <h1 className="mb-4 text-xl font-semibold">Sign in</h1>
      {step === 'password' ? (
        <form onSubmit={submitPassword} className="space-y-3" noValidate>
          <label className="block text-sm">
            Email
            <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1 w-full rounded border px-3 py-2" />
          </label>
          <label className="block text-sm">
            Password
            <input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded border px-3 py-2" />
          </label>
          <button disabled={busy} className="w-full rounded bg-gray-900 px-3 py-2 text-white disabled:opacity-50">
            {busy ? 'Checking...' : 'Continue'}
          </button>
        </form>
      ) : (
        <form onSubmit={submitCode} className="space-y-3" noValidate>
          <p className="text-sm text-gray-600">Enter the 6-digit code (simulated MFA).</p>
          {devCode && (
            <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">
              Test mode code: <strong>{devCode}</strong>
            </p>
          )}
          <label className="block text-sm">
            Code
            <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} className="mt-1 w-full rounded border px-3 py-2 tracking-widest" />
          </label>
          <button disabled={busy} className="w-full rounded bg-gray-900 px-3 py-2 text-white disabled:opacity-50">
            {busy ? 'Verifying...' : 'Sign in'}
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded bg-red-50 p-2 text-sm text-red-800">
          {error}
        </p>
      )}
    </section>
  );
}