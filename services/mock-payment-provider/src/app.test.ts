import { Writable } from 'node:stream';
import { createLogger } from '@cinebook/logger';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createMockProviderApp, signWebhookBody } from './app.js';

function silentLogger() {
  return createLogger({
    service: 'mock-provider-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

describe('mock-payment-provider', () => {
  it('enforces idempotent intent creation and control mode down/normal', async () => {
    const provider = createMockProviderApp({
      logger: silentLogger(),
      webhookSecret: 'test-secret-1234567890',
      okDelayMs: 60_000,
    });
    try {
      const first = await request(provider.app)
        .post('/v1/intents')
        .set('Idempotency-Key', 'key-1')
        .send({
          reference: 'pay-1',
          amountPaise: 40000,
          scenario: 'lost',
          webhookUrl: 'http://127.0.0.1:4004/webhooks/provider',
        });
      expect(first.status).toBe(201);

      const second = await request(provider.app)
        .post('/v1/intents')
        .set('Idempotency-Key', 'key-1')
        .send({
          reference: 'pay-1',
          amountPaise: 40000,
          scenario: 'lost',
          webhookUrl: 'http://127.0.0.1:4004/webhooks/provider',
        });
      expect(second.status).toBe(200);
      expect(second.body.id).toBe(first.body.id);

      await request(provider.app).post('/v1/_control/mode').send({ mode: 'down' });
      const downRes = await request(provider.app)
        .post('/v1/intents')
        .set('Idempotency-Key', 'key-2')
        .send({
          reference: 'pay-2',
          amountPaise: 40000,
          scenario: 'ok',
          webhookUrl: 'http://127.0.0.1:4004/webhooks/provider',
        });
      expect(downRes.status).toBe(503);

      expect(signWebhookBody('secret', '{}', 100)).toMatch(/^t=100,v1=[0-9a-f]{64}$/);

      const lookup = await request(provider.app).get('/v1/intents?reference=pay-1');
      expect(lookup.status).toBe(200);
      expect(lookup.body.items).toHaveLength(1);
      expect(lookup.body.items[0].id).toBe(first.body.id);

      const missing = await request(provider.app).get('/v1/intents?reference=does-not-exist');
      expect(missing.status).toBe(200);
      expect(missing.body.items).toEqual([]);
    } finally {
      provider.clearTimers();
    }
  });
});
