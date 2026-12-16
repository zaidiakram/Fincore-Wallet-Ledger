'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { RequireAuth } from '@/components/RequireAuth';
import { StatusBadge } from '@/components/StatusBadge';
import { api, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';

type Dispute = { id: string; status: string; reason: string; walletId: string; transactionId: string; createdAt: string };

export default function OperationsPage() {
  return (
    <RequireAuth staff>
      <Operations />
    </RequireAuth>
  );
}

function Operations() {
  const { session } = useSession();
  const token = session!.accessToken;
  const [status, setStatus] = useState<'open' | 'resolved' | 'rejected'>('open');
  const disputes = useQuery({
    queryKey: ['ops-disputes', status],
    queryFn: () => api<{ items: Dispute[] }>(`/disputes?status=${status}&limit=50`, { token }),
  });

  return (
    <section className="rounded-lg border bg-white p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">Dispute queue</h1>
        <label className="text-sm">
          Status{' '}
          <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="rounded border px-2 py-1">
            <option value="open">Open</option>
            <option value="resolved">Resolved</option>
            <option value="rejected">Rejected</option>
          </select>
        </label>
      </div>
      <p className="mb-3 text-xs text-gray-600">Closing a dispute moves no money. Use a refund or reversal for that.</p>
      {disputes.isPending && <p className="text-gray-600">Loading...</p>}
      {disputes.isError && <p role="alert" className="text-red-800">{errorMessage(disputes.error)}</p>}
      {disputes.data?.items.length === 0 && <p className="text-gray-600">Nothing here.</p>}
      <ul className="divide-y text-sm">
        {disputes.data?.items.map((d) => (
          <DisputeRow key={d.id} dispute={d} token={token} />
        ))}
      </ul>
    </section>
  );
}

function DisputeRow({ dispute, token }: { dispute: Dispute; token: string }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const close = useMutation({
    mutationFn: (outcome: 'resolved' | 'rejected') =>
      api(`/disputes/${dispute.id}/resolve`, { method: 'POST', token, body: { outcome, note } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['ops-disputes'] }),
  });
  const canClose = dispute.status === 'open' && note.trim().length >= 3 && !close.isPending;

  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={dispute.status} />
        <span className="text-gray-500">{new Date(dispute.createdAt).toLocaleString('en-IN')}</span>
        <span className="text-gray-500">tx {dispute.transactionId.slice(0, 8)}</span>
      </div>
      <p>{dispute.reason}</p>
      {dispute.status === 'open' && (
        <div className="flex flex-wrap items-center gap-2">
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note to the customer" aria-label="Resolution note" className="flex-1 rounded border px-2 py-1" />
          <button disabled={!canClose} onClick={() => close.mutate('resolved')} className="rounded bg-green-700 px-3 py-1 text-white disabled:opacity-50">
            Resolve
          </button>
          <button disabled={!canClose} onClick={() => close.mutate('rejected')} className="rounded bg-red-700 px-3 py-1 text-white disabled:opacity-50">
            Reject
          </button>
        </div>
      )}
      {close.isError && <p role="alert" className="text-red-800">{errorMessage(close.error)}</p>}
    </li>
  );
}