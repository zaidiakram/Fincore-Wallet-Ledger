'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { isStaff, useSession } from '@/lib/session';

export default function Home() {
  const { session, ready } = useSession();
  const router = useRouter();
  useEffect(() => {
    if (!ready) return;
    if (!session) router.replace('/login');
    else router.replace(isStaff(session.user.role) ? '/operations' : '/dashboard');
  }, [ready, session, router]);
  return <p className="text-gray-600">Loading...</p>;
}