import type { PaymentScenario } from '@cinebook/contracts/payment';

export interface CreateIntentResult {
  id: string;
  status: string;
}

export interface CreateRefundResult {
  id: string;
  intentId: string;
  status: string;
}

export interface ProviderClient {
  createIntent(input: {
    idempotencyKey: string;
    reference: string;
    amountPaise: number;
    scenario: PaymentScenario;
    webhookUrl: string;
  }): Promise<CreateIntentResult>;
  createRefund(input: {
    idempotencyKey: string;
    intentId: string;
    webhookUrl?: string;
  }): Promise<CreateRefundResult>;
}

export function createProviderClient(options: {
  providerUrl: string;
  timeoutMs?: number;
  failureThreshold?: number;
  cooldownMs?: number;
}): ProviderClient {
  const { providerUrl, timeoutMs = 3000, failureThreshold = 5, cooldownMs = 15_000 } = options;
  const base = providerUrl.replace(/\/+$/, '');

  let consecutiveFailures = 0;
  let openUntil = 0;

  function ensureClosed() {
    if (openUntil > Date.now()) {
      throw new Error('Provider circuit breaker is OPEN');
    }
  }

  function recordSuccess() {
    consecutiveFailures = 0;
    openUntil = 0;
  }

  function recordFailure() {
    consecutiveFailures += 1;
    if (consecutiveFailures >= failureThreshold) {
      openUntil = Date.now() + cooldownMs;
    }
  }

  async function postJson<T>(path: string, body: unknown, idempotencyKey: string): Promise<T> {
    ensureClosed();
    try {
      const res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        recordFailure();
        const txt = await res.text().catch(() => '');
        throw new Error(`Provider ${path} failed (${res.status}): ${txt}`);
      }
      recordSuccess();
      return (await res.json()) as T;
    } catch (err) {
      if (!(err instanceof Error && err.message.includes('circuit breaker'))) {
        recordFailure();
      }
      throw err;
    }
  }

  return {
    createIntent(input) {
      return postJson<CreateIntentResult>(
        '/v1/intents',
        {
          reference: input.reference,
          amountPaise: input.amountPaise,
          scenario: input.scenario,
          webhookUrl: input.webhookUrl,
        },
        input.idempotencyKey,
      );
    },
    createRefund(input) {
      return postJson<CreateRefundResult>(
        '/v1/refunds',
        {
          intentId: input.intentId,
          ...(input.webhookUrl ? { webhookUrl: input.webhookUrl } : {}),
        },
        input.idempotencyKey,
      );
    },
  };
}
