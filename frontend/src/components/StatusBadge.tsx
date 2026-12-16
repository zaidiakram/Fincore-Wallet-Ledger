const COLORS: Record<string, string> = {
  completed: 'bg-green-100 text-green-800',
  succeeded: 'bg-green-100 text-green-800',
  resolved: 'bg-green-100 text-green-800',
  active: 'bg-green-100 text-green-800',
  pending: 'bg-yellow-100 text-yellow-800',
  open: 'bg-yellow-100 text-yellow-800',
  failed: 'bg-red-100 text-red-800',
  rejected: 'bg-red-100 text-red-800',
  expired: 'bg-red-100 text-red-800',
  reversed: 'bg-gray-200 text-gray-800',
  refunded: 'bg-gray-200 text-gray-800',
};

/** Transaction, payment and dispute states as a readable label (colour is never the only signal). */
export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${COLORS[status] ?? 'bg-gray-100 text-gray-800'}`}>
      {status}
    </span>
  );
}