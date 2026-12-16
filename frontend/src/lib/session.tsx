'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

export type User = { id: string; role: string; customerId?: string | null; email?: string };
export type Session = { accessToken: string; refreshToken: string; user: User };

// sessionStorage: cleared when the tab closes. The access token only lives 15 minutes and the
// server revokes it on logout. (An httpOnly cookie would be stronger; see the A01 write-up.)
const KEY = 'fincore.session';

type SessionContext = {
  session: Session | null;
  ready: boolean;
  signIn(session: Session): void;
  signOut(): void;
};

const Context = createContext<SessionContext | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(KEY);
      if (saved) setSession(JSON.parse(saved) as Session);
    } catch {
      sessionStorage.removeItem(KEY);
    }
    setReady(true);
  }, []);

  const signIn = useCallback((next: Session) => {
    sessionStorage.setItem(KEY, JSON.stringify(next));
    setSession(next);
  }, []);

  const signOut = useCallback(() => {
    sessionStorage.removeItem(KEY);
    setSession(null);
  }, []);

  return <Context.Provider value={{ session, ready, signIn, signOut }}>{children}</Context.Provider>;
}

export function useSession(): SessionContext {
  const value = useContext(Context);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}

export const isStaff = (role: string | undefined) => !!role && role !== 'customer';