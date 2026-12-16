'use client';

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { RequireAuth } from '@/components/RequireAuth';
import { StatusBadge } from '@/components/StatusBadge';
import { api, downloadFile, errorMessage } from '@/lib/api';
import { formatInr } from '@/lib/money';
import { useSession } from '@/lib/session';

export type Wallet = {
  id: string;
  accountNumber: string;
  currency: string;
  status: string;
  balance: { posted: string; held: string; available: string };
};
type HistoryItem = {
  id: number;
  transactionId: string;
  type: string;
  direction: 'debit' | 'credit';
  amount: string;
  description: string | null;
  status: string;
  createdAt: string;
};
type Page<T> = { items: T[]; nextCursor: string | number | null };
type Dispute = { id: string; status: string; reason: string; resolutionNote: string | null; createdAt: string };

const indiaToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export function useWallets(token: string, customerId: string) {
  return useQuery({
    queryKey: ['wallets', customerId],
    queryFn: async () => {
      const data = await api<Wallet[] | { items: Wallet[] }>(`/customers/${customerId}/wallets`, { token });
      return Array.isArray(data) ? data : data.items;
    },
  });
}

export default function DashboardPage() {
  return (
    <RequireAuth>
      <Dashboard />
    </RequireAuth>
  );
}

function Dashboard() {
  const { session } = useSession();
  const token = session!.accessToken;
  const customerId = session!.user.customerId ?? '';
  const queryClient = useQueryClient();
  const wallets = useWallets(token, customerId);
  const openWallet = useMutation({
    mutationFn: () => api(`/customers/${customerId}/wallets`, { method: 'POST', token, body: { currency: 'INR' } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['wallets', customerId] }),
  });

  if (wallets.isPending) return <p className="text-gray-600">Loading your wallet...</p>;
  if (wallets.isError) return <p role="alert" className="text-red-800">{errorMessage(wallets.error)}</p>;

  const wallet = wallets.data[0];
  if (!wallet) {
    return (
      <section className="rounded-lg border bg-white p-6">
        <p className="mb-3">You do not have a wallet yet.</p>
        <button onClick={() => openWallet.mutate()} disabled={openWallet.isPending} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50">
          Open an INR wallet
        </button>
        {openWallet.isError && <p role="alert" className="mt-2 text-red-800">{errorMessage(openWallet.error)}</p>}
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <WalletCard wallet={wallet} token={token} />
      <History wallet={wallet} token={token} />
      <MyDisputes token={token} />
    </div>
  );
}

function WalletCard({ wallet, token }: { wallet: Wallet; token: string }) {
  const today = indiaToday();
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setError(null);
    try {
      await downloadFile(`/wallets/${wallet.id}/statement?from=${from}&to=${to}&format=csv`, token, `statement-${from}-to-${to}.csv`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <section className="rounded-lg border bg-white p-6" aria-labelledby="balance-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 id="balance-heading" className="text-lg font-semibold">Wallet {wallet.accountNumber}</h1>
        <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">Simulated balance</span>
      </div>
      <p className="mt-3 text-3xl font-semibold">{formatInr(wallet.balance.available)}</p>
      <p className="text-sm text-gray-600">
        Available. Posted {formatInr(wallet.balance.posted)}, on hold {formatInr(wallet.balance.held)}.
      </p>
      <div className="mt-4 flex flex-wrap items-end gap-2 text-sm">
        <label>
          From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="ml-1 rounded border px-2 py-1" />
        </label>
        <label>
          To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="ml-1 rounded border px-2 py-1" />
        </label>
        <button onClick={download} className="rounded border px-3 py-1 hover:bg-gray-100">
          Download statement (CSV)
        </button>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-800">{error}</p>}
    </section>
  );
}

function History({ wallet, token }: { wallet: Wallet; token: string }) {
  const [disputing, setDisputing] = useState<HistoryItem | null>(null);
  const history = useInfiniteQuery({
    queryKey: ['history', wallet.id],
    initialPageParam: null as string | number | null,
    queryFn: ({ pageParam }) =>
      api<Page<HistoryItem>>(`/wallets/${wallet.id}/transactions?limit=10${pageParam ? `&before=${pageParam}` : ''}`, { token }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  return (
    <section className="rounded-lg border bg-white p-6">
      <h2 className="mb-3 text-lg font-semibold">Transaction history</h2>
      {history.isPending && <p className="text-gray-600">Loading...</p>}
      {history.isError && <p role="alert" className="text-red-800">{errorMessage(history.error)}</p>}
      {history.data && history.data.pages[0].items.length === 0 && <p className="text-gray-600">No transactions yet.</p>}
      <ul className="divide-y">
        {history.data?.pages.flatMap((p) => p.items).map((t) => (
          <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <div>
              <p className="font-medium">{t.description ?? t.type}</p>
              <p className="text-gray-500">{new Date(t.createdAt).toLocaleString('en-IN')} - {t.type}</p>
            </div>
            <div className="flex items-center gap-3">
              <span className={t.direction === 'credit' ? 'text-green-700' : 'text-gray-900'}>
                {t.direction === 'credit' ? '+' : '-'}
                {formatInr(t.amount)}
              </span>
              <StatusBadge status={t.status} />
              <button onClick={() => setDisputing(t)} className="text-xs underline">
                Dispute
              </button>
            </div>
          </li>
        ))}
      </ul>
      {history.hasNextPage && (
        <button onClick={() => history.fetchNextPage()} disabled={history.isFetchingNextPage} className="mt-3 rounded border px-3 py-1 text-sm">
          Load older
        </button>
      )}
      {disputing && <DisputeForm wallet={wallet} item={disputing} token={token} onClose={() => setDisputing(null)} />}
    </section>
  );
}

function DisputeForm({ wallet, item, token, onClose }: { wallet: Wallet; item: HistoryItem; token: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const open = useMutation({
    mutationFn: () => api('/disputes', { method: 'POST', token, body: { walletId: wallet.id, transactionId: item.transactionId, reason } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['my-disputes'] });
      onClose();
    },
  });
  const tooShort = reason.trim().length < 10;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!tooShort) open.mutate();
      }}
      className="mt-4 space-y-2 rounded border bg-gray-50 p-4 text-sm"
    >
      <p>
        Dispute <strong>{item.description ?? item.type}</strong> ({formatInr(item.amount)})
      </p>
      <label className="block">
        What is wrong? (at least 10 characters)
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full rounded border px-2 py-1" rows={3} />
      </label>
      <div className="flex gap-2">
        <button disabled={tooShort || open.isPending} className="rounded bg-gray-900 px-3 py-1 text-white disabled:opacity-50">
          Open dispute
        </button>
        <button type="button" onClick={onClose} className="rounded border px-3 py-1">
          Cancel
        </button>
      </div>
      {open.isError && <p role="alert" className="text-red-800">{errorMessage(open.error)}</p>}
    </form>
  );
}

function MyDisputes({ token }: { token: string }) {
  const disputes = useQuery({ queryKey: ['my-disputes'], queryFn: () => api<Page<Dispute>>('/disputes?limit=20', { token }) });
  return (
    <section className="rounded-lg border bg-white p-6">
      <h2 className="mb-3 text-lg font-semibold">My disputes</h2>
      {disputes.isError && <p role="alert" className="text-red-800">{errorMessage(disputes.error)}</p>}
      {disputes.data?.items.length === 0 && <p className="text-gray-600">No disputes.</p>}
      <ul className="divide-y text-sm">
        {disputes.data?.items.map((d) => (
          <li key={d.id} className="py-2">
            <div className="flex items-center gap-2">
              <StatusBadge status={d.status} />
              <span className="text-gray-500">{new Date(d.createdAt).toLocaleString('en-IN')}</span>
            </div>
            <p>{d.reason}</p>
            {d.resolutionNote && <p className="text-gray-600">Answer: {d.resolutionNote}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}