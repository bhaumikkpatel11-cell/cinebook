import { describe, expect, it } from 'vitest';
import {
  CreatePaymentRequest,
  PaymentDto,
  PaymentScenario,
  PaymentStatus,
  ProviderWebhookEvent,
} from './payment.js';

const UUID_1 = '01960d8a-7f5b-7000-8000-000000000001';
const UUID_2 = '01960d8a-7f5b-7000-8000-000000000002';

describe('@cinebook/contracts/payment', () => {
  it('accepts valid create payment requests and defaults scenario to ok', () => {
    const parsed = CreatePaymentRequest.parse({ bookingId: UUID_1 });
    expect(parsed).toEqual({ bookingId: UUID_1, scenario: 'ok' });

    for (const scenario of ['ok', 'fail', 'slow', 'dupe', 'lost']) {
      expect(PaymentScenario.parse(scenario)).toBe(scenario);
    }
  });

  it('rejects invalid scenario or non-uuid bookingId', () => {
    expect(CreatePaymentRequest.safeParse({ bookingId: 'bad', scenario: 'ok' }).success).toBe(
      false,
    );
    expect(CreatePaymentRequest.safeParse({ bookingId: UUID_1, scenario: 'free' }).success).toBe(
      false,
    );
  });

  it('validates PaymentDto and webhook events', () => {
    const now = new Date().toISOString();
    expect(
      PaymentDto.parse({
        id: UUID_1,
        bookingId: UUID_2,
        userId: UUID_1,
        amountPaise: 64000,
        currency: 'INR',
        status: 'PROCESSING',
        scenario: 'ok',
        providerRef: 'pi_123',
        createdAt: now,
        updatedAt: now,
      }).status,
    ).toBe('PROCESSING');

    expect(PaymentStatus.options).toEqual([
      'CREATED',
      'PROCESSING',
      'SUCCEEDED',
      'FAILED',
      'REFUND_PENDING',
      'REFUNDED',
    ]);

    expect(
      ProviderWebhookEvent.parse({
        id: 'evt_123',
        type: 'payment.succeeded',
        createdAt: now,
        data: { intentId: 'pi_123', reference: UUID_1, amountPaise: 64000 },
      }).type,
    ).toBe('payment.succeeded');
  });
});
