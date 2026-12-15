import { randomInt } from 'node:crypto';
import { writeAudit } from '../../audit';
import { pool, withTransaction } from '../../db';
import { AppError } from '../../http';
import { assertCanAccessCustomer } from '../auth/middleware';
import type { AuthUser } from '../auth/service';
import * as repo from './repository';
import type { HistoryQuery } from './schema';

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
const pgError = (err: unknown) => err as { code?: string; constraint?: string };

/** Write actions are allowed only for the customer who owns the data (staff can only read). */
function assertIsOwner(user: AuthUser, customerId: string): void {
  if (user.role !== 'customer') {
    throw new AppError(403, 'FORBIDDEN', 'Only the customer can perform this action');
  }
  assertCanAccessCustomer(user, customerId);
}

function toWallet(w: repo.WalletRow) {
  return {
    id: w.id,
    accountNumber: w.account_number,
    currency: w.currency,
    status: w.status,
    createdAt: w.created_at,
    // Amounts are strings in minor units (paise): "5000" = INR 50.00
    balance: { posted: w.posted_balance, held: w.held_amount, available: w.available_balance },
    simulated: true,
  };
}

// ---------- customers ----------
export async function getCustomer(user: AuthUser, customerId: string) {
  assertCanAccessCustomer(user, customerId);
  const c = await repo.findCustomer(pool, customerId);
  if (!c) throw notFound('Customer');
  return { id: c.id, fullName: c.full_name, email: c.email, status: c.status, createdAt: c.created_at };
}

// ---------- wallets ----------
export async function listWallets(user: AuthUser, customerId: string) {
  assertCanAccessCustomer(user, customerId);
  return (await repo.listWallets(pool, customerId)).map(toWallet);
}

export async function createWallet(user: AuthUser, customerId: string, currency: string, requestId: string) {
  assertIsOwner(user, customerId);

  // Account numbers are random; retry in the rare case of a collision.
  for (let attempt = 0; attempt < 3; attempt++) {
    const accountNumber = 'FC' + randomInt(0, 10_000_000_000).toString().padStart(10, '0');
    try {
      const walletId = await withTransaction(async (c) => {
        const id = await repo.insertWallet(c, customerId, currency, accountNumber);
        await writeAudit(c, {
          actorType: 'customer', actorId: user.id, action: 'wallet.created',
          entityType: 'wallet', entityId: id, requestId,
        });
        return id;
      });
      return toWallet((await repo.findWallet(pool, walletId))!);
    } catch (err) {
      const e = pgError(err);
      if (e.code === '23505' && e.constraint === 'ledger_accounts_customer_currency_uq') {
        throw new AppError(409, 'WALLET_EXISTS', `A ${currency} wallet already exists`);
      }
      if (e.code === '23505' && e.constraint === 'ledger_accounts_account_number_key') continue;
      throw err;
    }
  }
  throw new AppError(503, 'TRY_AGAIN', 'Could not create the wallet, please retry');
}

async function loadWalletFor(user: AuthUser, walletId: string) {
  const w = await repo.findWallet(pool, walletId);
  // Same 404 whether it does not exist or belongs to someone else
  if (!w || (user.role === 'customer' && user.customerId !== w.customer_id)) throw notFound('Wallet');
  return w;
}

export async function getWallet(user: AuthUser, walletId: string) {
  return toWallet(await loadWalletFor(user, walletId));
}

export async function walletHistory(user: AuthUser, walletId: string, q: HistoryQuery) {
  await loadWalletFor(user, walletId);
  const rows = await repo.walletHistory(pool, walletId, q);
  const hasMore = rows.length > q.limit;
  const items = rows.slice(0, q.limit).map((r) => ({
    id: r.id,
    transactionId: r.transaction_id,
    type: r.type,
    direction: r.direction,
    amount: r.amount,
    currency: r.currency,
    description: r.description,
    status: r.reversed ? 'reversed' : 'posted',
    createdAt: r.created_at,
  }));
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
}

// ---------- beneficiaries ----------
export async function listBeneficiaries(user: AuthUser, customerId: string) {
  assertCanAccessCustomer(user, customerId);
  return (await repo.listBeneficiaries(pool, customerId)).map((b) => ({
    id: b.id, nickname: b.nickname, accountNumber: b.account_number, currency: b.currency, createdAt: b.created_at,
  }));
}

export async function addBeneficiary(
  user: AuthUser,
  customerId: string,
  input: { accountNumber: string; nickname: string },
  requestId: string,
) {
  assertIsOwner(user, customerId);

  const target = await repo.findWalletByAccountNumber(pool, input.accountNumber);
  if (!target || !target.customer_id || target.status !== 'active') {
    throw new AppError(422, 'ACCOUNT_NOT_FOUND', 'No active wallet with this account number');
  }
  if (target.customer_id === customerId) {
    throw new AppError(422, 'OWN_ACCOUNT', 'You cannot add your own wallet as a beneficiary');
  }

  try {
    const id = await withTransaction(async (c) => {
      const newId = await repo.insertBeneficiary(c, customerId, target.id, input.nickname);
      await writeAudit(c, {
        actorType: 'customer', actorId: user.id, action: 'beneficiary.added',
        entityType: 'beneficiary', entityId: newId, requestId,
      });
      return newId;
    });
    return { id, nickname: input.nickname, accountNumber: input.accountNumber, currency: target.currency };
  } catch (err) {
    if (pgError(err).code === '23505') {
      throw new AppError(409, 'BENEFICIARY_EXISTS', 'This beneficiary is already saved');
    }
    throw err;
  }
}

export async function removeBeneficiary(user: AuthUser, customerId: string, beneficiaryId: string, requestId: string) {
  assertIsOwner(user, customerId);
  const removed = await withTransaction(async (c) => {
    const ok = await repo.removeBeneficiary(c, customerId, beneficiaryId);
    if (ok) {
      await writeAudit(c, {
        actorType: 'customer', actorId: user.id, action: 'beneficiary.removed',
        entityType: 'beneficiary', entityId: beneficiaryId, requestId,
      });
    }
    return ok;
  });
  if (!removed) throw notFound('Beneficiary');
}