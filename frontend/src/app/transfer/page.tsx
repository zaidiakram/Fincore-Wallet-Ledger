'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { RequireAuth } from '@/components/RequireAuth';
import { StatusBadge } from '@/components/StatusBadge';
import { api, errorMessage } from '@/lib/api';
import { formatInr, rupeesToPaise } from '@/lib/money';
import { useSession } from '@/lib/session';
import { useWallets } from '../dashboard/page';

type Beneficiary = { id: string; nickname: string; accountNumber: string };
type Transfer = { id: string; status: string; amount: string; failureReason: string | null };

export default function TransferPage() {
  return (
    <RequireAuth>
      <SendMoney />
    </RequireAuth>
  );
}

function SendMoney() {
  const { session } = useSession();
  const token = session!.accessToken;
  const customerId = session!.user.customerId ?? '';
  const queryClient = useQueryClient();
  const wallets = useWallets(token, customerId);
  const beneficiaries = useQuery({
    queryKey: ['beneficiaries', customerId],
    queryFn: () => api<Beneficiary[]>(`/customers/${customerId}/beneficiaries`, { token }),
  });

  const [beneficiaryId, setBeneficiaryId] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  // Same key for retries of the same transfer, so a retry can never send money twice.
  const idempotencyKey = useRef(crypto.randomUUID());

  const send = useMutation({
    mutationFn: async (paise: string) => {
      const { stepUpToken } = await api<{ stepUpToken: string }>('/auth/reauth', { method: 'POST', token, body: { password } });
      return api<Transfer>('/transfers', {
        method: 'POST',
        token,
        headers: { 'Idempotency-Key': idempotencyKey.current, 'X-Step-Up-Token': stepUpToken },
        body: { fromWalletId: wallets.data![0].id, beneficiaryId, amount: paise, ...(description.trim() ? { description: description.trim() } : {}) },
      });
    },
    onSuccess: () => {
      idempotencyKey.current = crypto.randomUUID();
      setPassword('');
      queryClient.invalidateQueries({ queryKey: ['wallets', customerId] });
      queryClient.invalidateQueries({ queryKey: ['history'] });
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const paise = rupeesToPaise(amount);
    if (!beneficiaryId) return setFormError('Choose a recipient.');
    if (!paise) return setFormError('Enter an amount like 500 or 500.50.');
    if (!password) return setFormError('Enter your password to confirm.');
    send.mutate(paise);
  }

  const wallet = wallets.data?.[0];
  if (wallets.isPending || beneficiaries.isPending) return <p className="text-gray-600">Loading...</p>;
  if (!wallet) return <p>Open a wallet on the dashboard first.</p>;

  return (
    <div className="space-y-6">
      <section className="rounded-lg border bg-white p-6">
        <h1 className="mb-1 text-lg font-semibold">Send money</h1>
        <p className="mb-4 text-sm text-gray-600">
          From {wallet.accountNumber}. Available {formatInr(wallet.balance.available)} (simulated).
        </p>
        <form onSubmit={submit} className="space-y-3 text-sm" noValidate>
          <label className="block">
            To
            <select value={beneficiaryId} onChange={(e) => setBeneficiaryId(e.target.value)} className="mt-1 w-full rounded border px-2 py-2">
              <option value="">Choose a recipient</option>
              {beneficiaries.data?.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nickname} ({b.accountNumber})
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            Amount (INR)
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="500.00" className="mt-1 w-full rounded border px-2 py-2" />
          </label>
          <label className="block">
            Note (optional)
            <input maxLength={140} value={description} onChange={(e) => setDescription(e.target.value)} className="mt-1 w-full rounded border px-2 py-2" />
          </label>
          <label className="block">
            Password (confirms this payment)
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded border px-2 py-2" />
          </label>
          <button disabled={send.isPending} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50">
            {send.isPending ? 'Sending...' : 'Send'}
          </button>
        </form>
        {formError && <p role="alert" className="mt-3 text-red-800">{formError}</p>}
        {send.isError && <p role="alert" className="mt-3 text-red-800">{errorMessage(send.error)}</p>}
        {send.isSuccess && (
          <p className="mt-3 flex items-center gap-2" role="status">
            Transfer of {formatInr(send.data.amount)} <StatusBadge status={send.data.status} />
          </p>
        )}
      </section>
      <AddBeneficiary token={token} customerId={customerId} />
    </div>
  );
}

function AddBeneficiary({ token, customerId }: { token: string; customerId: string }) {
  const queryClient = useQueryClient();
  const [accountNumber, setAccountNumber] = useState('');
  const [nickname, setNickname] = useState('');
  const add = useMutation({
    mutationFn: () => api(`/customers/${customerId}/beneficiaries`, { method: 'POST', token, body: { accountNumber, nickname } }),
    onSuccess: () => {
      setAccountNumber('');
      setNickname('');
      queryClient.invalidateQueries({ queryKey: ['beneficiaries', customerId] });
    },
  });
  const valid = /^FC\d{10}$/i.test(accountNumber.trim()) && nickname.trim().length > 0;

  return (
    <section className="rounded-lg border bg-white p-6 text-sm">
      <h2 className="mb-3 text-lg font-semibold">Add a recipient</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) add.mutate();
        }}
        className="flex flex-wrap items-end gap-2"
      >
        <label>
          Account number
          <input value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} placeholder="FC0123456789" className="ml-1 rounded border px-2 py-1" />
        </label>
        <label>
          Nickname
          <input value={nickname} onChange={(e) => setNickname(e.target.value)} className="ml-1 rounded border px-2 py-1" />
        </label>
        <button disabled={!valid || add.isPending} className="rounded border px-3 py-1 disabled:opacity-50">
          Add
        </button>
      </form>
      {add.isError && <p role="alert" className="mt-2 text-red-800">{errorMessage(add.error)}</p>}
      {add.isSuccess && <p role="status" className="mt-2 text-green-800">Recipient added.</p>}
    </section>
  );
}