import { createHmac } from 'node:crypto';
import type { ProviderWebhookEvent } from '@cinebook/contracts/payment';
import { badRequest, createApp, notFound, unavailable } from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import type { Express, Request, Response } from 'express';
import { uuidv7 } from 'uuidv7';
import { z } from 'zod';

const CreateIntentBody = z.object({
  reference: z.string().min(1),
  amountPaise: z.number().int().positive(),
  scenario: z.enum(['ok', 'fail', 'slow', 'dupe', 'lost']).default('ok'),
  webhookUrl: z.string().url(),
});

const CreateRefundBody = z.object({
  intentId: z.string().min(1),
  webhookUrl: z.string().url().optional(),
});

const ControlModeBody = z.object({
  mode: z.enum(['normal', 'down']),
});

export interface MockIntent {
  id: string;
  reference: string;
  amountPaise: number;
  scenario: 'ok' | 'fail' | 'slow' | 'dupe' | 'lost';
  status: 'processing' | 'succeeded' | 'failed';
  webhookUrl: string;
  createdAt: string;
}

export interface MockRefund {
  id: string;
  intentId: string;
  status: 'pending' | 'succeeded';
  createdAt: string;
}

export interface MockProviderOptions {
  logger: Logger;
  webhookSecret: string;
  okDelayMs?: number;
  failDelayMs?: number;
  slowDelayMs?: number;
  dupeIntervalMs?: number;
  refundDelayMs?: number;
  retryBaseMs?: number;
}

export function signWebhookBody(secret: string, rawBody: string, timestampSec: number): string {
  const digest = createHmac('sha256', secret).update(`${timestampSec}.${rawBody}`).digest('hex');
  return `t=${timestampSec},v1=${digest}`;
}

export function createMockProviderApp(options: MockProviderOptions): {
  app: Express;
  clearTimers: () => void;
  deliverEventNow: (webhookUrl: string, event: ProviderWebhookEvent) => Promise<boolean>;
} {
  const {
    logger,
    webhookSecret,
    okDelayMs = 1000,
    failDelayMs = 1000,
    slowDelayMs = 8000,
    dupeIntervalMs = 300,
    refundDelayMs = 1000,
    retryBaseMs = 200,
  } = options;

  let mode: 'normal' | 'down' = 'normal';
  const intentsById = new Map<string, MockIntent>();
  const intentsByKey = new Map<string, MockIntent>();
  const intentsByReference = new Map<string, MockIntent[]>();
  const refundsByKey = new Map<string, MockRefund>();
  const refundsByIntent = new Map<string, MockRefund>();
  const activeTimers = new Set<NodeJS.Timeout>();

  function schedule(delayMs: number, fn: () => void) {
    const t = setTimeout(() => {
      activeTimers.delete(t);
      fn();
    }, delayMs);
    t.unref();
    activeTimers.add(t);
  }

  async function deliverEventNow(
    webhookUrl: string,
    event: ProviderWebhookEvent,
  ): Promise<boolean> {
    const rawBody = JSON.stringify(event);
    const maxAttempts = 5;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const ts = Math.floor(Date.now() / 1000);
      const signature = signWebhookBody(webhookSecret, rawBody, ts);
      try {
        const res = await fetch(webhookUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-cb-signature': signature,
          },
          body: rawBody,
          signal: AbortSignal.timeout(3000),
        });
        if (res.ok) {
          return true;
        }
        logger.warn(
          { status: res.status, eventId: event.id, attempt, webhookUrl },
          'Webhook delivery returned non-2xx',
        );
      } catch (err) {
        logger.warn(
          { err, eventId: event.id, attempt, webhookUrl },
          'Webhook delivery threw error',
        );
      }

      if (attempt < maxAttempts) {
        const backoff = retryBaseMs * 2 ** (attempt - 1);
        await new Promise((r) => setTimeout(r, backoff));
      }
    }
    return false;
  }

  function scheduleIntentOutcome(intent: MockIntent) {
    if (intent.scenario === 'lost') {
      // Simulate lost webhook: intent succeeds internally, but webhook never fires.
      schedule(okDelayMs, () => {
        intent.status = 'succeeded';
      });
      return;
    }

    if (intent.scenario === 'fail') {
      const eventId = `evt_${uuidv7()}`;
      schedule(failDelayMs, () => {
        intent.status = 'failed';
        const event: ProviderWebhookEvent = {
          id: eventId,
          type: 'payment.failed',
          createdAt: new Date().toISOString(),
          data: {
            intentId: intent.id,
            reference: intent.reference,
            amountPaise: intent.amountPaise,
            reason: 'CARD_DECLINED',
          },
        };
        void deliverEventNow(intent.webhookUrl, event);
      });
      return;
    }

    if (intent.scenario === 'dupe') {
      const eventId = `evt_${uuidv7()}`;
      const event: ProviderWebhookEvent = {
        id: eventId,
        type: 'payment.succeeded',
        createdAt: new Date().toISOString(),
        data: {
          intentId: intent.id,
          reference: intent.reference,
          amountPaise: intent.amountPaise,
        },
      };
      schedule(okDelayMs, () => {
        intent.status = 'succeeded';
        for (let i = 0; i < 5; i++) {
          schedule(i * dupeIntervalMs, () => {
            void deliverEventNow(intent.webhookUrl, event);
          });
        }
      });
      return;
    }

    const delayMs = intent.scenario === 'slow' ? slowDelayMs : okDelayMs;
    const eventId = `evt_${uuidv7()}`;
    schedule(delayMs, () => {
      intent.status = 'succeeded';
      const event: ProviderWebhookEvent = {
        id: eventId,
        type: 'payment.succeeded',
        createdAt: new Date().toISOString(),
        data: {
          intentId: intent.id,
          reference: intent.reference,
          amountPaise: intent.amountPaise,
        },
      };
      void deliverEventNow(intent.webhookUrl, event);
    });
  }

  const app = createApp({
    service: 'mock-payment-provider',
    logger,
    readiness: async () => ({ provider: 'ok' }),
    routes(router) {
      router.post('/v1/intents', (req: Request, res: Response) => {
        if (mode === 'down') {
          throw unavailable('PROVIDER_DOWN', 'Mock payment provider is in down mode');
        }
        const idemKey = req.header('idempotency-key')?.trim();
        if (!idemKey) {
          throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
        }

        const existing = intentsByKey.get(idemKey);
        if (existing) {
          res.status(200).json({ id: existing.id, status: existing.status });
          return;
        }

        const body = CreateIntentBody.parse(req.body);
        const intent: MockIntent = {
          id: `pi_${uuidv7()}`,
          reference: body.reference,
          amountPaise: body.amountPaise,
          scenario: body.scenario,
          status: 'processing',
          webhookUrl: body.webhookUrl,
          createdAt: new Date().toISOString(),
        };
        intentsById.set(intent.id, intent);
        intentsByKey.set(idemKey, intent);
        const byRef = intentsByReference.get(intent.reference) ?? [];
        byRef.push(intent);
        intentsByReference.set(intent.reference, byRef);
        scheduleIntentOutcome(intent);

        res.status(201).json({ id: intent.id, status: intent.status });
      });

      router.get('/v1/intents', (req: Request, res: Response) => {
        const reference = typeof req.query.reference === 'string' ? req.query.reference.trim() : '';
        const list = reference
          ? (intentsByReference.get(reference) ?? [])
          : Array.from(intentsById.values());
        res.status(200).json({
          items: list.map((intent) => ({
            id: intent.id,
            reference: intent.reference,
            amountPaise: intent.amountPaise,
            status: intent.status,
            scenario: intent.scenario,
            createdAt: intent.createdAt,
          })),
        });
      });

      router.get('/v1/intents/:id', (req: Request, res: Response) => {
        const intent = intentsById.get(String(req.params.id));
        if (!intent) {
          throw notFound('INTENT_NOT_FOUND', 'Payment intent not found');
        }
        res.status(200).json({
          id: intent.id,
          reference: intent.reference,
          amountPaise: intent.amountPaise,
          status: intent.status,
          scenario: intent.scenario,
          createdAt: intent.createdAt,
        });
      });

      router.post('/v1/refunds', (req: Request, res: Response) => {
        if (mode === 'down') {
          throw unavailable('PROVIDER_DOWN', 'Mock payment provider is in down mode');
        }
        const body = CreateRefundBody.parse(req.body);
        const idemKey = req.header('idempotency-key')?.trim() || `refund:${body.intentId}`;
        const existing = refundsByKey.get(idemKey) ?? refundsByIntent.get(body.intentId);
        if (existing) {
          res.status(200).json({
            id: existing.id,
            intentId: existing.intentId,
            status: existing.status,
          });
          return;
        }

        const intent = intentsById.get(body.intentId);
        if (!intent) {
          throw notFound('INTENT_NOT_FOUND', 'Payment intent not found');
        }

        const refund: MockRefund = {
          id: `re_${uuidv7()}`,
          intentId: intent.id,
          status: 'pending',
          createdAt: new Date().toISOString(),
        };
        refundsByKey.set(idemKey, refund);
        refundsByIntent.set(intent.id, refund);

        const targetUrl = body.webhookUrl ?? intent.webhookUrl;
        const eventId = `evt_${uuidv7()}`;
        schedule(refundDelayMs, () => {
          refund.status = 'succeeded';
          const event: ProviderWebhookEvent = {
            id: eventId,
            type: 'refund.succeeded',
            createdAt: new Date().toISOString(),
            data: {
              intentId: intent.id,
              reference: intent.reference,
              amountPaise: intent.amountPaise,
              refundId: refund.id,
            },
          };
          void deliverEventNow(targetUrl, event);
        });

        res.status(201).json({ id: refund.id, intentId: refund.intentId, status: refund.status });
      });

      router.post('/v1/_control/mode', (req: Request, res: Response) => {
        const body = ControlModeBody.parse(req.body);
        mode = body.mode;
        logger.info({ mode }, 'Mock payment provider mode changed');
        res.status(200).json({ mode });
      });
    },
  });

  return {
    app,
    clearTimers() {
      for (const t of activeTimers) clearTimeout(t);
      activeTimers.clear();
    },
    deliverEventNow,
  };
}
