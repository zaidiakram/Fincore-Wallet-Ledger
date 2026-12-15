import { config } from '../config';
import { AppError } from '../http';
import { RazorpayProvider } from './razorpay';

export type CreateLinkInput = {
  referenceId: string; // our payment intent id; also prevents duplicate links on retry
  amountMinor: string;
  currency: string;
  description: string;
};

export type PaymentLink = { id: string; shortUrl: string; status: string };

export type RefundInput = {
  paymentId: string; // provider's payment id
  amountMinor: string;
  paymentIntentId: string; // ours; stored with the refund so a retry finds it instead of refunding twice
};

export type Refund = { id: string; status: string };

/** Anything that can take a payment. Tests use a fake one, so they never call the internet. */
export interface PaymentProvider {
  readonly name: string;
  createPaymentLink(input: CreateLinkInput): Promise<PaymentLink>;
  /** Optional: a provider without refunds can still take payments. */
  refundPayment?(input: RefundInput): Promise<Refund>;
}

let current: PaymentProvider | undefined;

export function getPaymentProvider(): PaymentProvider {
  if (!current) {
    const { keyId, keySecret } = config.razorpay;
    if (!keyId || !keySecret) {
      throw new AppError(503, 'PAYMENTS_DISABLED', 'Payments are not configured on this server');
    }
    current = new RazorpayProvider({ keyId, keySecret });
  }
  return current;
}

/** Test hook: replace the provider (pass undefined to reset). */
export function setPaymentProvider(provider: PaymentProvider | undefined): void {
  current = provider;
}