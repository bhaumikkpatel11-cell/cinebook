import { z } from 'zod';
import { isoDateTime, paise, uuid } from './common.js';

export const PaymentStatus = z.enum([
  'CREATED',
  'PROCESSING',
  'SUCCEEDED',
  'FAILED',
  'REFUND_PENDING',
  'REFUNDED',
]);
export type PaymentStatus = z.infer<typeof PaymentStatus>;

export const PaymentScenario = z.enum(['ok', 'fail', 'slow', 'dupe', 'lost']);
export type PaymentScenario = z.infer<typeof PaymentScenario>;

export const PaymentErrorCode = z.enum([
  'IDEMPOTENCY_KEY_REQUIRED',
  'IDEMPOTENCY_KEY_REUSED',
  'REQUEST_IN_PROGRESS',
  'BOOKING_NOT_FOUND',
  'BOOKING_NOT_PAYABLE',
  'PAYMENT_EXISTS',
  'PAYMENT_NOT_FOUND',
  'PROVIDER_UNAVAILABLE',
  'BAD_SIGNATURE',
  'STALE_WEBHOOK',
]);
export type PaymentErrorCode = z.infer<typeof PaymentErrorCode>;

export const CreatePaymentRequest = z.object({
  bookingId: uuid,
  scenario: PaymentScenario.default('ok'),
});
export type CreatePaymentRequest = z.infer<typeof CreatePaymentRequest>;

export const PaymentDto = z.object({
  id: uuid,
  bookingId: uuid,
  userId: uuid,
  amountPaise: paise,
  currency: z.string().default('INR'),
  status: PaymentStatus,
  scenario: PaymentScenario,
  providerRef: z.string().nullable().optional(),
  refundRef: z.string().nullable().optional(),
  failureReason: z.string().nullable().optional(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type PaymentDto = z.infer<typeof PaymentDto>;

export const CreatePaymentResponse = z.object({
  payment: PaymentDto,
});
export type CreatePaymentResponse = z.infer<typeof CreatePaymentResponse>;

export const PaymentListQuery = z.object({
  bookingId: uuid.optional(),
});
export type PaymentListQuery = z.infer<typeof PaymentListQuery>;

export const ProviderWebhookEventType = z.enum([
  'payment.succeeded',
  'payment.failed',
  'refund.succeeded',
]);
export type ProviderWebhookEventType = z.infer<typeof ProviderWebhookEventType>;

export const ProviderWebhookEvent = z.object({
  id: z.string().min(1),
  type: ProviderWebhookEventType,
  createdAt: isoDateTime,
  data: z.object({
    intentId: z.string().min(1),
    reference: z.string().min(1),
    amountPaise: paise.optional(),
    refundId: z.string().min(1).optional(),
    reason: z.string().min(1).optional(),
  }),
});
export type ProviderWebhookEvent = z.infer<typeof ProviderWebhookEvent>;
