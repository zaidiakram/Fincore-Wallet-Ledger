'use client';

import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { isStaff, useSession } from '@/lib/session';

/** UI guard only: the API enforces every permission again on the server. */
export function RequireAuth({ staff = false, children }: { staff?: boolean; children: ReactNode }) {
  const { session, ready } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (ready && !session) router.replace('/login');
  }, [ready, session, router]);

  if (!ready || !session) return <p className="p-6 text-gray-600">Loading...</p>;
  if (staff !== isStaff(session.user.role)) {
    return <p className="p-6" role="alert">This page is for {staff ? 'operations staff' : 'customers'} only.</p>;
  }
  return <>{children}</>;
}