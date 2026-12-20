import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyWebhookSignature } from '../src/webhooks/signature.js';

const SECRET = 'unit-test-webhook-secret-123456';

function sign(rawBody: string, ts: number, secret = SECRET): string {
  const sig = createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  return `t=${ts},v1=${sig}`;
}

describe('verifyWebhookSignature', () => {
  it('accepts valid HMAC signature within 300s tolerance', () => {
    const body = JSON.stringify({ id: 'evt_1' });
    const now = 1_700_000_000;
    const res = verifyWebhookSignature({
      secret: SECRET,
      header: sign(body, now - 10),
      rawBody: body,
      nowSec: now,
    });
    expect(res).toEqual({ ok: true, timestampSec: now - 10 });
  });

  it('rejects missing header, wrong secret, and stale timestamp', () => {
    const body = JSON.stringify({ id: 'evt_1' });
    const now = 1_700_000_000;

    expect(
      verifyWebhookSignature({ secret: SECRET, header: undefined, rawBody: body, nowSec: now }),
    ).toMatchObject({ ok: false, code: 'BAD_SIGNATURE' });

    expect(
      verifyWebhookSignature({
        secret: SECRET,
        header: sign(body, now, 'different-secret-1234567890'),
        rawBody: body,
        nowSec: now,
      }),
    ).toMatchObject({ ok: false, code: 'BAD_SIGNATURE' });

    expect(
      verifyWebhookSignature({
        secret: SECRET,
        header: sign(body, now - 600),
        rawBody: body,
        nowSec: now,
      }),
    ).toMatchObject({ ok: false, code: 'STALE_WEBHOOK' });
  });
});
