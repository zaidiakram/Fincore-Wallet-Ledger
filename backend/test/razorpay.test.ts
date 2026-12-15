import { describe, expect, it } from 'vitest';
import { ProviderError, RazorpayProvider } from '../src/integrations/razorpay';

const INPUT = {
  referenceId: '11111111-1111-4111-8111-111111111111',
  amountMinor: '50000',
  currency: 'INR',
  description: 'test top-up',
};
const LINK = { id: 'plink_123', short_url: 'https://rzp.io/i/abc', status: 'created' };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

type Call = { url: string; init: RequestInit };

/** Fake fetch: answers from a list, records every call. 'hang' = never answers (until the timeout aborts it). */
function setup(answers: Array<Response | Error | 'hang'>, extra: { timeoutMs?: number; maxAttempts?: number } = {}) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = answers.shift();
    if (next === undefined) throw new Error('fake fetch: no more answers');
    if (next === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    }
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;

  const provider = new RazorpayProvider({
    keyId: 'rzp_test_abc',
    keySecret: 'secret_123456',
    fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...extra,
  });
  return { provider, calls, sleeps };
}

describe('Razorpay client', () => {
  it('sends basic auth, amount in paise and our reference id', async () => {
    const { provider, calls } = setup([json(200, LINK)]);
    const link = await provider.createPaymentLink(INPUT);

    expect(link).toEqual({ id: 'plink_123', shortUrl: 'https://rzp.io/i/abc', status: 'created' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.razorpay.com/v1/payment_links');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Basic ' + Buffer.from('rzp_test_abc:secret_123456').toString('base64'));
    const body = JSON.parse(calls[0].init.body as string);
    expect(body).toMatchObject({ amount: 50000, currency: 'INR', reference_id: INPUT.referenceId });
  });

  it('retries 500 and 503 with exponential backoff, then succeeds', async () => {
    const { provider, calls, sleeps } = setup([json(500, {}), json(503, {}), json(200, LINK)]);
    const link = await provider.createPaymentLink(INPUT);

    expect(link.id).toBe('plink_123');
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([200, 400]);
  });

  it('retries 429 (rate limited)', async () => {
    const { provider, calls } = setup([json(429, {}), json(200, LINK)]);
    await provider.createPaymentLink(INPUT);
    expect(calls).toHaveLength(2);
  });

  it('retries a network error', async () => {
    const { provider, calls } = setup([new TypeError('fetch failed'), json(200, LINK)]);
    await provider.createPaymentLink(INPUT);
    expect(calls).toHaveLength(2);
  });

  it('times out a provider that never answers, and gives up after the attempt limit', async () => {
    const { provider, calls, sleeps } = setup(['hang', 'hang'], { timeoutMs: 20, maxAttempts: 2 });

    await expect(provider.createPaymentLink(INPUT)).rejects.toMatchObject({
      message: 'Payment provider did not respond',
      retryable: true,
    });
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([200]);
  });

  it('stops after 3 attempts (bounded retries)', async () => {
    const { provider, calls } = setup([json(503, {}), json(503, {}), json(503, {}), json(200, LINK)]);

    await expect(provider.createPaymentLink(INPUT)).rejects.toMatchObject({ status: 503, retryable: true });
    expect(calls).toHaveLength(3);
  });

  it('does not retry a 400 (bad request will fail again)', async () => {
    const { provider, calls } = setup([json(400, { error: { description: 'amount is invalid' } })]);

    await expect(provider.createPaymentLink(INPUT)).rejects.toMatchObject({
      message: 'amount is invalid',
      status: 400,
      retryable: false,
    });
    expect(calls).toHaveLength(1);
  });

  it('reuses the existing link when the reference id was already used (no duplicate link)', async () => {
    const { provider, calls } = setup([
      json(400, { error: { description: 'payment link with given reference_id already exists' } }),
      json(200, { payment_links: [LINK] }),
    ]);
    const link = await provider.createPaymentLink(INPUT);

    expect(link.id).toBe('plink_123');
    expect(calls).toHaveLength(2);
    expect(calls[1].init.method).toBe('GET');
    expect(calls[1].url).toContain(`reference_id=${INPUT.referenceId}`);
  });

  it('rejects an unexpected response shape instead of trusting it', async () => {
    const { provider, calls } = setup([json(200, { id: 'plink_123' })]);

    const err = await provider.createPaymentLink(INPUT).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ retryable: false });
    expect(calls).toHaveLength(1);
  });

  it('refuses a live (non-test) key', () => {
    expect(() => new RazorpayProvider({ keyId: 'rzp_live_abc', keySecret: 'secret_123456' })).toThrow(
      'Refusing to use a non-test Razorpay key',
    );
  });
});
describe('Razorpay client: refunds', () => {
  const REFUND = { paymentId: 'pay_123', amountMinor: '50000', paymentIntentId: INPUT.referenceId };

  it('reuses a refund already made for this intent (never refunds twice)', async () => {
    const { provider, calls } = setup([
      json(200, { items: [{ id: 'rfnd_1', status: 'processed', notes: { payment_intent_id: INPUT.referenceId } }] }),
    ]);
    expect(await provider.refundPayment(REFUND)).toEqual({ id: 'rfnd_1', status: 'processed' });
    expect(calls).toHaveLength(1);
    expect(calls[0].init.method).toBe('GET');
  });

  it('creates one refund with the amount in paise and our intent id in notes', async () => {
    const { provider, calls } = setup([json(200, { items: [] }), json(200, { id: 'rfnd_2', status: 'pending' })]);
    expect(await provider.refundPayment(REFUND)).toEqual({ id: 'rfnd_2', status: 'pending' });

    expect(calls[1].url).toBe('https://api.razorpay.com/v1/payments/pay_123/refund');
    expect(JSON.parse(calls[1].init.body as string)).toEqual({
      amount: 50000, notes: { payment_intent_id: INPUT.referenceId },
    });
  });

  it('never retries the refund POST (a timed-out refund may have gone through)', async () => {
    const { provider, calls } = setup([json(200, { items: [] }), json(503, {}), json(200, { id: 'rfnd_3', status: 'pending' })]);
    await expect(provider.refundPayment(REFUND)).rejects.toMatchObject({ status: 503 });
    expect(calls).toHaveLength(2);
  });
});