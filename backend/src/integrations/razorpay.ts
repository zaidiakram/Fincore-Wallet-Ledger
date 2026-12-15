import { z } from 'zod';
import type { CreateLinkInput, PaymentLink, PaymentProvider, Refund, RefundInput } from './provider';

/** retryable = safe to try again (timeout, network error, 429, 5xx). */
export class ProviderError extends Error {
  constructor(message: string, public readonly retryable: boolean, public readonly status?: number) {
    super(message);
  }
}

type Options = {
  keyId: string;
  keySecret: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxAttempts?: number;
  fetchImpl?: typeof fetch; // injected in tests
  sleep?: (ms: number) => Promise<void>; // injected in tests
};

const linkSchema = z.object({ id: z.string(), short_url: z.string().url(), status: z.string() });
const refundSchema = z.object({ id: z.string(), status: z.string(), notes: z.unknown().optional() });

/** Never trust a provider response blindly: validate its shape. */
function toLink(raw: unknown): PaymentLink {
  const parsed = linkSchema.safeParse(raw);
  if (!parsed.success) throw new ProviderError('Unexpected response from payment provider', false);
  return { id: parsed.data.id, shortUrl: parsed.data.short_url, status: parsed.data.status };
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class RazorpayProvider implements PaymentProvider {
  readonly name = 'razorpay';
  private readonly authHeader: string;

  constructor(private readonly options: Options) {
    if (!options.keyId.startsWith('rzp_test_')) {
      throw new Error('Refusing to use a non-test Razorpay key');
    }
    this.authHeader = 'Basic ' + Buffer.from(`${options.keyId}:${options.keySecret}`).toString('base64');
  }

  async createPaymentLink(input: CreateLinkInput): Promise<PaymentLink> {
    try {
      return toLink(await this.request('POST', '/v1/payment_links', {
        amount: Number(input.amountMinor), // paise
        currency: input.currency,
        description: input.description,
        reference_id: input.referenceId,
        reminder_enable: false,
      }));
    } catch (err) {
      // A retry after a timeout can find that the first attempt DID create the link.
      // Fetch that link instead of failing (no duplicate links).
      if (err instanceof ProviderError && err.status === 400 && /reference_id/i.test(err.message)) {
        const found = (await this.request(
          'GET',
          `/v1/payment_links?reference_id=${encodeURIComponent(input.referenceId)}`,
        )) as { payment_links?: unknown[] };
        if (found.payment_links?.[0]) return toLink(found.payment_links[0]);
      }
      throw err;
    }
  }

  async refundPayment(input: RefundInput): Promise<Refund> {
    const path = `/v1/payments/${encodeURIComponent(input.paymentId)}`;
    // 1) Retry-safe: a refund we already made for this intent is found by its note, never made twice.
    const existing = (await this.request('GET', `${path}/refunds`)) as { items?: unknown[] };
    for (const item of existing.items ?? []) {
      const r = refundSchema.safeParse(item);
      const notes = r.success ? (r.data.notes as Record<string, unknown> | undefined) : undefined;
      if (r.success && notes?.payment_intent_id === input.paymentIntentId) {
        return { id: r.data.id, status: r.data.status };
      }
    }
    // 2) Exactly ONE attempt: a timed-out refund may still have gone through.
    const created = refundSchema.safeParse(
      await this.request(
        'POST',
        `${path}/refund`,
        { amount: Number(input.amountMinor), notes: { payment_intent_id: input.paymentIntentId } },
        1,
      ),
    );
    if (!created.success) throw new ProviderError('Unexpected response from payment provider', false);
    return { id: created.data.id, status: created.data.status };
  }
  /** HTTP call with timeout + bounded retries (exponential backoff: 200ms, 400ms, ...). */
  private async request(method: 'GET' | 'POST', path: string, body?: unknown, attempts?: number): Promise<unknown> {
    const maxAttempts = attempts ?? this.options.maxAttempts ?? 3;
    const doFetch = this.options.fetchImpl ?? fetch;
    const sleep = this.options.sleep ?? delay;

    for (let attempt = 1; ; attempt++) {
      try {
        const res = await doFetch(`${this.options.baseUrl ?? 'https://api.razorpay.com'}${path}`, {
          method,
          headers: { Authorization: this.authHeader, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 5000),
        });
        const text = await res.text();
        const json = text ? (JSON.parse(text) as { error?: { description?: string } }) : {};
        if (res.ok) return json;
        throw new ProviderError(
          json.error?.description ?? `HTTP ${res.status}`,
          res.status === 429 || res.status >= 500,
          res.status,
        );
      } catch (err) {
        const e = err instanceof ProviderError ? err : new ProviderError('Payment provider did not respond', true);
        if (!e.retryable || attempt >= maxAttempts) throw e;
        await sleep(200 * 2 ** (attempt - 1));
      }
    }
  }
}