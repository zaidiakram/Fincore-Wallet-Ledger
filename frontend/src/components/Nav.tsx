'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { isStaff, useSession } from '@/lib/session';

export function Nav() {
  const { session, signOut } = useSession();
  const router = useRouter();
  if (!session) return null;

  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST', token: session!.accessToken, body: { refreshToken: session!.refreshToken } });
    } catch {
      // Sign out locally even if the server call fails.
    }
    signOut();
    router.replace('/login');
  }

  const links = isStaff(session.user.role)
    ? [{ href: '/operations', label: 'Operations' }]
    : [{ href: '/dashboard', label: 'Dashboard' }, { href: '/transfer', label: 'Send money' }];

  return (
    <nav className="flex flex-wrap items-center gap-4 text-sm" aria-label="Main">
      {links.map((l) => (
        <Link key={l.href} href={l.href} className="underline-offset-4 hover:underline">
          {l.label}
        </Link>
      ))}
      <span className="text-gray-500">{session.user.email ?? session.user.role}</span>
      <button onClick={logout} className="rounded border px-3 py-1 hover:bg-gray-100">
        Log out
      </button>
    </nav>
  );
}